/**
 * Personal details in the Employment category (#2074, spec #2068; #2111, spec
 * #2107): the employee's bank accounts, health insurance and home addresses
 * with their full history (ended and future values included), their current
 * children, and their personal details change requests of every part with the
 * value in force (or the child as recorded) when asked, the requested value,
 * their note and the decision. In full in both export kinds: not withheld data,
 * the employee sees their own in full in the app. Read through the personal
 * details module's export read, never its tables. Health insurance and children
 * an External Contractor keeps hidden are still exported: the organization
 * keeps them about them.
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
		...[
			...details.bankAccounts,
			...details.healthInsurance,
			...details.homeAddresses,
			...details.children,
		].flatMap((entry) => [entry.createdBy, entry.updatedBy]),
		...details.requests.map((request) => request.decidedBy),
	];
}

const ENTRY_RECORD_COLUMNS = ["created_at", "created_by", "updated_at", "updated_by"] as const;

function entryRecord(
	entry: Pick<
		PersonalDetailsExportEntry<unknown>,
		"createdAt" | "createdBy" | "updatedAt" | "updatedBy"
	>,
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
		valid_from: request.validFrom,
		...undatedRequestRow(request, values, byUser),
	};
}

/** A child request's row (#2111): it has no valid-from. */
function undatedRequestRow(
	request: Request,
	values: PersonalDataRow,
	byUser: NameLookup,
): PersonalDataRow {
	return {
		id: request.id,
		status: request.status,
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

function homeAddressRequestRows(requests: Request[], byUser: NameLookup): PersonalDataRow[] {
	return requests.flatMap((request) =>
		request.part === "home_address"
			? [
					requestRow(
						request,
						{
							original_street: request.original?.street ?? null,
							original_additional_line: request.original?.additionalLine ?? null,
							original_postal_code: request.original?.postalCode ?? null,
							original_city: request.original?.city ?? null,
							original_country: request.original?.country ?? null,
							requested_street: request.proposed.street,
							requested_additional_line: request.proposed.additionalLine,
							requested_postal_code: request.proposed.postalCode,
							requested_city: request.proposed.city,
							requested_country: request.proposed.country,
						},
						byUser,
					),
				]
			: [],
	);
}

/** A child request has no valid-from: one action on one child. */
function childRequestRows(requests: Request[], byUser: NameLookup): PersonalDataRow[] {
	return requests.flatMap((request) => {
		if (request.part !== "child") return [];
		const row = undatedRequestRow(
			request,
			{
				action: request.childAction,
				child_id: request.childId,
				original_first_name: request.original?.firstName ?? null,
				original_last_name: request.original?.lastName ?? null,
				original_date_of_birth: request.original?.dateOfBirth ?? null,
				original_gender: request.original?.gender ?? null,
				requested_first_name: request.proposed?.firstName ?? null,
				requested_last_name: request.proposed?.lastName ?? null,
				requested_date_of_birth: request.proposed?.dateOfBirth ?? null,
				requested_gender: request.proposed?.gender ?? null,
			},
			byUser,
		);
		return [row];
	});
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
		tablePart(
			"home_addresses",
			[
				"valid_from",
				"in_force",
				"ended",
				"street",
				"additional_line",
				"postal_code",
				"city",
				"country",
				...ENTRY_RECORD_COLUMNS,
			],
			details.homeAddresses.map((entry) => ({
				valid_from: entry.validFrom,
				in_force: entry.inForce,
				ended: entry.value === null,
				street: entry.value?.street ?? null,
				additional_line: entry.value?.additionalLine ?? null,
				postal_code: entry.value?.postalCode ?? null,
				city: entry.value?.city ?? null,
				country: entry.value?.country ?? null,
				...entryRecord(entry, byUser),
			})),
		),
		tablePart(
			"home_address_change_requests",
			[
				...REQUEST_COLUMNS_BEFORE_VALUES,
				"original_street",
				"original_additional_line",
				"original_postal_code",
				"original_city",
				"original_country",
				"requested_street",
				"requested_additional_line",
				"requested_postal_code",
				"requested_city",
				"requested_country",
				...REQUEST_COLUMNS_AFTER_VALUES,
			],
			homeAddressRequestRows(details.requests, byUser),
		),
		tablePart(
			"children",
			["id", "first_name", "last_name", "date_of_birth", "gender", ...ENTRY_RECORD_COLUMNS],
			details.children.map((child) => ({
				id: child.id,
				first_name: child.firstName,
				last_name: child.lastName,
				date_of_birth: child.dateOfBirth,
				gender: child.gender,
				...entryRecord(child, byUser),
			})),
		),
		tablePart(
			"child_change_requests",
			[
				"id",
				"status",
				"action",
				"child_id",
				"original_first_name",
				"original_last_name",
				"original_date_of_birth",
				"original_gender",
				"requested_first_name",
				"requested_last_name",
				"requested_date_of_birth",
				"requested_gender",
				...REQUEST_COLUMNS_AFTER_VALUES,
			],
			childRequestRows(details.requests, byUser),
		),
	];
}
