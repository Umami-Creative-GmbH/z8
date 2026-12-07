import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { auditLog } from "@/db/schema";
import type { AuditAction, AuditActionPair, AuditLogEntry } from "@/lib/audit-logger";
import {
	type AuthTransaction,
	currentAuthTransaction,
	queueAfterAuthTransactionCommit,
} from "@/lib/auth/auth-transaction";
import { createLogger } from "@/lib/logger";
import { sendToExternalAuditSink } from "./external-sink";
import { auditEntityRuleOf, auditRuleOf } from "./rules";
import type { auditEntityRules } from "./rules/entities";

const logger = createLogger("AuditTrail");

type AuditRow = typeof auditLog.$inferInsert;

/** Any client that can insert inside the caller's transaction. */
export type AuditInsertClient = {
	insert(table: typeof auditLog): {
		values: { (row: AuditRow): PromiseLike<unknown>; (rows: AuditRow[]): PromiseLike<unknown> };
	};
};

/** Every entity type with a declared rule. */
export type AuditEntityType = keyof typeof auditEntityRules;

type AuditRecordDetails = {
	organizationId: string;
	actorUserId: string;
	actorEmail?: string;
	targetId: string;
	employeeId?: string | null;
	changes?: Record<string, unknown> | null;
	metadata?: Record<string, unknown> | null;
	ipAddress?: string | null;
	userAgent?: string | null;
	/** When it happened; now by default. */
	timestamp?: Date;
};

/** One audit entry as a store records it. */
export type AuditRecord = AuditRecordDetails & {
	action: `${AuditAction}`;
	targetType: AuditEntityType;
};

type VerbOf<Pair> = Pair extends `${infer Type}:${infer Verb}`
	? { targetType: Type; action: Verb }
	: never;

/** An entry of an older writer whose action is a generic verb, declared with its entity type. */
export type AuditVerbRecord = AuditRecordDetails & VerbOf<AuditActionPair>;

type AnyAuditRecord = AuditRecord | AuditVerbRecord;

/** The trail of the innermost `withAuditTrail` running here. */
const runningTrail = new AsyncLocalStorage<AuditTrail>();

/**
 * The audit entries of one write. Each row is inserted in the write's own transaction, so it
 * commits or rolls back with the change. An entry whose action rule allows forwarding reaches the
 * external audit service once the outermost transaction committed.
 *
 * Get one from `withAuditTrail`, `withCallerAuditTrail` or `unforwardedAuditTrail`; only tests
 * build one themselves.
 */
export class AuditTrail {
	readonly #pending: AuditLogEntry[] = [];
	#running = false;
	/** The Better Auth transaction this trail started in. */
	#startedIn: AuthTransaction | null = null;

	/**
	 * Inserts the entry and returns its row id. Throws, so the change rolls back, when the entity
	 * type forbids the employee id it is given (#2122).
	 */
	async record(tx: AuditInsertClient, record: AnyAuditRecord): Promise<string> {
		const id = randomUUID();
		const { row, entry } = auditRowOf(id, record);
		await insertAuditRows(tx, row);
		this.#keep(entry);
		return id;
	}

	/** `record` for several entries in one insert; returns their row ids in order. */
	async recordBatch(tx: AuditInsertClient, records: readonly AnyAuditRecord[]): Promise<string[]> {
		if (records.length === 0) return [];
		const ids = records.map(() => randomUUID());
		const rows = records.map((record, index) => auditRowOf(ids[index] as string, record));
		await insertAuditRows(
			tx,
			rows.map(({ row }) => row),
		);
		for (const { entry } of rows) this.#keep(entry);
		return ids;
	}

	/**
	 * Wraps the body of a transaction that may be retried, or of a savepoint its transaction may
	 * survive. A body that throws leaves nothing to forward, and running it again drops what the run
	 * before recorded, whose commit failed.
	 */
	attempt<Args extends unknown[], T>(
		body: (...args: Args) => Promise<T>,
	): (...args: Args) => Promise<T> {
		let recorded: AuditLogEntry[] = [];
		return async (...args) => {
			const failed = new Set(recorded);
			const kept = this.#pending.filter((entry) => !failed.has(entry));
			this.#pending.splice(0, this.#pending.length, ...kept);
			const start = this.#pending.length;
			try {
				return await body(...args);
			} catch (error) {
				this.#pending.length = start;
				throw error;
			} finally {
				recorded = this.#pending.slice(start);
			}
		};
	}

	#keep(entry: AuditLogEntry | null): void {
		if (entry) this.#pending.push(entry);
	}

	/**
	 * Passes the entries to the trail around this one, or forwards them once nothing is around. A
	 * Better Auth transaction between the two trails commits first, or drops them.
	 */
	async #release(outer: AuditTrail | undefined): Promise<void> {
		const entries = this.#pending.splice(0);
		if (entries.length === 0) return;
		const passOn = async () => {
			if (outer && outer.#running) outer.#pending.push(...entries);
			else for (const entry of entries) sendToExternalAuditSink(entry);
		};
		const inOneTransaction =
			outer && outer.#running && outer.#startedIn === currentAuthTransaction();
		await (inOneTransaction ? passOn() : queueAfterAuthTransactionCommit(passOn));
	}

	static async withOwn<T>(run: (audit: AuditTrail) => Promise<T>): Promise<T> {
		const outer = runningTrail.getStore();
		const audit = new AuditTrail();
		audit.#running = true;
		audit.#startedIn = currentAuthTransaction();
		let result: T;
		try {
			result = await runningTrail.run(audit, () => run(audit));
		} finally {
			audit.#running = false;
		}
		await audit.#release(outer);
		return result;
	}

	static async withCallers<T>(
		run: (audit: AuditTrail) => Promise<T>,
	): Promise<{ result: T; forwardAfterCommit: () => Promise<void> }> {
		const audit = new AuditTrail();
		const result = await run(audit);
		return { result, forwardAfterCommit: () => audit.#release(runningTrail.getStore()) };
	}
}

/**
 * Runs a write whose transaction completes inside `run`, then forwards its audit entries. A
 * rejected `run` (a rolled-back transaction) forwards nothing.
 *
 * The outermost owner decides: inside another `withAuditTrail` the entries wait for that one, and
 * inside Better Auth's transaction for its commit. So a transaction that calls a module with a
 * trail of its own needs a `withAuditTrail` around it.
 *
 * One run covers one transaction. Wrap a body that may run again in `audit.attempt`.
 */
export function withAuditTrail<T>(run: (audit: AuditTrail) => Promise<T>): Promise<T> {
	return AuditTrail.withOwn(run);
}

/**
 * A trail for a module that writes in its caller's transaction and hands the caller an after-commit
 * step: that step calls `forwardAfterCommit`. A transaction that rolls back never gets there.
 */
export function withCallerAuditTrail<T>(
	run: (audit: AuditTrail) => Promise<T>,
): Promise<{ result: T; forwardAfterCommit: () => Promise<void> }> {
	return AuditTrail.withCallers(run);
}

/** A trail whose entries are stored but never forwarded, for a write without an after-commit step. */
export function unforwardedAuditTrail(): AuditTrail {
	return new AuditTrail();
}

/**
 * The database client (`db`), not a transaction or the client of Better Auth's adapter, which joins
 * its transaction: a standalone entry commits on its own.
 */
export type StandaloneAuditClient = {
	transaction(run: (tx: AuditInsertClient) => Promise<void>): Promise<void>;
	rollback?: never;
};

/**
 * Writes an entry that belongs to no change, and forwards it once stored. When the insert fails,
 * `throw` raises the error; `report` logs the action and the organization and returns null.
 */
export async function recordStandalone(
	db: StandaloneAuditClient,
	record: AnyAuditRecord,
	options: { onFailure: "throw" | "report" },
): Promise<string | null> {
	const id = randomUUID();
	// Outside the try: an entry that must not exist is a bug, not a failed insert.
	if (auditEntityRuleOf(record.targetType)?.employeeIdForbidden) {
		throw new Error(`An audit entry on ${record.targetType} is recorded only with its change`);
	}
	const { row, entry } = auditRowOf(id, record);
	try {
		// In a transaction, because the pool logs a failed query of its own with the row in it.
		await db.transaction((tx) => insertAuditRows(tx, row));
	} catch (error) {
		if (options.onFailure === "throw") throw error;
		logger.error(
			{ action: record.action, organizationId: record.organizationId },
			"Could not store an audit entry",
		);
		return null;
	}
	if (entry) sendToExternalAuditSink(entry);
	return id;
}

/**
 * A failed insert into `audit_log`. drizzle-orm's error and PostgreSQL's detail repeat the whole
 * row, and callers log what they catch, so this keeps only what tells a retry or a refusal apart.
 */
class AuditInsertError extends Error {
	readonly code?: string;
	readonly constraint?: string;

	constructor({ cause }: DrizzleQueryError) {
		super("Could not store an audit entry");
		this.name = "AuditInsertError";
		const { code, constraint } = (cause ?? {}) as { code?: string; constraint?: string };
		if (code) this.code = code;
		if (constraint) this.constraint = constraint;
	}
}

/** The one insert into `audit_log` of this module. */
async function insertAuditRows(tx: AuditInsertClient, rows: AuditRow | AuditRow[]): Promise<void> {
	const insert = tx.insert(auditLog);
	try {
		await (Array.isArray(rows) ? insert.values(rows) : insert.values(rows));
	} catch (error) {
		throw error instanceof DrizzleQueryError ? new AuditInsertError(error) : error;
	}
}

/** The row to store and, when its action rule allows forwarding, the entry to forward. */
function auditRowOf(
	id: string,
	record: AnyAuditRecord,
): { row: AuditRow; entry: AuditLogEntry | null } {
	const { action, targetType: entityType } = record;
	const rule = auditRuleOf({ entityType, action });
	// An action that stores its actor there is refused too, also when it has no actor to store.
	if (
		auditEntityRuleOf(entityType)?.employeeIdForbidden &&
		(record.employeeId || rule?.employeeIdIsActor)
	) {
		throw new Error(`An audit entry on ${entityType} must not name the employee`);
	}
	const timestamp = record.timestamp ?? new Date();
	const metadata =
		record.actorEmail === undefined
			? record.metadata
			: { ...record.metadata, actorEmail: record.actorEmail };
	const row: AuditRow = {
		id,
		organizationId: record.organizationId,
		entityType,
		entityId: record.targetId,
		action,
		performedBy: record.actorUserId,
		employeeId: record.employeeId ?? null,
		changes: record.changes ? JSON.stringify(record.changes) : null,
		metadata: metadata ? JSON.stringify(metadata) : null,
		ipAddress: record.ipAddress ?? null,
		userAgent: record.userAgent ?? null,
		timestamp,
	};
	const forwarded = rule?.forward === "allow" && auditEntityRuleOf(entityType)?.forward !== "never";
	if (!forwarded) return { row, entry: null };
	return {
		row,
		entry: {
			action: action as AuditLogEntry["action"],
			actorId: record.actorUserId,
			actorEmail: record.actorEmail,
			employeeId: record.employeeId ?? undefined,
			targetId: record.targetId,
			targetType: entityType as AuditLogEntry["targetType"],
			organizationId: record.organizationId,
			changes: record.changes ?? undefined,
			metadata: record.metadata ?? undefined,
			ipAddress: record.ipAddress ?? undefined,
			userAgent: record.userAgent ?? undefined,
			timestamp,
		},
	};
}
