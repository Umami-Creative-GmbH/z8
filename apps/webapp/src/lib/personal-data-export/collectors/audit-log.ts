/**
 * Audit log category of a personal data export (#811, #1171): the audit
 * entries of this organization about the employee, and what the employee did.
 *
 * - **`entries`**: rows about the employee (`employee_id` is them, the
 *   audited entity is their employee record, or it is one of their own
 *   records: time entries, work periods, absences, requests, period
 *   submissions, expense reports and claims, maternity protection records and
 *   willingness events, exceptions and what ends them), with who acted, the change and
 *   its context. Another actor's IP address, user agent and email never go in;
 *   stored-object references inside the JSON are removed.
 * - **`actions_on_others`**: everything the employee did that is not about
 *   their own records (audit rows on colleagues' records or on the
 *   organization, plus actions on colleagues the audit log does not record:
 *   time entries created for them, work-policy violations acknowledged,
 *   vacation adjustments made). Like approval decisions on others
 *   (`redaction.ts`): kind, action, time and an opaque id for the colleague,
 *   never their name, record ids, reasons or the change itself. Audit rows on
 *   maternity protection name no employee, so once the records are erased
 *   (#2122) nothing says whose they were: what the employee did, on her own
 *   records too, is an action here with no person, and what others did about
 *   her is in no export of hers.
 *
 * The employee export holds an entry only when its action is declared as shown
 * (`lib/audit/rules`) and passes its declared check, so audit rows never leak withheld
 * data (HR-only documents, billable and cost rates, custom fields above
 * employee visibility, departure tasks and reviews, travel-expense project
 * exception reasons). The admin export holds every entry about the employee.
 *
 * `employee_id` is not always the subject: approval chain events, escalation
 * transfers, expense report returns and reopens, and organization settings
 * store the actor's employee id there (`employeeIdIsActor`). A row the
 * employee performed is therefore attributed to the owner of the audited
 * record (where it has one) before it counts as being about them.
 */

import { and, asc, eq, inArray, isNotNull, ne, or, sql, type SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import {
	absenceEntry,
	approvalRequest,
	auditLog,
	customFieldDefinition,
	employee,
	employeeDocument,
	contractReviewAcknowledgement,
	employeeMaternityAuthorization,
	employeeMaternityEveningEnding,
	employeeMaternityProtection,
	employeeMaternityWillingnessEvent,
	periodSubmission,
	timeEntry,
	travelExpenseClaim,
	travelExpenseReport,
	vacationAdjustment,
	workPeriod,
	workPolicyViolation,
} from "@/db/schema";
import {
	auditEntityRuleOf,
	auditRuleOf,
	entityIdNames,
	personEntityTypes,
} from "@/lib/audit/rules";
import type { EntriesCheck } from "@/lib/audit/rules/types";
import { PERSONNEL_FILE_AUDIT_ENTITY_TYPE } from "@/lib/personnel-file/audit";
import { withoutBoundValues } from "@/lib/statutory/maternity/value-free-failure";
import { isUuid } from "@/lib/validations/uuid";
import {
	type CollectedCategory,
	type PersonalDataCollector,
	type PersonalDataExportDatabase,
	type PersonalDataExportScope,
	type PersonalDataRow,
	tablePart,
} from "../collector";
import {
	ACTION_ON_OTHERS_COLUMNS,
	type ActionOnOther,
	actionOnOtherRows,
	otherPeopleOf,
} from "../redaction";
import { withoutStorageReferences } from "../storage-references";
import {
	actorNameLookup,
	instantText,
	jsonObject,
	loadSubjectEmployee,
	type NameLookup,
} from "../values";
import { auditLogFieldGuide } from "./audit-log-fields";

const ENTRY_COLUMNS = [
	"timestamp",
	"action",
	"entity_type",
	"entity_id",
	"performed_by",
	"performed_by_you",
	"ip_address",
	"user_agent",
	"changes",
	"metadata",
] as const;

type AuditRow = typeof auditLog.$inferSelect;

/** What the employee export needs to know beyond the row itself. */
interface EmployeeVisibility {
	/** Custom field definitions of the organization the employee sees. */
	visibleFieldIds: ReadonlySet<string>;
	/** Personnel file documents the employee sees (current or, once gone, last known). */
	sharedDocumentIds: ReadonlySet<string>;
}

/**
 * Whether an entry about the employee may go into the employee export. An
 * undeclared action may not; the entity type's check comes before the action's.
 */
function isEmployeeVisible(row: AuditRow, visibility: EmployeeVisibility): boolean {
	const entries = auditRuleOf(row)?.entries ?? "withheld";
	if (entries === "withheld") return false;
	const declared = auditEntityRuleOf(row.entityType)?.entries ?? entries;
	return declared === "shown" || passesCheck(declared.check, row, visibility);
}

function passesCheck(check: EntriesCheck, row: AuditRow, visibility: EmployeeVisibility): boolean {
	switch (check) {
		case "personnel-file-document":
			// Only such a row's entity id names a document.
			return (
				row.entityType !== PERSONNEL_FILE_AUDIT_ENTITY_TYPE ||
				visibility.sharedDocumentIds.has(row.entityId)
			);
		case "custom-field": {
			const fieldId = jsonObject(row.metadata)?.fieldId;
			return typeof fieldId === "string" && visibility.visibleFieldIds.has(fieldId);
		}
		case "kiosk-fob-end":
			// The colleague who registered the card is never named to its former holder.
			return !endedAtColleaguesRegistration(row);
	}
}

/**
 * A former employee's fob ended because a colleague registered that card
 * (decision O7). Its actor is the colleague and its subject the former holder:
 * the employee export of either one never shows it, only the admin export.
 */
function endedAtColleaguesRegistration(row: AuditRow): boolean {
	return jsonObject(row.metadata)?.endedAtRegistrationOnKioskId !== undefined;
}

/** Whether an action the employee took on someone else is listed in this export. */
function isListedActionOnOthers(row: AuditRow, kind: PersonalDataExportScope["kind"]): boolean {
	const listed = auditRuleOf(row)?.actionsOnOthers ?? "include";
	// Not even that the card they registered had another holder.
	return listed === "include" || listed.exports !== kind || !endedAtColleaguesRegistration(row);
}

export const auditLogCollector: PersonalDataCollector = {
	category: "audit_log",
	collect: collectAuditLog,
	fields: auditLogFieldGuide,
};

async function collectAuditLog(
	database: PersonalDataExportDatabase,
	scope: PersonalDataExportScope,
): Promise<CollectedCategory> {
	const { organizationId, employeeId, userId } = scope;
	await loadSubjectEmployee(database, scope);
	const rows = await database
		.select()
		.from(auditLog)
		.where(
			and(
				eq(auditLog.organizationId, organizationId),
				or(
					eq(auditLog.performedBy, userId),
					eq(auditLog.employeeId, employeeId),
					and(inArray(auditLog.entityType, personEntityTypes()), eq(auditLog.entityId, employeeId)),
					// Rows on the employee's own records that do not name them in employee_id.
					...ownedRecordSources(database, organizationId).map(({ types, ownedBy }) =>
						and(
							inArray(auditLog.entityType, types),
							inArray(auditLog.entityId, ownedBy(employeeId)),
						),
					),
				),
			),
		)
		.orderBy(asc(auditLog.timestamp), asc(auditLog.id));

	const byEmployee = rows.filter((row) => row.performedBy === userId);
	const owners = await loadRecordOwners(database, organizationId, byEmployee);

	const about: AuditRow[] = [];
	const actions: ActionOnOther[] = [];
	for (const row of rows) {
		if (row.performedBy !== userId) {
			// Someone else's action: it matched by being about the employee.
			about.push(row);
			continue;
		}
		// A colleague's severe disability record stays out, even as an opaque action (#2138).
		const omitted = auditEntityRuleOf(row.entityType)?.actionsOnOthers === "omit-when-not-subject";
		if (omitted && row.employeeId !== employeeId) continue;
		const subject = subjectOf(row, employeeId, owners);
		if (subject.kind === "employee") {
			about.push(row);
			continue;
		}
		if (!isListedActionOnOthers(row, scope.kind)) continue;
		actions.push({
			recordKind: row.entityType,
			authority: "audit_log",
			action: row.action,
			actedAt: row.timestamp,
			asDeputy: false,
			otherEmployeeId: subject.kind === "other" ? subject.employeeId : null,
		});
	}
	actions.push(...(await recordActionsOnOthers(database, scope)));

	const visibility =
		scope.kind === "admin" ? null : await loadEmployeeVisibility(database, scope, about);
	const visibleAbout = visibility
		? about.filter((row) => isEmployeeVisible(row, visibility))
		: about;
	// The employee export never shows that a document they cannot see exists.
	const withheldDocument = (documentId: string) =>
		visibility !== null && !visibility.sharedDocumentIds.has(documentId);

	const byUser = await actorNameLookup(
		database,
		organizationId,
		visibleAbout.map((row) => row.performedBy),
	);
	return {
		category: "audit_log",
		parts: [
			tablePart(
				"entries",
				ENTRY_COLUMNS,
				visibleAbout.map((row) => entryRow(row, userId, byUser, withheldDocument)),
			),
			tablePart(
				"actions_on_others",
				ACTION_ON_OTHERS_COLUMNS,
				actionOnOtherRows(otherPeopleOf(scope), actions),
			),
		],
	};
}

function entryRow(
	row: AuditRow,
	userId: string,
	byUser: NameLookup,
	withheldDocument: (documentId: string) => boolean,
): PersonalDataRow {
	const own = row.performedBy === userId;
	return {
		timestamp: instantText(row.timestamp),
		action: row.action,
		entity_type: row.entityType,
		entity_id: row.entityId,
		performed_by: byUser(row.performedBy),
		performed_by_you: own,
		ip_address: own ? row.ipAddress : null,
		user_agent: own ? row.userAgent : null,
		changes: exportedJson(row.changes, own, withheldDocument),
		metadata: exportedJson(row.metadata, own, withheldDocument),
	};
}

/**
 * A JSON text column as exported: stored-object references removed; on
 * another actor's row, their email (`actorEmail`, written by `logAudit`); and
 * a `documentId` naming a document the export withholds (an HR-only sick note).
 */
function exportedJson(
	text: string | null,
	own: boolean,
	withheldDocument: (documentId: string) => boolean,
): string | null {
	if (text === null) return null;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return text;
	}
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		value = Object.fromEntries(
			Object.entries(value).filter(
				([key, field]) =>
					!(key === "actorEmail" && !own) &&
					!(key === "documentId" && typeof field === "string" && withheldDocument(field)),
			),
		);
	}
	return JSON.stringify(withoutStorageReferences(value));
}

type RowSubject =
	| { kind: "employee" }
	| { kind: "other"; employeeId: string }
	/** Not about a person, e.g. an organization setting or a project. */
	| { kind: "none" };

/** Whom a row the employee performed is about. */
function subjectOf(
	row: AuditRow,
	employeeId: string,
	owners: ReadonlyMap<string, string>,
): RowSubject {
	const person = (id: string): RowSubject =>
		id === employeeId ? { kind: "employee" } : { kind: "other", employeeId: id };
	// The audited record's owner decides first.
	const owner = owners.get(recordKey(row.entityType, row.entityId));
	if (owner !== undefined) return person(owner);
	if (entityIdNames(row.entityType) === "employee") return person(row.entityId);
	if (row.employeeId && !auditRuleOf(row)?.employeeIdIsActor) return person(row.employeeId);
	const named = jsonObject(row.metadata)?.employeeId;
	if (typeof named === "string" && named !== employeeId) return person(named);
	return { kind: "none" };
}

function recordKey(entityType: string, entityId: string): string {
	return `${entityType}:${entityId}`;
}

interface OwnedRecordSource {
	/** Audit entity types whose `entity_id` is a record of this table. */
	types: readonly string[];
	/** The ids of the employee's own records, as a subquery. */
	ownedBy(employeeId: string): SQLWrapper;
	/** The owner employee of each of the given records. */
	owners(ids: string[]): Promise<Array<{ id: string; owner: string | null }>>;
}

/**
 * The records an audit row can name, with their owner employee. Every table
 * is read within the organization; `absence_entry.organization_id` is
 * nullable, so absences are scoped through their employee.
 */
export function ownedRecordSources(
	database: PersonalDataExportDatabase,
	organizationId: string,
): OwnedRecordSource[] {
	const inOrganization = (
		types: readonly string[],
		table: PgTable,
		columns: { id: AnyPgColumn; owner: AnyPgColumn; organizationId: AnyPgColumn },
	): OwnedRecordSource => ({
		types,
		ownedBy: (employeeId) =>
			database
				.select({ id: sql<string>`${columns.id}::text` })
				.from(table)
				.where(and(eq(columns.organizationId, organizationId), eq(columns.owner, employeeId))),
		owners: async (ids) =>
			(await database
				.select({ id: columns.id, owner: columns.owner })
				.from(table)
				.where(
					and(eq(columns.organizationId, organizationId), inArray(columns.id, ids)),
				)) as Array<{
				id: string;
				owner: string | null;
			}>,
	});
	// Read only for rows on protected employees, so a failure must not repeat the ids (#2115). `ownedBy`
	// binds the exported employee alone, in every export.
	const maternityProtection = (...source: Parameters<typeof inOrganization>): OwnedRecordSource => {
		const records = inOrganization(...source);
		return {
			...records,
			owners: (ids) => withoutBoundValues("auditedRecordOwners", () => records.owners(ids)),
		};
	};
	const absenceInOrganization = and(
		eq(employee.id, absenceEntry.employeeId),
		eq(employee.organizationId, organizationId),
	);
	return [
		{
			types: ["absence_entry", "absence"],
			ownedBy: (employeeId) =>
				database
					.select({ id: sql<string>`${absenceEntry.id}::text` })
					.from(absenceEntry)
					.innerJoin(employee, absenceInOrganization)
					.where(eq(absenceEntry.employeeId, employeeId)),
			owners: (ids) =>
				database
					.select({ id: absenceEntry.id, owner: absenceEntry.employeeId })
					.from(absenceEntry)
					.innerJoin(employee, absenceInOrganization)
					.where(inArray(absenceEntry.id, ids)),
		},
		inOrganization(["time_entry"], timeEntry, {
			id: timeEntry.id,
			owner: timeEntry.employeeId,
			organizationId: timeEntry.organizationId,
		}),
		inOrganization(["work_period"], workPeriod, {
			id: workPeriod.id,
			owner: workPeriod.employeeId,
			organizationId: workPeriod.organizationId,
		}),
		inOrganization(["approval_request"], approvalRequest, {
			id: approvalRequest.id,
			owner: approvalRequest.requestedBy,
			organizationId: approvalRequest.organizationId,
		}),
		inOrganization(["period_submission"], periodSubmission, {
			id: periodSubmission.id,
			owner: periodSubmission.employeeId,
			organizationId: periodSubmission.organizationId,
		}),
		// Expense writers audit reports and claims as entity type "approval".
		inOrganization(["travel_expense_report", "approval"], travelExpenseReport, {
			id: travelExpenseReport.id,
			owner: travelExpenseReport.employeeId,
			organizationId: travelExpenseReport.organizationId,
		}),
		inOrganization(["travel_expense_claim", "approval"], travelExpenseClaim, {
			id: travelExpenseClaim.id,
			owner: travelExpenseClaim.employeeId,
			organizationId: travelExpenseClaim.organizationId,
		}),
		// Their audit rows name no employee (#2115, #2116, #2119): only the record or event says whose it is.
		maternityProtection(["statutory_context"], employeeMaternityProtection, {
			id: employeeMaternityProtection.id,
			owner: employeeMaternityProtection.employeeId,
			organizationId: employeeMaternityProtection.organizationId,
		}),
		maternityProtection(["statutory_context"], employeeMaternityWillingnessEvent, {
			id: employeeMaternityWillingnessEvent.id,
			owner: employeeMaternityWillingnessEvent.employeeId,
			organizationId: employeeMaternityWillingnessEvent.organizationId,
		}),
		// #2119, #2120: the only acknowledgements audited as statutory context.
		maternityProtection(["statutory_context"], contractReviewAcknowledgement, {
			id: contractReviewAcknowledgement.id,
			owner: contractReviewAcknowledgement.employeeId,
			organizationId: contractReviewAcknowledgement.organizationId,
		}),
		maternityProtection(["statutory_context"], employeeMaternityEveningEnding, {
			id: employeeMaternityEveningEnding.id,
			owner: employeeMaternityEveningEnding.employeeId,
			organizationId: employeeMaternityEveningEnding.organizationId,
		}),
		maternityProtection(["statutory_context"], employeeMaternityAuthorization, {
			id: employeeMaternityAuthorization.id,
			owner: employeeMaternityAuthorization.employeeId,
			organizationId: employeeMaternityAuthorization.organizationId,
		}),
	];
}

/** Owner employee ids of the records the employee's audit rows name, by `entity_type:entity_id`. */
async function loadRecordOwners(
	database: PersonalDataExportDatabase,
	organizationId: string,
	rows: readonly AuditRow[],
): Promise<Map<string, string>> {
	const owners = new Map<string, string>();
	for (const source of ownedRecordSources(database, organizationId)) {
		const ids = [
			...new Set(
				rows.filter((row) => source.types.includes(row.entityType)).map((row) => row.entityId),
			),
		];
		if (ids.length === 0) continue;
		for (const { id, owner } of await source.owners(ids)) {
			if (owner) for (const type of source.types) owners.set(recordKey(type, id), owner);
		}
	}
	return owners;
}

/**
 * Actions on colleagues the audit log does not record: time entries the
 * employee created for them, work-policy violations they acknowledged and
 * vacation adjustments they made.
 */
async function recordActionsOnOthers(
	database: PersonalDataExportDatabase,
	scope: PersonalDataExportScope,
): Promise<ActionOnOther[]> {
	const { organizationId, employeeId, userId } = scope;
	const [entries, violations, adjustments] = await Promise.all([
		database
			.select({ owner: timeEntry.employeeId, at: timeEntry.createdAt })
			.from(timeEntry)
			.where(
				and(
					eq(timeEntry.organizationId, organizationId),
					eq(timeEntry.createdBy, userId),
					ne(timeEntry.employeeId, employeeId),
				),
			),
		database
			.select({ owner: workPolicyViolation.employeeId, at: workPolicyViolation.acknowledgedAt })
			.from(workPolicyViolation)
			.where(
				and(
					eq(workPolicyViolation.organizationId, organizationId),
					eq(workPolicyViolation.acknowledgedBy, employeeId),
					ne(workPolicyViolation.employeeId, employeeId),
				),
			),
		// vacation_adjustment has no organization column: scope through the employee.
		database
			.select({ owner: vacationAdjustment.employeeId, at: vacationAdjustment.createdAt })
			.from(vacationAdjustment)
			.innerJoin(
				employee,
				and(
					eq(employee.id, vacationAdjustment.employeeId),
					eq(employee.organizationId, organizationId),
				),
			)
			.where(
				and(
					isNotNull(vacationAdjustment.adjustedBy),
					eq(vacationAdjustment.adjustedBy, employeeId),
					ne(vacationAdjustment.employeeId, employeeId),
				),
			),
	]);
	const action = (
		recordKind: string,
		verb: string,
		row: { owner: string; at: Date | null },
	): ActionOnOther => ({
		recordKind,
		authority: "record",
		action: verb,
		actedAt: row.at,
		asDeputy: false,
		otherEmployeeId: row.owner,
	});
	return [
		...entries.map((row) => action("time_entry", "created", row)),
		...violations.map((row) => action("work_policy_violation", "acknowledged", row)),
		...adjustments.map((row) => action("vacation_adjustment", "adjusted", row)),
	];
}

/** The custom fields and documents the employee sees, for the entries that name them. */
async function loadEmployeeVisibility(
	database: PersonalDataExportDatabase,
	scope: PersonalDataExportScope,
	rows: readonly AuditRow[],
): Promise<EmployeeVisibility> {
	const { organizationId, employeeId } = scope;
	const fields = await database
		.select({ id: customFieldDefinition.id })
		.from(customFieldDefinition)
		.where(
			and(
				eq(customFieldDefinition.organizationId, organizationId),
				eq(customFieldDefinition.visibility, "employee"),
			),
		);

	const documentRows = rows.filter((row) => row.entityType === PERSONNEL_FILE_AUDIT_ENTITY_TYPE);
	// Other rows can name a document too, e.g. the sick note linked to an absence.
	const referencedIds = rows.flatMap((row) =>
		[jsonObject(row.metadata)?.documentId, jsonObject(row.changes)?.documentId].filter(
			(id): id is string => isUuid(id),
		),
	);
	const documentIds = [...new Set([...documentRows.map((row) => row.entityId), ...referencedIds])];
	const current =
		documentIds.length === 0
			? []
			: await database
					.select({ id: employeeDocument.id, visibility: employeeDocument.visibility })
					.from(employeeDocument)
					.where(
						and(
							eq(employeeDocument.organizationId, organizationId),
							eq(employeeDocument.employeeId, employeeId),
							inArray(employeeDocument.id, documentIds),
						),
					);
	// A document that is gone counts with the last visibility its audit rows recorded.
	const visibilityById = new Map<string, string>();
	for (const row of documentRows) {
		const recorded = jsonObject(row.metadata)?.document;
		const visibility =
			recorded !== null && typeof recorded === "object"
				? (recorded as Record<string, unknown>).visibility
				: undefined;
		if (typeof visibility === "string") visibilityById.set(row.entityId, visibility);
	}
	for (const document of current) visibilityById.set(document.id, document.visibility);

	return {
		visibleFieldIds: new Set(fields.map((field) => field.id)),
		sharedDocumentIds: new Set(
			[...visibilityById].filter(([, visibility]) => visibility === "shared").map(([id]) => id),
		),
	};
}
