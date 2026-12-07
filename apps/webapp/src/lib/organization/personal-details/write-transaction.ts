import "server-only";

import { sql } from "drizzle-orm";
import type { db as applicationDatabase } from "@/db";
import { type AuditTrail, unforwardedAuditTrail, withAuditTrail } from "@/lib/audit-trail";
import { type PersonalDetailsRequestPart, PersonalDetailsRefusal } from "./types";

/**
 * A personal details write the database refused. It names at most the
 * PostgreSQL error code and carries no cause: the driver's error holds the
 * query's parameters and PostgreSQL's detail may echo the row, so either would
 * put IBANs, BICs or account holders into logs and trace spans.
 */
export class PersonalDetailsWriteFailure extends Error {
	constructor(readonly code: string | undefined) {
		super(
			code
				? `The personal details could not be saved (PostgreSQL ${code})`
				: "The personal details could not be saved",
		);
		this.name = "PersonalDetailsWriteFailure";
	}
}

type Database = typeof applicationDatabase;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** The PostgreSQL error code along `error`'s cause chain, and nothing else of it. */
function sqlStateOf(error: unknown): string | undefined {
	const seen = new Set<unknown>();
	let current = error;
	while (current !== null && typeof current === "object" && !seen.has(current)) {
		seen.add(current);
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string" && SQLSTATE.test(code)) return code;
		current = (current as { cause?: unknown }).cause;
	}
	return undefined;
}

/**
 * The one part of one employee's personal details a write changes. Every write
 * of any of an employee's children takes the one `child` lock.
 */
export type PersonalDetailsWriteScope = {
	organizationId: string;
	employeeId: string;
	part: PersonalDetailsRequestPart;
};

/**
 * The one way the module writes personal details: `work` runs in a transaction
 * with an audit trail forwarded after commit. A refusal passes through; any
 * other failure becomes a value-free `PersonalDetailsWriteFailure`.
 *
 * Writes to the same part of the same employee run one after the other: the
 * transaction first takes a lock on `scope`, so `work` reads the part's history
 * as every earlier write left it (two overlapping ends never both survive).
 */
export async function inPersonalDetailsWriteTransaction<T>(
	database: Database,
	scope: PersonalDetailsWriteScope,
	work: (tx: Transaction, audit: AuditTrail) => Promise<T>,
): Promise<T> {
	return inPersonalDetailsWrite(
		scope,
		(body) => database.transaction(body),
		(tx) => tx,
		work,
	);
}

type LockClient = Pick<Transaction, "execute">;

/**
 * The same write boundary over a transaction another module opens, such as the
 * approval runtime deciding a personal details change request (#2072): `open`
 * runs its body in that transaction, `clientOf` names the transaction's database
 * client. The lock, the audit trail and the value-free failure are the same.
 */
export async function inPersonalDetailsWrite<T, Context>(
	scope: PersonalDetailsWriteScope,
	open: <R>(body: (context: Context) => Promise<R>) => Promise<R>,
	clientOf: (context: Context) => LockClient,
	work: (context: Context, audit: AuditTrail) => Promise<T>,
): Promise<T> {
	try {
		return await withAuditTrail((audit) =>
			open((context) => lockedWrite(scope, audit, clientOf(context), () => work(context, audit))),
		);
	} catch (error) {
		throw valueFree(error);
	}
}

/**
 * The same write boundary inside a transaction a caller already holds, with the
 * caller's audit trail: Employment ending (#2075) cancelling a leaver's open
 * requests inside the cause's transaction, whose audit rows commit with it.
 * `open` runs its body in (a savepoint of) that transaction, as in
 * `inPersonalDetailsWrite`.
 */
export async function inPersonalDetailsWriteWithin<T, Context>(
	audit: AuditTrail,
	scope: PersonalDetailsWriteScope,
	open: <R>(body: (context: Context) => Promise<R>) => Promise<R>,
	clientOf: (context: Context) => LockClient,
	work: (context: Context) => Promise<T>,
): Promise<T> {
	try {
		return await open((context) =>
			lockedWrite(scope, audit, clientOf(context), () => work(context)),
		);
	} catch (error) {
		throw valueFree(error);
	}
}

async function lockedWrite<T>(
	scope: PersonalDetailsWriteScope,
	audit: AuditTrail,
	client: LockClient,
	work: () => Promise<T>,
): Promise<T> {
	await lockOrganizationRow(client, scope.organizationId);
	await lockPersonalDetailsPart(client, scope);
	auditTrails.set(client, audit);
	return work();
}

function valueFree(error: unknown): Error {
	return error instanceof PersonalDetailsRefusal
		? error
		: new PersonalDetailsWriteFailure(sqlStateOf(error));
}

/**
 * Lock order: the organization row before the part lock. An employment ending
 * holds the organization row `FOR UPDATE` and then takes the part locks of the
 * leaver (#2075); a write would otherwise hold the part lock and wait for that
 * row at its first insert (a foreign key takes `FOR KEY SHARE` on it). `FOR KEY
 * SHARE` waits only for such an exclusive lock, never for another write.
 */
async function lockOrganizationRow(client: LockClient, organizationId: string) {
	await client.execute(sql`select id from organization where id = ${organizationId} for key share`);
}

/**
 * Takes the write lock on one part of one employee's personal details until the
 * transaction ends. Taking it again in the same transaction is a no-op, so a
 * write reached from inside another write's transaction (an approval decision
 * applying a request) may take it again.
 */
export async function lockPersonalDetailsPart(
	client: LockClient,
	scope: PersonalDetailsWriteScope,
) {
	const lockKey = `personal-details:${scope.organizationId}:${scope.employeeId}:${scope.part}`;
	await client.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
}

const auditTrails = new WeakMap<object, AuditTrail>();

/**
 * The audit trail of the write whose transaction `client` is: entries recorded
 * in it reach the external audit service after commit. A transaction no write
 * boundary opened gets a trail of its own; its entries are stored with the
 * transaction but not forwarded.
 */
export function auditTrailOf(client: object): AuditTrail {
	return auditTrails.get(client) ?? unforwardedAuditTrail();
}
