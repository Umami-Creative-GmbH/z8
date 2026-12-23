/**
 * Removes the values a failed query bound from what a log, the console or a span shows of it
 * (#2355). They sit in several places:
 *
 * - `DrizzleQueryError` lists every bound value in its message and in `params`.
 * - PostgreSQL's `detail` and `where` repeat the row or the parameters.
 * - PostgreSQL's data exceptions (SQLSTATE class 22) quote the rejected value in their message.
 *
 * The query text with placeholders, the SQLSTATE, the identifiers and the stack frames stay.
 * `errorLogSummary` drops every message instead: use it where a message may hold user text itself.
 */
import { isStackFrame } from "./error-log-summary";

const REDACTED = "[redacted]";

/** `DrizzleQueryError`'s message is `Failed query: <query>\nparams: <values>`. */
const DRIZZLE_QUERY = "Failed query: ";
const DRIZZLE_PARAMS = "\nparams: ";

/** The fields of a PostgreSQL error that hold values, or a statement with values written into it. */
const POSTGRES_VALUE_FIELDS = new Set(["detail", "where", "internalQuery"]);

/** PostgreSQL's wording around a quoted value, for a message that comes without its SQLSTATE. */
const BEFORE_VALUE =
	/invalid input syntax for |invalid input value for enum |malformed (?:array|record|range|multirange) literal|(?:date\/time field value|interval field value|time zone displacement|timestamp|date) out of range: "|invalid cidr value|time zone "(?=[\s\S]*" not recognized)/;
const AFTER_VALUE = /" is out of range for type /;

/** A SQLSTATE of PostgreSQL's classes or of our triggers (`Z8`), unlike Node's `EPIPE` or `E2BIG`. */
export function isSqlState(code: unknown): code is string {
	return typeof code === "string" && /^(?:\d[\dA-Z]|F0|HV|P0|XX|Z8)[\dA-Z]{3}$/.test(code);
}

/** Where PostgreSQL's quoted value may start in a message, or -1. */
function quotedValueStart(text: string, sqlState?: unknown): number {
	if (isSqlState(sqlState) && sqlState.startsWith("22")) return text.indexOf('"');
	const before = BEFORE_VALUE.exec(text);
	if (before) return text.indexOf('"', before.index);
	return AFTER_VALUE.test(text) ? text.indexOf('"') : -1;
}

/** A message without the values a failed query bound. `sqlState` is its error's code, if known. */
export function messageWithoutBoundValues(message: string, sqlState?: unknown): string {
	const query = message.indexOf(DRIZZLE_QUERY);
	const params = query < 0 ? -1 : message.indexOf(DRIZZLE_PARAMS, query);
	// A value may hold any text, so nothing after the first one can be told apart from it.
	if (params >= 0) return message.slice(0, params) + DRIZZLE_PARAMS + REDACTED;

	const start = quotedValueStart(message, sqlState);
	if (start < 0) return message;
	// The value may hold quotes itself, so it ends at the last one.
	const end = message.lastIndexOf('"');
	return `${message.slice(0, start)}"${REDACTED}"${end > start ? message.slice(end + 1) : ""}`;
}

/** A stack without the values that `message`, which it repeats, holds. */
export function stackWithoutBoundValues(
	stack: string,
	message: string,
	sqlState?: unknown,
): string {
	const start = message ? stack.indexOf(message) : -1;
	const headerEnd = start < 0 ? 0 : start + message.length;
	const header =
		start < 0 ? "" : stack.slice(0, start) + messageWithoutBoundValues(message, sqlState);
	const rest = stack.slice(headerEnd);
	// The rest is frames, unless the message changed after the stack was taken.
	const safeRest = messageWithoutBoundValues(rest, sqlState);
	if (safeRest === rest) return header + rest;
	const frames = rest.split("\n").filter((line) => isStackFrame(line.trim()));
	return [header + (safeRest.split("\n    at ")[0] ?? ""), ...frames].join("\n");
}

type Fields = Record<PropertyKey, unknown>;

function isPlainObject(value: object): boolean {
	const prototype = Object.getPrototypeOf(value);
	return prototype === null || prototype === Object.prototype;
}

/** What carries an Effect failure. These are class instances, but hold ordinary fields only. */
const EFFECT_CARRIERS = ["~effect/Cause", "~effect/Cause/Reason", "~effect/Exit"];

/**
 * Errors, Effect failures, lists and plain objects are searched. Other objects, such as requests
 * and clients, are not: they may be large, and a copy would lose their private members.
 */
function isSearched(value: unknown): value is Fields {
	return (
		typeof value === "object" &&
		value !== null &&
		(value instanceof Error ||
			Array.isArray(value) ||
			isPlainObject(value) ||
			EFFECT_CARRIERS.some((marker) => marker in value))
	);
}

/** The own fields that hold a value. Accessors are left alone: reading one may have an effect. */
function dataFields(object: Fields): [PropertyKey, PropertyDescriptor][] {
	return Reflect.ownKeys(object).flatMap((key) => {
		const descriptor = Object.getOwnPropertyDescriptor(object, key);
		return descriptor && "value" in descriptor ? [[key, descriptor]] : [];
	});
}

function ownValue(object: Fields, key: string): unknown {
	return Object.getOwnPropertyDescriptor(object, key)?.value;
}

/** Whether `object` lists bound values under `key`. */
function isValueField(object: Fields, key: PropertyKey): boolean {
	if (key === "params") {
		return typeof ownValue(object, "query") === "string" && Array.isArray(ownValue(object, key));
	}
	return (
		typeof key === "string" &&
		POSTGRES_VALUE_FIELDS.has(key) &&
		ownValue(object, key) !== undefined &&
		isSqlState(ownValue(object, "code"))
	);
}

function safeText(owner: Fields | undefined, key: PropertyKey, text: string): string {
	const sqlState = owner && ownValue(owner, "code");
	if (key === "stack" && owner) {
		const message = owner.message;
		return stackWithoutBoundValues(text, typeof message === "string" ? message : "", sqlState);
	}
	return messageWithoutBoundValues(text, key === "message" ? sqlState : undefined);
}

function holdsBoundValues(root: unknown): boolean {
	const seen = new Set<unknown>();
	const pending: unknown[] = [root];
	while (pending.length > 0) {
		const value = pending.pop();
		if (typeof value === "string") {
			if (messageWithoutBoundValues(value) !== value) return true;
			continue;
		}
		if (!isSearched(value) || seen.has(value)) continue;
		seen.add(value);
		// V8 may define an error's stack as an accessor.
		if (value instanceof Error) {
			const { stack } = value;
			if (typeof stack === "string" && safeText(value, "stack", stack) !== stack) return true;
		}
		for (const [key, { value: field }] of dataFields(value)) {
			if (isValueField(value, key)) return true;
			if (typeof field === "string" && safeText(value, key, field) !== field) return true;
			pending.push(field);
		}
	}
	return false;
}

function copyWithoutBoundValues(value: unknown, copies: Map<unknown, unknown>): unknown {
	if (typeof value === "string") return messageWithoutBoundValues(value);
	if (!isSearched(value)) return value;
	const known = copies.get(value);
	if (known) return known;

	const copy: Fields = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
	copies.set(value, copy);
	for (const [key, descriptor] of dataFields(value)) {
		if (isValueField(value, key)) continue;
		const field = descriptor.value;
		Object.defineProperty(copy, key, {
			// A frozen error must still give a copy that the log can work on.
			configurable: !(Array.isArray(value) && key === "length"),
			enumerable: descriptor.enumerable,
			writable: true,
			value:
				typeof field === "string"
					? safeText(value, key, field)
					: copyWithoutBoundValues(field, copies),
		});
	}
	if (value instanceof Error && typeof value.stack === "string") {
		Object.defineProperty(copy, "stack", {
			configurable: true,
			enumerable: false,
			writable: true,
			value: safeText(value, "stack", value.stack),
		});
	}
	return copy;
}

/**
 * `value` without the bound values of a failed query in it or in anything it holds, such as a
 * nested cause. Returns a copy, so the error that is thrown stays whole, and `value` itself when
 * there is nothing to remove. Never throws: a value that cannot be read is replaced as a whole.
 */
export function withoutBoundValues<T>(value: T): T {
	try {
		return holdsBoundValues(value) ? (copyWithoutBoundValues(value, new Map()) as T) : value;
	} catch {
		return new Error("Not logged: could not be checked for the values of a failed query") as T;
	}
}
