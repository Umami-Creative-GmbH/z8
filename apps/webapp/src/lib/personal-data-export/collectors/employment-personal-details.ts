/**
 * Personal details in the Employment category (#2074, spec #2068): the
 * employee's bank accounts and health insurance with their full history (ended
 * and future values included), and their personal details change requests with
 * the value in force when asked, the requested value, their note and the
 * decision. In full in both export kinds: not withheld data, the employee sees
 * their own in full in the app. Read through the personal details module's
 * export read, never its tables. Health insurance an External Contractor keeps
 * hidden is still exported: the organization keeps it about them.
 */

import {
	type PersonalDetailsExport,
	type PersonalDetailsExportEntry,
	type PersonalDetailsExportRequest,
	readPersonalDetailsForExport,
} from "@/lib/organization/personal-details/personal-details";
import type {
	PersonalDataExportDatabase,
	PersonalDataExportScope,
	PersonalDataRow,
	PersonalDataTablePart,
} from "../collector";
import { tablePart } from "../collector";
import { instantText, type NameLookup } from "../values";

export function loadPersonalDetails(
	database: PersonalDataExportDatabase,
	scope: PersonalDataExportScope,
): Promise<PersonalDetailsExport> {
	return readPersonalDetailsForExport(database, scope);
}

/** Every user named on the personal details, for the name lookup. */
export function personalDetailsUserIds(details: PersonalDetailsExport): (string | null)[] {
	return [
		...[...details.bankAccounts, ...details.healthInsurance].flatMap((entry) => [
			entry.createdBy,
			entry.updatedBy,
		]),
		...details.requests.map((request) => request.decidedBy),
	];
}

const ENTRY_RECORD_COLUMNS = ["created_at", "created_by", "updated_at", "updated_by"] as const;

function entryRecord(
	entry: Omit<PersonalDetailsExportEntry<unknown>, "value">,
	byUser: NameLookup,
): PersonalDataRow {
	return {
		created_at: instantText(entry.createdAt),
		created_by: byUser(entry.createdBy),
		updated_at: instantText(entry.updatedAt),
		updated_by: byUser(entry.updatedBy),
	};
}

const REQUEST_COLUMNS_BEFORE_VALUES = ["id", "status", "valid_from"] as const;
const REQUEST_COLUMNS_AFTER_VALUES = [
	"reason",
	"created_at",
	"decided_at",
	"decided_by",
	"decision_reason",
	"self_approved",
	"approval_workflow_id",
] as const;

type Request = PersonalDetailsExportRequest;

function requestRow(
	request: Request,
	values: PersonalDataRow,
	byUser: NameLookup,
): PersonalDataRow {
	return {
		id: request.id,
		status: request.status,
		valid_from: request.validFrom,
		...values,
		reason: request.reason,
		created_at: instantText(request.createdAt),
		decided_at: instantText(request.decidedAt),
		decided_by: byUser(request.decidedBy),
		decision_reason: request.decisionReason,
		self_approved: request.selfApproved,
		approval_workflow_id: request.approvalWorkflowId,
	};
}

function bankAccountRequestRows(requests: Request[], byUser: NameLookup): PersonalDataRow[] {
	return requests.flatMap((request) =>
		request.part === "bank_account"
			? [
					requestRow(
						request,
						{
							original_account_holder: request.original?.accountHolder ?? null,
							original_iban: request.original?.iban ?? null,
							original_bic: request.original?.bic ?? null,
							requested_account_holder: request.proposed.accountHolder,
							requested_iban: request.proposed.iban,
							requested_bic: request.proposed.bic,
						},
						byUser,
					),
				]
			: [],
	);
}

function healthInsuranceRequestRows(requests: Request[], byUser: NameLookup): PersonalDataRow[] {
	return requests.flatMap((request) =>
		request.part === "health_insurance"
			? [
					requestRow(
						request,
						{
							original_kind: request.original?.kind ?? null,
							original_insurer_name: request.original?.insurerName ?? null,
							original_betriebsnummer: request.original?.betriebsnummer ?? null,
							requested_kind: request.proposed.kind,
							requested_insurer_name: request.proposed.insurerName,
							requested_betriebsnummer: request.proposed.betriebsnummer,
						},
						byUser,
					),
				]
			: [],
	);
}

export function personalDetailsParts(
	details: PersonalDetailsExport,
	byUser: NameLookup,
): PersonalDataTablePart[] {
	return [
		tablePart(
			"bank_accounts",
			["valid_from", "in_force", "ended", "account_holder", "iban", "bic", ...ENTRY_RECORD_COLUMNS],
			details.bankAccounts.map((entry) => ({
				valid_from: entry.validFrom,
				in_force: entry.inForce,
				ended: entry.value === null,
				account_holder: entry.value?.accountHolder ?? null,
				iban: entry.value?.iban ?? null,
				bic: entry.value?.bic ?? null,
				...entryRecord(entry, byUser),
			})),
		),
		tablePart(
			"health_insurances",
			[
				"valid_from",
				"in_force",
				"ended",
				"kind",
				"insurer_name",
				"betriebsnummer",
				...ENTRY_RECORD_COLUMNS,
			],
			details.healthInsurance.map((entry) => ({
				valid_from: entry.validFrom,
				in_force: entry.inForce,
				ended: entry.value === null,
				kind: entry.value?.kind ?? null,
				insurer_name: entry.value?.insurerName ?? null,
				betriebsnummer: entry.value?.betriebsnummer ?? null,
				...entryRecord(entry, byUser),
			})),
		),
		tablePart(
			"bank_account_change_requests",
			[
				...REQUEST_COLUMNS_BEFORE_VALUES,
				"original_account_holder",
				"original_iban",
				"original_bic",
				"requested_account_holder",
				"requested_iban",
				"requested_bic",
				...REQUEST_COLUMNS_AFTER_VALUES,
			],
			bankAccountRequestRows(details.requests, byUser),
		),
		tablePart(
			"health_insurance_change_requests",
			[
				...REQUEST_COLUMNS_BEFORE_VALUES,
				"original_kind",
				"original_insurer_name",
				"original_betriebsnummer",
				"requested_kind",
				"requested_insurer_name",
				"requested_betriebsnummer",
				...REQUEST_COLUMNS_AFTER_VALUES,
			],
			healthInsuranceRequestRows(details.requests, byUser),
		),
	];
}
