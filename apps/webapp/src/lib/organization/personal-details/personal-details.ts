import "server-only";

import { randomUUID } from "node:crypto";
import { Temporal } from "temporal-polyfill";
import { db as applicationDatabase } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import { type Clock, type PlainDate, systemClock } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { type PersonalDetailsRight, resolvePersonalDetailsRight } from "./access";
import { loadBankAccountHistory, type StoredBankAccountEntry } from "./bank-account-store";
import {
	type ChangedEmailRetryResult,
	deliverPersonalDetailsChangedEmail,
	type PendingChangedEmail,
	recordPersonalDetailsChangedNotice,
	retryPersonalDetailsChangedEmails as retryChangedEmails,
} from "./changed-notice";
import type { StatutoryInsurerList } from "./health-insurance";
import { holdsChildren, loadChildren } from "./child-store";
import { holdsHealthInsurance, loadHealthInsuranceHistory } from "./health-insurance-store";
import { loadHomeAddressHistory } from "./home-address-store";
import { organizationToday } from "./organization-today";
import {
	changedOutcome,
	entryInForce,
	loadPartHistory,
	type ParsedPartValue,
	parsePartValue,
	refuseUnlessPartHeld,
	removePartEntriesAfter,
	writePartEntry,
} from "./parts";
import {
	type BankAccountView,
	type PersonalDetailsChangeInput,
	type PersonalDetailsEndInput,
	type PersonalDetailsEntry,
	type PersonalDetailsHistory,
	PersonalDetailsRefusal,
	type PersonalDetailsView,
} from "./types";
import { ibanLastFour, parseValidFrom } from "./validation";
import { inPersonalDetailsWriteTransaction } from "./write-transaction";

/**
 * The personal details module (spec #2068): an employee's bank account, health
 * insurance (#2070) and home address (#2108, spec #2107) in one organization,
 * each a date-effective history.
 * An External Contractor has no health insurance: theirs is neither read nor
 * written, but kept for when they are an employee again. Its operations are the
 * only way to read or change them; who may see and change is resolved by
 * `resolvePersonalDetailsRight` alone. The one exception is the personal data
 * export's read (`export-read.ts`), which reads the employee's own data for
 * their export without a viewer.
 *
 * Every applied change records a value-free audit entry, an in-app notice and a
 * pending email in its own transaction (`inPersonalDetailsWriteTransaction`, so a
 * database failure never carries the values into logs or spans), then emails the employee right after
 * commit, retried until sent: the mandatory "personal details changed" notice,
 * which notification preferences cannot switch off.
 */

const logger = createLogger("PersonalDetails");

export type PersonalDetailsDatabase = typeof applicationDatabase;

export type PersonalDetailsDependencies = {
	database?: PersonalDetailsDatabase;
	clock?: Clock;
	/** The statutory insurers a new pick may choose from; the bundled list by default. */
	statutoryInsurers?: StatutoryInsurerList;
};

type Scope = {
	organizationId: string;
	/** The acting user; the module resolves their right itself. */
	actorUserId: string;
	employeeId: string;
};

function bankAccountView(
	entry: StoredBankAccountEntry,
	revealed: boolean,
): PersonalDetailsEntry<BankAccountView> {
	if (!entry.value) return { validFrom: entry.validFrom, value: null };
	return {
		validFrom: entry.validFrom,
		value: {
			accountHolder: entry.value.accountHolder,
			iban: revealed ? entry.value.iban : null,
			ibanLastFour: ibanLastFour(entry.value.iban),
			bic: entry.value.bic,
		},
	};
}

/** The entry in force on `on` of a history ordered latest valid-from first; none once ended. */
function inForce<Value>(
	history: PersonalDetailsEntry<Value>[],
	on: PlainDate,
): PersonalDetailsEntry<Value> | null {
	const entry = entryInForce(history, on);
	return entry?.value ? entry : null;
}

function historyOf<Value>(
	history: PersonalDetailsEntry<Value>[],
	on: PlainDate,
): PersonalDetailsHistory<Value> {
	return { current: inForce(history, on), history };
}

/**
 * The employee's personal details for the acting user: in force on `on` (by
 * default today in the organization's timezone) with their history. Null when the
 * actor has no right to see them, the employee is unknown or another
 * organization's. The employee sees their own IBANs in full; a decider sees only
 * their last four characters unless `reveal` is set.
 */
export async function readPersonalDetails(
	input: Scope & { on?: string; reveal?: boolean },
	dependencies: PersonalDetailsDependencies = {},
): Promise<PersonalDetailsView | null> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const right = await resolvePersonalDetailsRight(database, input);
	if (right.kind === "none") return null;
	const on = await viewDay(database, input, clock);
	const revealed = right.kind === "own" || input.reveal === true;
	const bankAccounts = await loadBankAccountHistory(database, input);
	const healthInsurance = (await holdsHealthInsurance(database, input))
		? historyOf(await loadHealthInsuranceHistory(database, input), on)
		: null;
	const homeAddress = historyOf(await loadHomeAddressHistory(database, input), on);
	const children = (await holdsChildren(database, input))
		? await loadChildren(database, input)
		: null;
	return {
		employeeId: input.employeeId,
		on: on.toString(),
		viewer: { own: right.kind === "own", mayChange: right.kind === "decider", revealed },
		bankAccount: historyOf(
			bankAccounts.map((entry) => bankAccountView(entry, revealed)),
			on,
		),
		healthInsurance,
		homeAddress,
		children,
	};
}

/** The day a view is in force on: the one asked for, or today in the organization's timezone. */
async function viewDay(
	database: PersonalDetailsDatabase,
	input: { organizationId: string; on?: string },
	clock: Clock,
): Promise<PlainDate> {
	if (input.on === undefined) return organizationToday(database, input.organizationId, clock);
	const day = parseValidFrom(input.on);
	if (!day.ok) throw new PersonalDetailsRefusal("invalid_input", "Invalid day");
	return day.value;
}

function refuseUnlessDecider(right: PersonalDetailsRight) {
	if (right.kind === "none") {
		throw new PersonalDetailsRefusal("not_found", "Employee not found");
	}
	if (right.kind === "own") {
		throw new PersonalDetailsRefusal(
			"own_details",
			"Your own personal details are changed by a personal details change request",
		);
	}
	return right;
}

function parseChange(
	input: PersonalDetailsChangeInput,
	statutoryInsurers: StatutoryInsurerList | undefined,
): ParsedPartValue {
	const validFrom = parseValidFrom(input.validFrom);
	const value = parsePartValue(input, statutoryInsurers);
	if (value.ok && validFrom.ok) return value.parsed;
	throw invalidInput({
		...(value.ok ? {} : value.errors),
		...(validFrom.ok ? {} : { validFrom: validFrom.code }),
	});
}

function invalidInput(fields: NonNullable<PersonalDetailsRefusal["details"]>["fields"]) {
	return new PersonalDetailsRefusal("invalid_input", "The personal details are not valid", {
		fields,
	});
}

/**
 * A decider changes a part of the employee's personal details from a valid-from
 * day, past days included. The same valid-from as an existing entry replaces it;
 * a later one adds to the history. The employee is always told.
 */
export async function changePersonalDetails(
	input: Scope & PersonalDetailsChangeInput,
	dependencies: PersonalDetailsDependencies = {},
): Promise<{ replaced: boolean }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const change = parseChange(input, dependencies.statutoryInsurers);
	const day = input.validFrom;
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const { email, replaced } = await inPersonalDetailsWriteTransaction(
		database,
		{ ...scope, part: change.part },
		async (tx, audit) => {
			const right = refuseUnlessDecider(await resolvePersonalDetailsRight(tx, input));
			await refuseUnlessPartHeld(tx, change.part, scope);
			const { replaced } = await writePartEntry(tx, change.part, {
				...scope,
				validFrom: day,
				actorUserId: input.actorUserId,
				value: change.value,
			});
			await audit.record(tx, {
				organizationId: input.organizationId,
				action: AuditAction.PERSONAL_DETAILS_CHANGED,
				actorUserId: input.actorUserId,
				targetType: "employee",
				targetId: input.employeeId,
				employeeId: input.employeeId,
				// Never the values: the audit log must not hold another copy of them.
				metadata: { part: change.part, validFrom: day, correction: replaced },
			});
			const email = await recordPersonalDetailsChangedNotice(
				tx,
				{ ...noticeScope(input, right.employeeUserId, day), ...changedOutcome(change) },
				clock.nowInstant(),
			);
			return { email, replaced };
		},
	);
	await attemptChangedEmail(database, email, clock);
	return { replaced };
}

function noticeScope(scope: Scope, employeeUserId: string, validFrom: string) {
	return {
		organizationId: scope.organizationId,
		employeeId: scope.employeeId,
		employeeUserId,
		validFrom,
		changeId: randomUUID(),
	};
}

/**
 * A decider ends a part of the employee's personal details from a day, past days
 * included, for example after entering it on the wrong employee: no value is in
 * force from that day. Earlier history is kept; the same day as an existing
 * entry replaces it, and later entries are removed so none comes into force
 * after it (the audit counts them as `superseded`). The employee is always told.
 */
export async function endPersonalDetails(
	input: Scope & PersonalDetailsEndInput,
	dependencies: PersonalDetailsDependencies = {},
): Promise<{ replaced: boolean }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const validFrom = parseValidFrom(input.validFrom);
	if (!validFrom.ok) {
		throw new PersonalDetailsRefusal("invalid_input", "The end day is not valid", {
			fields: { validFrom: validFrom.code },
		});
	}
	const day = validFrom.value.toString();
	const endDay = validFrom.value;
	const part = input.part;
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const { email, replaced } = await inPersonalDetailsWriteTransaction(
		database,
		{ ...scope, part },
		async (tx, audit) => {
			const right = refuseUnlessDecider(await resolvePersonalDetailsRight(tx, input));
			await refuseUnlessPartHeld(tx, part, scope);
			if (!endsAValue(await loadPartHistory(tx, part, scope), endDay)) {
				throw new PersonalDetailsRefusal("nothing_to_end", "Nothing is in force to end");
			}
			const superseded = await removePartEntriesAfter(tx, part, { ...scope, after: day });
			const { replaced } = await writePartEntry(tx, part, {
				...scope,
				validFrom: day,
				value: null,
				actorUserId: input.actorUserId,
			});
			await audit.record(tx, {
				organizationId: input.organizationId,
				action: AuditAction.PERSONAL_DETAILS_ENDED,
				actorUserId: input.actorUserId,
				targetType: "employee",
				targetId: input.employeeId,
				employeeId: input.employeeId,
				metadata: { part, validFrom: day, correction: replaced, superseded },
			});
			const email = await recordPersonalDetailsChangedNotice(
				tx,
				{ ...noticeScope(input, right.employeeUserId, day), part, outcome: { kind: "ended" } },
				clock.nowInstant(),
			);
			return { email, replaced };
		},
	);
	await attemptChangedEmail(database, email, clock);
	return { replaced };
}

/** Whether a value is in force on `day` or comes into force after it. */
function endsAValue(history: PersonalDetailsEntry<unknown>[], day: PlainDate): boolean {
	return (
		inForce(history, day) !== null ||
		history.some(
			(entry) =>
				entry.value !== null &&
				Temporal.PlainDate.compare(Temporal.PlainDate.from(entry.validFrom), day) > 0,
		)
	);
}

/** Emails the notice of a committed change; one that fails now is retried by the sweep. */
async function attemptChangedEmail(
	database: PersonalDetailsDatabase,
	email: PendingChangedEmail,
	clock: Clock,
) {
	// The change stands either way.
	try {
		await deliverPersonalDetailsChangedEmail(database, email, clock);
	} catch (error) {
		logger.error(
			{ error, organizationId: email.organizationId, deliveryId: email.id },
			"Failed to attempt the personal details changed email",
		);
	}
}

export {
	type PersonalDetailsExport,
	type PersonalDetailsExportChild,
	type PersonalDetailsExportEntry,
	type PersonalDetailsExportRequest,
	readPersonalDetailsForExport,
} from "./export-read";

export { type ChildRequestInput, requestChildChange } from "./child-requests";
export { listPersonalDetailsOwnRequests } from "./own-request-source";
export { addChild, correctChild, removeChild } from "./children";

export {
	decidePersonalDetailsRequest,
	listOwnPersonalDetailsRequests,
	loadPersonalDetailsRequestCards,
	requestPersonalDetailsChange,
	withdrawPersonalDetailsRequest,
} from "./change-requests";

/**
 * Retries every "personal details changed" email that is due: failed ones after
 * their backoff, and ones whose attempt never finished (a crash after commit).
 * Run by the `cron:personal-details-changed-emails` sweep.
 */
export async function retryPersonalDetailsChangedEmails(
	dependencies: PersonalDetailsDependencies = {},
): Promise<ChangedEmailRetryResult> {
	return retryChangedEmails(
		dependencies.database ?? applicationDatabase,
		dependencies.clock ?? systemClock,
	);
}
