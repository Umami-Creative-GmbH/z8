import "server-only";

import { sql } from "drizzle-orm";
import type { db as applicationDatabase } from "@/db";
import { type AuditTrail, withAuditTrail } from "@/lib/audit-trail";
import { EmergencyContactsRefusal } from "./types";

/**
 * An emergency contacts write the database refused. It names at most the
 * PostgreSQL error code and carries no cause: the driver's error holds the
 * query's parameters and PostgreSQL's detail may echo the row, so either would
 * put names and phone numbers into logs and trace spans.
 */
export class EmergencyContactsWriteFailure extends Error {
	constructor(readonly code: string | undefined) {
		super(
			code
				? `The emergency contacts could not be saved (PostgreSQL ${code})`
				: "The emergency contacts could not be saved",
		);
		this.name = "EmergencyContactsWriteFailure";
	}
}

type Database = typeof applicationDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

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

type Scope = { organizationId: string; employeeId: string };

/**
 * The one way the module writes: `work` runs in a transaction with an audit
 * trail forwarded after commit. A refusal passes through; any other failure
 * becomes a value-free `EmergencyContactsWriteFailure`.
 *
 * Writes for the same employee run one after the other: after the organization
 * row (`FOR KEY SHARE`, the lock order an Employment ending holding it `FOR
 * UPDATE` relies on), the transaction locks the employee's emergency contacts,
 * so `work` reads them as every earlier write left them.
 */
export async function inEmergencyContactsWriteTransaction<T>(
	database: Database,
	scope: Scope,
	work: (tx: Transaction, audit: AuditTrail) => Promise<T>,
): Promise<T> {
	try {
		return await withAuditTrail((audit) =>
			database.transaction(async (tx) => {
				await lockEmergencyContacts(tx, scope);
				return work(tx, audit);
			}),
		);
	} catch (error) {
		throw error instanceof EmergencyContactsRefusal
			? error
			: new EmergencyContactsWriteFailure(sqlStateOf(error));
	}
}

/**
 * Takes the write lock on one employee's emergency contacts until the
 * transaction ends, after the organization row. Taking it again in the same
 * transaction is a no-op, so an Employment ending (#2111) deleting them may
 * take it inside its own transaction.
 */
export async function lockEmergencyContacts(client: Pick<Transaction, "execute">, scope: Scope) {
	await client.execute(
		sql`select id from organization where id = ${scope.organizationId} for key share`,
	);
	const lockKey = `emergency-contacts:${scope.organizationId}:${scope.employeeId}`;
	await client.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
}
