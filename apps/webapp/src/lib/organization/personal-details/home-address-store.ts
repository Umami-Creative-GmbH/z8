import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { employeeHomeAddress } from "@/db/schema/personal-details";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { StoredEntryRecord } from "./bank-account-store";
import type { HomeAddressValue } from "./home-address";

/**
 * The home address history table (#2108), reached only through the personal
 * details module. Every query is scoped by organization and employee.
 */

type Reader = Pick<DatabaseClient, "select">;
type Writer = Pick<DatabaseClient, "insert">;
type Deleter = Pick<DatabaseClient, "delete">;

type Scope = { organizationId: string; employeeId: string };

export type StoredHomeAddressEntry = {
	validFrom: string;
	value: HomeAddressValue | null;
};

const columns = {
	validFrom: employeeHomeAddress.validFrom,
	street: employeeHomeAddress.street,
	additionalLine: employeeHomeAddress.additionalLine,
	postalCode: employeeHomeAddress.postalCode,
	city: employeeHomeAddress.city,
	country: employeeHomeAddress.country,
};

type Row = {
	street: string | null;
	additionalLine: string | null;
	postalCode: string | null;
	city: string | null;
	country: string | null;
};

function valueOf({ street, additionalLine, postalCode, city, country }: Row) {
	return postalCode !== null && city !== null && country !== null
		? { street, additionalLine, postalCode, city, country }
		: null;
}

function ofEmployee(scope: Scope) {
	return and(
		eq(employeeHomeAddress.organizationId, scope.organizationId),
		eq(employeeHomeAddress.employeeId, scope.employeeId),
	);
}

/** The employee's home address history in the organization, latest valid-from first. */
export async function loadHomeAddressHistory(
	db: Reader,
	scope: Scope,
): Promise<StoredHomeAddressEntry[]> {
	const rows = await db
		.select(columns)
		.from(employeeHomeAddress)
		.where(ofEmployee(scope))
		.orderBy(desc(employeeHomeAddress.validFrom));
	return rows.map((row) => ({ validFrom: row.validFrom, value: valueOf(row) }));
}

/**
 * The employee's home address history in the organization with who recorded
 * each entry, earliest valid-from first: for the personal data export (#2111).
 */
export async function loadHomeAddressRecords(
	db: Reader,
	scope: Scope,
): Promise<(StoredHomeAddressEntry & StoredEntryRecord)[]> {
	const rows = await db
		.select({
			...columns,
			createdAt: employeeHomeAddress.createdAt,
			createdBy: employeeHomeAddress.createdBy,
			updatedAt: employeeHomeAddress.updatedAt,
			updatedBy: employeeHomeAddress.updatedBy,
		})
		.from(employeeHomeAddress)
		.where(ofEmployee(scope))
		.orderBy(asc(employeeHomeAddress.validFrom));
	return rows.map((row) => ({
		validFrom: row.validFrom,
		value: valueOf(row),
		createdAt: row.createdAt,
		createdBy: row.createdBy,
		updatedAt: row.updatedAt,
		updatedBy: row.updatedBy,
	}));
}

/**
 * Records `value` (null ends the home address) from `validFrom`, the whole
 * address at once. A row with the same valid-from is replaced: `replaced` tells
 * the caller it was a correction.
 */
export async function writeHomeAddressEntry(
	db: Writer,
	entry: Scope & { validFrom: string; value: HomeAddressValue | null; actorUserId: string },
): Promise<{ replaced: boolean }> {
	const value = {
		street: entry.value?.street ?? null,
		additionalLine: entry.value?.additionalLine ?? null,
		postalCode: entry.value?.postalCode ?? null,
		city: entry.value?.city ?? null,
		country: entry.value?.country ?? null,
	};
	const [row] = await db
		.insert(employeeHomeAddress)
		.values({
			organizationId: entry.organizationId,
			employeeId: entry.employeeId,
			validFrom: entry.validFrom,
			...value,
			createdBy: entry.actorUserId,
			updatedBy: entry.actorUserId,
		})
		.onConflictDoUpdate({
			target: [
				employeeHomeAddress.organizationId,
				employeeHomeAddress.employeeId,
				employeeHomeAddress.validFrom,
			],
			set: { ...value, updatedBy: entry.actorUserId, updatedAt: sql`now()` },
		})
		// PostgreSQL sets xmax on the row an upsert updated, not on one it inserted.
		.returning({ inserted: sql<boolean>`(xmax = 0)` });
	return { replaced: row?.inserted === false };
}

/**
 * Removes the entries with a valid-from after `after`: an end supersedes them,
 * so no address comes into force after it. Returns how many were removed.
 */
export async function removeHomeAddressEntriesAfter(
	db: Deleter,
	scope: Scope & { after: string },
): Promise<number> {
	const removed = await db
		.delete(employeeHomeAddress)
		.where(and(ofEmployee(scope), gt(employeeHomeAddress.validFrom, scope.after)))
		.returning({ validFrom: employeeHomeAddress.validFrom });
	return removed.length;
}
