import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { employeeBankAccount } from "@/db/schema/personal-details";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { BankAccountValue } from "./validation";

/**
 * The bank account history table, reached only through the personal details
 * module. Every query is scoped by organization and employee.
 */

type Reader = Pick<DatabaseClient, "select">;
type Writer = Pick<DatabaseClient, "insert">;
type Deleter = Pick<DatabaseClient, "delete">;

export type StoredBankAccountEntry = {
	validFrom: string;
	value: BankAccountValue | null;
};

/** Who recorded an entry and when: the personal data export shows it (#2074). */
export type StoredEntryRecord = {
	createdAt: Date;
	createdBy: string | null;
	updatedAt: Date;
	updatedBy: string | null;
};

/** The employee's bank account history in the organization, latest valid-from first. */
export async function loadBankAccountHistory(
	db: Reader,
	scope: { organizationId: string; employeeId: string },
): Promise<StoredBankAccountEntry[]> {
	const rows = await db
		.select({
			validFrom: employeeBankAccount.validFrom,
			accountHolder: employeeBankAccount.accountHolder,
			iban: employeeBankAccount.iban,
			bic: employeeBankAccount.bic,
		})
		.from(employeeBankAccount)
		.where(
			and(
				eq(employeeBankAccount.organizationId, scope.organizationId),
				eq(employeeBankAccount.employeeId, scope.employeeId),
			),
		)
		.orderBy(desc(employeeBankAccount.validFrom));
	return rows.map((row) => ({
		validFrom: row.validFrom,
		value:
			row.accountHolder !== null && row.iban !== null
				? { accountHolder: row.accountHolder, iban: row.iban, bic: row.bic }
				: null,
	}));
}

/**
 * The employee's bank account history in the organization with who recorded each
 * entry, earliest valid-from first: for the personal data export (#2074).
 */
export async function loadBankAccountRecords(
	db: Reader,
	scope: { organizationId: string; employeeId: string },
): Promise<(StoredBankAccountEntry & StoredEntryRecord)[]> {
	const rows = await db
		.select({
			validFrom: employeeBankAccount.validFrom,
			accountHolder: employeeBankAccount.accountHolder,
			iban: employeeBankAccount.iban,
			bic: employeeBankAccount.bic,
			createdAt: employeeBankAccount.createdAt,
			createdBy: employeeBankAccount.createdBy,
			updatedAt: employeeBankAccount.updatedAt,
			updatedBy: employeeBankAccount.updatedBy,
		})
		.from(employeeBankAccount)
		.where(
			and(
				eq(employeeBankAccount.organizationId, scope.organizationId),
				eq(employeeBankAccount.employeeId, scope.employeeId),
			),
		)
		.orderBy(asc(employeeBankAccount.validFrom));
	return rows.map(({ accountHolder, iban, bic, ...record }) => ({
		...record,
		value: accountHolder !== null && iban !== null ? { accountHolder, iban, bic } : null,
	}));
}

/**
 * Records `value` (null ends the bank account) from `validFrom`. A row with the
 * same valid-from is replaced: `replaced` tells the caller it was a correction.
 */
export async function writeBankAccountEntry(
	db: Writer,
	entry: {
		organizationId: string;
		employeeId: string;
		validFrom: string;
		value: BankAccountValue | null;
		actorUserId: string;
	},
): Promise<{ replaced: boolean }> {
	const value = {
		accountHolder: entry.value?.accountHolder ?? null,
		iban: entry.value?.iban ?? null,
		bic: entry.value?.bic ?? null,
	};
	const [row] = await db
		.insert(employeeBankAccount)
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
				employeeBankAccount.organizationId,
				employeeBankAccount.employeeId,
				employeeBankAccount.validFrom,
			],
			set: { ...value, updatedBy: entry.actorUserId, updatedAt: sql`now()` },
		})
		// PostgreSQL sets xmax on the row an upsert updated, not on one it inserted.
		.returning({ inserted: sql<boolean>`(xmax = 0)` });
	return { replaced: row?.inserted === false };
}

/**
 * Removes the entries with a valid-from after `after`: an end supersedes them,
 * so no value comes into force after it. Returns how many were removed.
 */
export async function removeBankAccountEntriesAfter(
	db: Deleter,
	scope: { organizationId: string; employeeId: string; after: string },
): Promise<number> {
	const removed = await db
		.delete(employeeBankAccount)
		.where(
			and(
				eq(employeeBankAccount.organizationId, scope.organizationId),
				eq(employeeBankAccount.employeeId, scope.employeeId),
				gt(employeeBankAccount.validFrom, scope.after),
			),
		)
		.returning({ validFrom: employeeBankAccount.validFrom });
	return removed.length;
}
