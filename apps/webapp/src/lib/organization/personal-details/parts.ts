import "server-only";

import { Temporal } from "temporal-polyfill";
import type { PlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	loadBankAccountHistory,
	removeBankAccountEntriesAfter,
	writeBankAccountEntry,
} from "./bank-account-store";
import type { PersonalDetailsChange } from "./changed-notice";
import type { DatedChangeRequestValues } from "./change-request-store";
import {
	type HealthInsuranceInput,
	type HealthInsuranceValue,
	parseHealthInsurance,
	type StatutoryInsurerList,
} from "./health-insurance";
import {
	loadHealthInsuranceHistory,
	refuseUnlessHoldsHealthInsurance,
	removeHealthInsuranceEntriesAfter,
	writeHealthInsuranceEntry,
} from "./health-insurance-store";
import { type HomeAddressInput, type HomeAddressValue, parseHomeAddress } from "./home-address";
import {
	loadHomeAddressHistory,
	removeHomeAddressEntriesAfter,
	writeHomeAddressEntry,
} from "./home-address-store";
import type { PersonalDetailsPart, PersonalDetailsRefusalDetails } from "./types";
import {
	type BankAccountInput,
	type BankAccountValue,
	ibanLastFour,
	parseBankAccount,
} from "./validation";

/*
 * What differs between the parts of an employee's personal details (spec
 * #2068): how a new value is checked, where the part's history is kept, who may
 * hold it, and what the employee is told when a value applies. A direct change,
 * an end and an approved request reach each part through these alike.
 */

type Scope = { organizationId: string; employeeId: string };

/** A part's value, by part. */
export type PartValues = {
	bank_account: BankAccountValue;
	health_insurance: HealthInsuranceValue;
	home_address: HomeAddressValue;
};

/** A new value for a part, as entered. */
export type PartValueInput =
	| { part: "bank_account"; value: BankAccountInput }
	| { part: "health_insurance"; value: HealthInsuranceInput }
	| { part: "home_address"; value: HomeAddressInput };

/** A part's new value, checked and ready to store and apply as it is. */
export type ParsedPartValue = {
	[Part in PersonalDetailsPart]: { part: Part; value: PartValues[Part] };
}[PersonalDetailsPart];

type FieldErrors = NonNullable<PersonalDetailsRefusalDetails["fields"]>;

/**
 * Checks a new value as its part requires: a health insurance pick only of an
 * insurer still on the list, kept with the name and Betriebsnummer it had when
 * picked.
 */
export function parsePartValue(
	input: PartValueInput,
	statutoryInsurers: StatutoryInsurerList | undefined,
): { ok: true; parsed: ParsedPartValue } | { ok: false; errors: FieldErrors } {
	if (input.part === "bank_account") {
		const value = parseBankAccount(input.value);
		return value.ok
			? { ok: true, parsed: { part: input.part, value: value.value } }
			: { ok: false, errors: value.errors };
	}
	if (input.part === "home_address") {
		const value = parseHomeAddress(input.value);
		return value.ok
			? { ok: true, parsed: { part: input.part, value: value.value } }
			: { ok: false, errors: value.errors };
	}
	const value = parseHealthInsurance(input.value, statutoryInsurers);
	return value.ok
		? { ok: true, parsed: { part: input.part, value: value.value } }
		: { ok: false, errors: value.errors };
}

/** The value a change request asks for, as a part's checked value. */
export function askedValue(request: DatedChangeRequestValues): ParsedPartValue {
	// One arm per part: only a narrowed request pairs its part with its value.
	switch (request.part) {
		case "bank_account":
			return { part: request.part, value: request.proposed };
		case "health_insurance":
			return { part: request.part, value: request.proposed };
		case "home_address":
			return { part: request.part, value: request.proposed };
	}
}

type PartStore<Value> = {
	loadHistory(
		reader: Pick<DatabaseClient, "select">,
		scope: Scope,
	): Promise<{ validFrom: string; value: Value | null }[]>;
	write(
		writer: Pick<DatabaseClient, "insert">,
		entry: Scope & { validFrom: string; actorUserId: string; value: Value | null },
	): Promise<{ replaced: boolean }>;
	removeAfter(
		deleter: Pick<DatabaseClient, "delete">,
		scope: Scope & { after: string },
	): Promise<number>;
	refuseUnlessHeld(reader: Pick<DatabaseClient, "select">, scope: Scope): Promise<void>;
};

const PART_STORES: { [Part in PersonalDetailsPart]: PartStore<PartValues[Part]> } = {
	bank_account: {
		loadHistory: loadBankAccountHistory,
		write: writeBankAccountEntry,
		removeAfter: removeBankAccountEntriesAfter,
		// Everyone the module serves may hold a bank account.
		refuseUnlessHeld: async () => {},
	},
	health_insurance: {
		loadHistory: loadHealthInsuranceHistory,
		write: writeHealthInsuranceEntry,
		removeAfter: removeHealthInsuranceEntriesAfter,
		// An External Contractor holds none. Holds the employee row until the write
		// commits, so no conversion slips in between.
		refuseUnlessHeld: refuseUnlessHoldsHealthInsurance,
	},
	home_address: {
		loadHistory: loadHomeAddressHistory,
		write: writeHomeAddressEntry,
		removeAfter: removeHomeAddressEntriesAfter,
		// External Contractors hold a home address too: the organization still writes to them.
		refuseUnlessHeld: async () => {},
	},
};

/** The part's history, latest valid-from first; a null value ended the part. */
export function loadPartHistory<Part extends PersonalDetailsPart>(
	reader: Pick<DatabaseClient, "select">,
	part: Part,
	scope: Scope,
): Promise<{ validFrom: string; value: PartValues[Part] | null }[]> {
	return PART_STORES[part].loadHistory(reader, scope);
}

/**
 * Records `value` (null ends the part) from `validFrom`; the same valid-from
 * replaces its entry, which `replaced` reports as a correction.
 */
export function writePartEntry<Part extends PersonalDetailsPart>(
	writer: Pick<DatabaseClient, "insert">,
	part: Part,
	entry: Scope & { validFrom: string; actorUserId: string; value: PartValues[Part] | null },
): Promise<{ replaced: boolean }> {
	return PART_STORES[part].write(writer, entry);
}

/** Removes the part's entries with a valid-from after `after`; returns how many. */
export function removePartEntriesAfter(
	deleter: Pick<DatabaseClient, "delete">,
	part: PersonalDetailsPart,
	scope: Scope & { after: string },
): Promise<number> {
	return PART_STORES[part].removeAfter(deleter, scope);
}

/** Refuses a write of a part the employee does not hold (`external_contractor`). */
export function refuseUnlessPartHeld(
	reader: Pick<DatabaseClient, "select">,
	part: PersonalDetailsPart,
	scope: Scope,
): Promise<void> {
	return PART_STORES[part].refuseUnlessHeld(reader, scope);
}

/**
 * The entry in force on `day` of a history ordered latest valid-from first,
 * an end included; none before the first entry.
 */
export function entryInForce<Entry extends { validFrom: string }>(
	history: readonly Entry[],
	day: PlainDate,
): Entry | undefined {
	return history.find(
		(entry) => Temporal.PlainDate.compare(Temporal.PlainDate.from(entry.validFrom), day) <= 0,
	);
}

/** The part and outcome of each kind of notice, still paired. */
type PartNoticeOf<Change> = Change extends { part: unknown; outcome: unknown }
	? Pick<Change, "part" | "outcome">
	: never;

/**
 * What the mandatory notice says of an applied value: never more of an IBAN
 * than its last four characters, nothing of the insurer or the address.
 */
export function changedOutcome(
	change: ParsedPartValue,
): PartNoticeOf<Exclude<PersonalDetailsChange, { part: "child" }>> {
	return change.part === "bank_account"
		? {
				part: change.part,
				outcome: { kind: "changed", ibanLastFour: ibanLastFour(change.value.iban) },
			}
		: { part: change.part, outcome: { kind: "changed" } };
}
