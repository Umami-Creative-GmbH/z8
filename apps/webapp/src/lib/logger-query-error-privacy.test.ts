import { DrizzleQueryError } from "drizzle-orm/errors";
import { Cause, Exit } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseError } from "@/lib/effect/errors";
import { captureLogLines } from "@/test/log-redaction";
import { notNullFailure, postgresFailure } from "@/test/postgres-failure";
import { logger } from "./logger";

const CLIENT_IP = "203.0.113.42";
/** Free text with a line that looks like a stack frame. */
const NOTE = "Caring for my sick child\n    at clinic (file:///Dr-Example.js:1:2)";
const QUERY = 'insert into "session" ("ip_address", "note") values ($1, $2)';

function failedQuery(cause: Error = notNullFailure([CLIENT_IP, NOTE])): DrizzleQueryError {
	return new DrizzleQueryError(QUERY, [CLIENT_IP, NOTE], cause);
}

function databaseError(cause: unknown): DatabaseError {
	return new DatabaseError({
		message: "Database query failed: session.insert",
		operation: "session.insert",
		cause,
	});
}

describe("logger with a failed query (#2355)", () => {
	let lines: string[];
	let restore: () => void;

	beforeEach(() => {
		({ lines, restore } = captureLogLines(logger));
	});
	afterEach(() => restore());

	/** The one line that `log` wrote, checked for the bound values. */
	function loggedLine(log: () => void): { text: string; line: Record<string, any> } {
		log();
		expect(lines).toHaveLength(1);
		const text = lines[0] ?? "";
		expect(text).not.toContain(CLIENT_IP);
		expect(text).not.toContain("sick child");
		expect(text).not.toContain("Dr-Example");
		return { text, line: JSON.parse(text) };
	}

	it.each(["error", "err"])("logs no bound value under `%s`", (key) => {
		const { line } = loggedLine(() => logger.error({ [key]: failedQuery() }, "failed"));

		expect(line[key]).toMatchObject({ type: "DrizzleQueryError", query: QUERY });
		expect(line[key].message).toContain(`Failed query: ${QUERY}`);
		expect(line[key].message).toContain('null value in column "token"');
		expect(line[key].stack).toContain("logger-query-error-privacy.test.ts");
		expect(line[key].stack).toContain("Parser.parseErrorMessage");
		expect(line[key]).not.toHaveProperty("params");
	});

	it("logs no bound value of a nested cause", () => {
		const { line } = loggedLine(() =>
			logger.error(
				{ error: new Error("Request failed", { cause: databaseError(failedQuery()) }) },
				"failed",
			),
		);

		expect(line.error.message).toContain(
			`Request failed: Database query failed: session.insert: Failed query: ${QUERY}`,
		);
		expect(line.error.stack).toContain("logger-query-error-privacy.test.ts");
	});

	it("keeps the fields of a PostgreSQL error that locate the failure, not the row", () => {
		const { line } = loggedLine(() =>
			logger.error({ error: notNullFailure([CLIENT_IP, NOTE]) }, "failed"),
		);

		expect(line.error).toMatchObject({
			code: "23502",
			schema: "public",
			table: "session",
			column: "token",
			message: 'null value in column "token" of relation "session" violates not-null constraint',
		});
		expect(line.error).not.toHaveProperty("detail");
	});

	it("names the SQLSTATE, constraint, table and column of a nested PostgreSQL error", () => {
		const cause = Object.assign(notNullFailure([CLIENT_IP, NOTE]), { constraint: "session_check" });
		const { line } = loggedLine(() =>
			logger.error({ error: databaseError(failedQuery(cause)) }, "failed"),
		);

		expect(line.error).toMatchObject({
			operation: "session.insert",
			code: "23502",
			constraint: "session_check",
			table: "session",
			column: "token",
		});
	});

	it.each([
		["22P02", 'invalid input syntax for type inet: "', '"'],
		["22P02", 'invalid input value for enum role: "', '"'],
		["22003", 'value "', '" is out of range for type integer'],
		["22007", 'invalid value "', '" for "YYYY"'],
	])("drops the value that PostgreSQL quotes in its message (%s %s)", (code, before, after) => {
		const message = `${before}${CLIENT_IP} "${NOTE}"${after}`;
		const { line } = loggedLine(() =>
			logger.error({ error: failedQuery(postgresFailure(message, { code })) }, "failed"),
		);

		expect(line.error.message).toContain(before.slice(0, -1));
		expect(line.error.stack).toContain("Parser.parseErrorMessage");
	});

	it.each([
		["the error alone", () => logger.error(failedQuery())],
		["an object without a message", () => logger.error({ err: failedQuery() })],
		["its message as `error`", () => logger.error({ error: failedQuery().message }, "failed")],
		["another key", () => logger.error({ cause: failedQuery() }, "failed")],
		["the line's message", () => logger.error(`Save failed: ${failedQuery().message}`)],
		["a list of errors", () => logger.error({ error: new AggregateError([failedQuery()], "All") })],
		[
			"another error's property",
			() =>
				logger.error({
					error: Object.assign(new Error("x"), { inner: { failure: failedQuery() } }),
				}),
		],
	])("logs no bound value when given %s", (_what, log) => {
		expect(loggedLine(log).text).toContain("values ($1, $2)");
	});

	it.each([
		["a failure", () => Cause.fail(databaseError(failedQuery()))],
		["a defect", () => Cause.die(failedQuery())],
		["an exit", () => Exit.fail(databaseError(failedQuery()))],
	])("logs no bound value of %s that Effect carries", (_what, build) => {
		loggedLine(() => logger.error({ cause: build(), error: build() }, "failed"));
	});

	it("still writes a line for an error that cannot be read", () => {
		const unreadable = Object.defineProperty(new Error("x"), "message", {
			get() {
				throw new Error("unreadable");
			},
		});

		const { line } = loggedLine(() => logger.error({ error: unreadable }, "failed"));

		expect(line.msg).toBe("failed");
	});

	it("survives errors that name each other as cause", () => {
		const outer = databaseError(undefined);
		const query = failedQuery(outer as unknown as Error);
		Object.assign(outer, { cause: query });

		loggedLine(() => logger.error({ error: outer }, "failed"));
	});

	it("does not change the error", () => {
		const cause = notNullFailure([CLIENT_IP, NOTE]);
		const error = failedQuery(cause);
		const { message, stack } = error;

		loggedLine(() => logger.error({ error }, "failed"));

		expect(error).toMatchObject({ message, stack, params: [CLIENT_IP, NOTE] });
		expect(error.cause).toBe(cause);
		expect((cause as Error & { detail: string }).detail).toContain(CLIENT_IP);
	});

	it("logs other errors as they are", () => {
		const error = Object.assign(new Error('Unknown value "blue"'), {
			code: "E2BIG",
			detail: "not a colour",
			params: ["blue"],
		});
		logger.error({ error }, "failed");

		expect(JSON.parse(lines[0] ?? "").error).toEqual({
			type: "Error",
			message: 'Unknown value "blue"',
			stack: error.stack,
			code: "E2BIG",
			detail: "not a colour",
			params: ["blue"],
		});
	});
});
