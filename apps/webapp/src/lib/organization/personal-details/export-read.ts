import "server-only";

import type { db as applicationDatabase } from "@/db";
import { type Clock, plainDateAt, systemClock } from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { loadBankAccountRecords, type StoredEntryRecord } from "./bank-account-store";
import { loadEveryEmployeeChangeRequest, type StoredChangeRequest } from "./change-request-store";
import type { HealthInsuranceValue } from "./health-insurance";
import { holdsHealthInsurance, loadHealthInsuranceRecords } from "./health-insurance-store";
import type { BankAccountValue } from "./validation";

/*
 * The personal details module's read for the personal data export (#2074, spec
 * #2068). Not a viewer's read: the export pipeline has already decided who may
 * export whose data (the employee themselves, or an org admin), and the export
 * is the complete answer to a request for access. So it returns everything the
 * organization keeps, in full: no masking, every entry of every history
 * (ended and future ones), every change request, and the health insurance an
 * External Contractor keeps hidden (in history and requests), since it is
 * still data held about them.
 */

type Reader = Pick<typeof applicationDatabase, "select">;

/** One recorded entry: in force from `validFrom`; a null value ended the part. */
export type PersonalDetailsExportEntry<Value> = StoredEntryRecord & {
	/** A plain calendar day, YYYY-MM-DD. */
	validFrom: string;
	value: Value | null;
	/** The entry in force on the export's day (`on`). */
	inForce: boolean;
};

export type PersonalDetailsExport = {
	/** The export's day in the organization's timezone; YYYY-MM-DD. */
	on: string;
	/** Earliest valid-from first. */
	bankAccounts: PersonalDetailsExportEntry<BankAccountValue>[];
	/**
	 * Earliest valid-from first. Kept for an External Contractor too, but then
	 * none is in force: a contractor has no health insurance.
	 */
	healthInsurance: PersonalDetailsExportEntry<HealthInsuranceValue>[];
	/**
	 * The employee's personal details change requests, earliest first, whatever
	 * their status, with the value in force when asked (`original`), the
	 * requested value, their note and the decision.
	 */
	requests: PersonalDetailsExportRequest[];
};

export type PersonalDetailsExportRequest = StoredChangeRequest;

/**
 * Marks the entry in force on `on` of a history ordered earliest valid-from
 * first; none when `on` is null.
 */
function withInForce<Value>(
	entries: (StoredEntryRecord & { validFrom: string; value: Value | null })[],
	on: string | null,
): PersonalDetailsExportEntry<Value>[] {
	// ISO calendar days compare as strings; the latest entry from on or before `on` is in force.
	const current = on === null ? undefined : entries.findLast((entry) => entry.validFrom <= on);
	return entries.map((entry) => ({
		...entry,
		inForce: entry === current && entry.value !== null,
	}));
}

/**
 * Everything the organization keeps as the employee's personal details, for
 * their personal data export. Scoped to the organization and the employee.
 */
export async function readPersonalDetailsForExport(
	database: Reader,
	scope: { organizationId: string; employeeId: string },
	dependencies: { clock?: Clock } = {},
): Promise<PersonalDetailsExport> {
	const clock = dependencies.clock ?? systemClock;
	const timezone = await loadOrganizationTimezone(database, scope.organizationId);
	const on = plainDateAt(clock.nowInstant(), timezone).toString();
	// One after another: `database` may be a transaction, which is one connection.
	const bankAccounts = await loadBankAccountRecords(database, scope);
	const healthInsurance = await loadHealthInsuranceRecords(database, scope);
	const holdsOne = await holdsHealthInsurance(database, scope);
	const requests = await loadEveryEmployeeChangeRequest(database, scope);
	return {
		on,
		bankAccounts: withInForce(bankAccounts, on),
		healthInsurance: withInForce(healthInsurance, holdsOne ? on : null),
		requests,
	};
}
