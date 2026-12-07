import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { z } from "zod";
import { db } from "@/db";
import {
	absenceCategory,
	absenceChangeRequest,
	auditLog,
	employee,
	payrollComparisonResult,
	payrollExportBaseline,
	payrollExportConfig,
	timeRecord,
	timeRecordAbsence,
} from "@/db/schema";
import { CONTRACTOR_UNAVAILABILITY_TYPE } from "@/lib/absences/category-rules";
import type { AuditAction } from "@/lib/audit-logger";
import {
	dateFromInstant,
	instantFromDate,
	parseInstant,
	parsePlainDate,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { ValidationError } from "@/lib/effect/errors";
import { loadPayrollScope, type PayrollScope } from "@/lib/engagement/payroll-scope";
import {
	listDepartedEmployeesCoveredForExport,
	listOrganizationDepartedEmployeesForExport,
} from "@/lib/payroll-access/adjustment-coverage";
import { readPayrollWorkCollectionFromSnapshot } from "@/lib/payroll-collection/payroll-work-collection-reader";
import { absenceRecordDates } from "@/lib/payroll-workspace/absence-record-dates";
import {
	canReadScope,
	inspectPayrollBaseline,
	listPayrollBaselines,
	requireBaselineActor,
} from "./baseline-access";
import {
	collectPayrollBaselineWindows,
	comparisonErasureLock,
	payrollBaselineDetail,
	payrollBaselineDigest,
} from "./baseline-evidence";
import type { PayrollBaselineEvidence, PayrollBaselineSummary } from "./baseline-types";
import { workPeriodsFromCollectedInput } from "./collected-work";
import { payrollComparisonCsv } from "./comparison-csv";
import { readPayrollComparisonExplanations } from "./comparison-explanations";
import { comparePayrollOutput } from "./comparison-model";
import type { PayrollComparisonPreparation, ReviewedPayrollComparison } from "./comparison-types";

export type { PayrollComparisonPreparation } from "./comparison-types";

import { isReviewedPayrollComparison } from "./comparison-validation";
import {
	fetchAbsencesForExport,
	fetchOvertimePayoutsForExport,
	getWageTypeMappings,
	resolvePayrollRunEmployeeIds,
} from "./data-fetcher";
import { exportedPersonnelIdentifier } from "./exported-personnel-identifier";
import { datevLohnFormatter } from "./formatters/datev-lohn-formatter";
import { lexwareLohnFormatter } from "./formatters/lexware-lohn-formatter";
import { sageLohnFormatter } from "./formatters/sage-lohn-formatter";
import {
	employeesWithoutIdentifier,
	findDuplicatePersonnelIdentifiers,
	payrollIdentifierCustomFieldId,
	withPersonnelIdentifiers,
} from "./personnel-identifier";
import { readPersonnelIdentifierValues } from "./personnel-identifier-store";
import {
	isSupportedPayrollFormat,
	payrollDestination,
	type SupportedPayrollFormatId,
	samePayrollDestination,
} from "./supported-format";
import type { PayrollExportFilters } from "./types";

export interface PayrollComparisonRequest {
	baselineId: string;
	formatId?: SupportedPayrollFormatId;
	startDate: string;
	endDate: string;
	employeeIds?: string[];
	teamIds?: string[];
	projectIds?: string[];
}
export type PayrollComparisonDatabase = Pick<
	typeof db,
	"query" | "select" | "insert" | "update" | "delete" | "execute" | "transaction"
>;
type Reader = Parameters<Parameters<typeof db.transaction>[0]>[0];
function sameSet(a: readonly string[] | undefined, b: readonly string[] | undefined) {
	return (
		JSON.stringify([...new Set(a ?? [])].sort()) === JSON.stringify([...new Set(b ?? [])].sort())
	);
}
function validRequest(input: Omit<PayrollComparisonRequest, "baselineId">) {
	try {
		parsePlainDate(input.startDate);
		parsePlainDate(input.endDate);
		if (input.endDate < input.startDate) throw new Error();
		for (const ids of [input.employeeIds, input.teamIds, input.projectIds])
			if (
				ids !== undefined &&
				(!Array.isArray(ids) || ids.some((id) => !z.uuid().safeParse(id).success))
			)
				throw new Error();
	} catch {
		throw new ValidationError({ message: "Invalid payroll comparison scope" });
	}
}
async function requestScope(
	actor: Awaited<ReturnType<typeof requireBaselineActor>>,
	request: Omit<PayrollComparisonRequest, "baselineId">,
	database: PayrollComparisonDatabase = db,
) {
	validRequest(request);
	if (request.formatId !== undefined && !isSupportedPayrollFormat(request.formatId))
		throw new ValidationError({ message: "Invalid payroll format" });
	let selected: string[];
	if (request.employeeIds !== undefined) {
		if (!(await canReadScope(actor, request.employeeIds, request.startDate, database))) return null;
		selected = [...new Set(request.employeeIds)].sort();
	} else
		selected = [
			...new Set([
				...actor.activeScope,
				...(actor.orgAdmin
					? await listOrganizationDepartedEmployeesForExport(database, {
							organizationId: actor.organizationId,
							fromDate: request.startDate,
						})
					: await listDepartedEmployeesCoveredForExport(database, {
							organizationId: actor.organizationId,
							actorUserId: actor.userId,
							fromDate: request.startDate,
						})),
			]),
		].sort();
	// Explicit employee selection takes precedence for the export run. Work rows
	// still apply the team and project filters independently in collection.
	if (request.employeeIds === undefined && selected.length && request.teamIds?.length) {
		const rows = await database
			.select({ id: employee.id })
			.from(employee)
			.where(
				and(
					eq(employee.organizationId, actor.organizationId),
					inArray(employee.id, selected),
					inArray(employee.teamId, request.teamIds),
				),
			);
		selected = rows.map((row) => row.id).sort();
	}
	// The export covers only people with employee time in the period (#1997), and so does its
	// baseline: a comparison reads the same payroll scope.
	return loadPayrollScope(database, actor.organizationId, selected, {
		startDate: request.startDate,
		endDate: request.endDate,
	});
}
/** Metadata listing never defaults to another destination, period or scope. */
export async function listCompatiblePayrollBaselines(
	request: Omit<PayrollComparisonRequest, "baselineId">,
	database: PayrollComparisonDatabase = db,
): Promise<PayrollBaselineSummary[]> {
	const actor = await requireBaselineActor(database);
	const payroll = await requestScope(actor, request, database);
	if (!payroll) return [];
	const scope = [...payroll.employeeIds];
	const rows = await listPayrollBaselines(request, database);
	const selected: PayrollBaselineSummary[] = [];
	for (const summary of rows) {
		if (
			!sameSet(summary.employeeIds, scope) ||
			!["available", "empty"].includes(summary.availability)
		)
			continue;
		const detail = await inspectPayrollBaseline(summary.id, database);
		if (!detail?.evidence) continue;
		const historical = detail.evidence;
		if (
			!sameSet(request.teamIds, historical.filters.teamIds) ||
			!sameSet(request.projectIds, historical.filters.projectIds)
		)
			continue;
		const compatible = await database.transaction(
			(tx) => checkCompatibility(tx, actor.organizationId, historical, scope),
			{ isolationLevel: "repeatable read", accessMode: "read only" },
		);
		if (compatible === null) selected.push(summary);
	}
	return selected;
}
async function checkCompatibility(
	reader: Reader,
	organizationId: string,
	evidence: PayrollBaselineEvidence,
	scope: string[],
): Promise<string | null> {
	if (!sameSet(evidence.employeeIds, scope)) return "employee_scope_changed";
	const currentExportScope = await resolvePayrollRunEmployeeIds(
		organizationId,
		{
			dateRange: {
				start: parsePlainDate(evidence.period.startDate),
				end: parsePlainDate(evidence.period.endDate),
			},
			employeeIds: evidence.filters.employeeIds,
			teamIds: evidence.filters.teamIds,
			projectIds: evidence.filters.projectIds,
		},
		reader,
	);
	if (!sameSet(currentExportScope, evidence.employeeIds)) return "employee_scope_changed";
	const current = await reader.query.payrollExportConfig.findFirst({
		where: and(
			eq(payrollExportConfig.organizationId, organizationId),
			eq(payrollExportConfig.formatId, evidence.output.formatId),
			eq(payrollExportConfig.isActive, true),
		),
	});
	if (!current) return "destination_unavailable";
	const config = current.config as Record<string, unknown>;
	if (
		!samePayrollDestination(
			evidence.output.formatId,
			payrollDestination(evidence.output.formatId, current.id, config),
			evidence.destination,
		)
	)
		return "destination_changed";
	const windows = await collectPayrollBaselineWindows(reader, {
		organizationId,
		employeeIds: scope,
		filters: evidence.filters,
	});
	const canonicalWindows = (rows: PayrollBaselineEvidence["employeeWindows"]) =>
		rows
			.map(({ employeeId, startUtc, endExclusiveUtc }) => ({
				employeeId,
				startUtc: parseInstant(startUtc).toString(),
				endExclusiveUtc: parseInstant(endExclusiveUtc).toString(),
			}))
			.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
	if (
		JSON.stringify(canonicalWindows(windows)) !==
		JSON.stringify(canonicalWindows(evidence.employeeWindows))
	)
		return "employee_windows_changed";
	return null;
}
/** Prepares every live input in one read-only repeatable-read snapshot. */
export async function preparePayrollComparison(
	request: PayrollComparisonRequest,
	database: PayrollComparisonDatabase = db,
): Promise<PayrollComparisonPreparation> {
	const actor = await requireBaselineActor(database);
	const payroll = await requestScope(actor, request, database);
	if (!payroll || !z.uuid().safeParse(request.baselineId).success) return { status: "unavailable" };
	const scope = [...payroll.employeeIds];
	const baseline = await inspectPayrollBaseline(request.baselineId, database);
	if (!baseline?.evidence) return { status: "unavailable" };
	const evidence = baseline.evidence;
	if (request.formatId && request.formatId !== evidence.output.formatId)
		return { status: "incompatible", reason: "format_changed" };
	const formatter = {
		datev_lohn: datevLohnFormatter,
		lexware_lohn: lexwareLohnFormatter,
		sage_lohn: sageLohnFormatter,
	}[evidence.output.formatId];
	if (
		!sameSet(request.teamIds, evidence.filters.teamIds) ||
		!sameSet(request.projectIds, evidence.filters.projectIds)
	)
		return { status: "incompatible", reason: "effective_filters_changed" };
	if (
		request.startDate !== evidence.period.startDate ||
		request.endDate !== evidence.period.endDate
	)
		return { status: "incompatible", reason: "period_changed" };
	const preview = await database
		.transaction(
			async (reader) => {
				// Establish snapshot before recording its preparation time.
				await reader
					.select({ id: employee.id })
					.from(employee)
					.where(eq(employee.organizationId, actor.organizationId))
					.limit(1);
				const preparedAt = systemClock.nowInstant();
				const incompatibility = await checkCompatibility(
					reader,
					actor.organizationId,
					evidence,
					scope,
				);
				if (incompatibility) return { status: "incompatible", reason: incompatibility } as const;
				const current = await reader.query.payrollExportConfig.findFirst({
					where: and(
						eq(payrollExportConfig.organizationId, actor.organizationId),
						eq(payrollExportConfig.formatId, evidence.output.formatId),
						eq(payrollExportConfig.isActive, true),
					),
				});
				if (!current)
					return {
						status: "incompatible",
						reason: "destination_unavailable",
					} as const;
				const config = current.config as Record<string, unknown>;
				const validity = formatter.validateConfig(config);
				if (!validity.valid)
					return {
						status: "blocked",
						blockers: [
							{
								employeeId: "",
								reason: "invalid_configuration",
								message: validity.errors?.join("; "),
							},
						],
					} as const;
				const filters: PayrollExportFilters = {
					dateRange: {
						start: parsePlainDate(evidence.period.startDate),
						end: parsePlainDate(evidence.period.endDate),
					},
					employeeIds: scope,
					teamIds: evidence.filters.teamIds,
					projectIds: evidence.filters.projectIds,
				};
				const identifier = payrollIdentifierCustomFieldId(config);
				const absenceBlockers = await readPendingAbsenceBlockers(
					reader,
					actor.organizationId,
					payroll,
					evidence.period,
				);
				if (absenceBlockers.length)
					return { status: "blocked", blockers: absenceBlockers } as const;
				const absences = await fetchAbsencesForExport(actor.organizationId, filters, {
					canonicalReadiness: "absences",
					reader,
				});
				const payouts = await fetchOvertimePayoutsForExport(actor.organizationId, filters, reader);
				const collection = await readPayrollWorkCollectionFromSnapshot(
					reader,
					actor.organizationId,
					{
						...evidence.period,
						employeeIds: scope,
						teamIds: evidence.filters.teamIds,
						projectIds: evidence.filters.projectIds,
					},
					{ personnelIdentifier: null },
				);
				if (collection.blockers.length)
					return {
						status: "blocked",
						blockers: collection.blockers.map((blocker) => ({
							employeeId: blocker.employeeId,
							reason: blocker.reason ?? blocker.kind,
						})),
					} as const;
				const values =
					identifier === null
						? {}
						: await readPersonnelIdentifierValues(reader, {
								organizationId: actor.organizationId,
								customFieldId: identifier,
								employeeIds: scope,
								asOf: parsePlainDate(evidence.period.endDate),
							});
				const work = workPeriodsFromCollectedInput(collection.input);
				const rows = [...work, ...absences, ...payouts];
				const missing = identifier === null ? [] : employeesWithoutIdentifier(rows, values);
				if (missing.length)
					return {
						status: "blocked",
						blockers: missing.map((employeeId) => ({
							employeeId,
							reason: "missing_personnel_identifier",
						})),
					} as const;
				const apply = <T extends { employeeId: string }>(rows: T[]) =>
					identifier === null ? rows : withPersonnelIdentifiers(rows, values);
				const identifierOf = exportedPersonnelIdentifier(evidence.output.formatId, config);
				if (!identifierOf) throw new Error("Payroll identifier rule unavailable");
				const clashes = findDuplicatePersonnelIdentifiers(apply(rows), identifierOf);
				if (clashes.length)
					return {
						status: "blocked",
						blockers: clashes.flatMap((clash) =>
							clash.employees.map((row) => ({
								employeeId: row.employeeId,
								reason: "duplicate_personnel_identifier",
							})),
						),
					} as const;
				const mappings = await getWageTypeMappings(actor.organizationId, reader);
				const formatted = formatter.transform(
					apply(work),
					apply(absences),
					[],
					mappings,
					config,
					apply(payouts),
				);
				if (formatted.metadata.unmappedOvertimePayouts.length)
					return {
						status: "blocked",
						blockers: formatted.metadata.unmappedOvertimePayouts.map((row) => ({
							employeeId: row.employeeId,
							reason: "unmapped_overtime_payout",
						})),
					} as const;
				if (!formatted.supportedOutputEvidence)
					throw new Error("Formatter output evidence unavailable");
				return {
					status: "ready",
					preparedAt,
					output: formatted.supportedOutputEvidence,
					explanations: await readPayrollComparisonExplanations(reader, {
						organizationId: actor.organizationId,
						baseline: evidence,
						baselineCompletedAt: baseline.summary.completedAt,
						current: formatted.supportedOutputEvidence,
					}),
				} as const;
			},
			{ isolationLevel: "repeatable read", accessMode: "read only" },
		)
		.catch((error) => {
			if (error instanceof Error && error.name === "CanonicalCutoverNotReadyError")
				return {
					status: "blocked",
					blockers: [{ employeeId: "", reason: "absence_readiness" }],
				} as const;
			throw error;
		});
	if (preview.status === "blocked") return { status: "blocked", blockers: [...preview.blockers] };
	if (preview.status !== "ready") return preview;
	const expires = preview.preparedAt.add({ hours: 24 });
	const expiresAt =
		Temporal.Instant.compare(expires, parseInstant(baseline.summary.expiresAt)) < 0
			? expires
			: parseInstant(baseline.summary.expiresAt);
	const result: ReviewedPayrollComparison = {
		id: randomUUID(),
		baseline: baseline.summary,
		preparedAt: preview.preparedAt.toString(),
		expiresAt: expiresAt.toString(),
		filters: evidence.filters,
		comparison: comparePayrollOutput(evidence.output, preview.output),
		explanations: preview.explanations,
	};
	// Serialize retention with explicit erasure and recheck actor access after preparation.
	const freshActor = await requireBaselineActor(database);
	if (
		freshActor.organizationId !== actor.organizationId ||
		!(await canReadScope(freshActor, scope, evidence.period.startDate, database))
	)
		return { status: "unavailable" };
	const retained = await database.transaction(async (tx) => {
		await comparisonErasureLock(tx, actor.organizationId);
		const row = await tx.query.payrollExportBaseline.findFirst({
			where: and(
				eq(payrollExportBaseline.organizationId, actor.organizationId),
				eq(payrollExportBaseline.id, baseline.summary.id),
			),
		});
		if (!row || !payrollBaselineDetail(row, systemClock.nowInstant()).evidence) return false;
		await tx.insert(payrollComparisonResult).values({
			id: result.id,
			organizationId: actor.organizationId,
			baselineId: baseline.summary.id,
			digest: payrollBaselineDigest(result),
			result,
			expiresAt: dateFromInstant(expiresAt),
		});
		await tx.insert(auditLog).values({
			organizationId: actor.organizationId,
			performedBy: actor.userId,
			entityType: "payroll_comparison",
			entityId: result.id,
			action: "payroll_comparison.prepare",
			metadata: JSON.stringify({ baselineId: baseline.summary.id }),
		});
		return true;
	});
	return retained ? { status: "ready", result } : { status: "unavailable" };
}
async function readReviewedPayrollComparison(
	id: string,
	action: "view" | "download",
	database: PayrollComparisonDatabase,
): Promise<ReviewedPayrollComparison | null> {
	const actor = await requireBaselineActor(database);
	if (!z.uuid().safeParse(id).success) return null;
	const row = await database.query.payrollComparisonResult.findFirst({
		where: and(
			eq(payrollComparisonResult.organizationId, actor.organizationId),
			eq(payrollComparisonResult.id, id),
		),
	});
	if (
		!row ||
		Temporal.Instant.compare(instantFromDate(row.expiresAt), systemClock.nowInstant()) <= 0
	)
		return null;
	const baseline = await inspectPayrollBaseline(row.baselineId, database);
	if (!baseline?.evidence) return null;
	if (
		!isReviewedPayrollComparison(row.result) ||
		payrollBaselineDigest(row.result) !== row.digest ||
		row.result.id !== id ||
		row.result.baseline.id !== baseline.summary.id ||
		!sameSet(row.result.baseline.employeeIds, baseline.evidence.employeeIds)
	)
		return null;
	await database.insert(auditLog).values({
		organizationId: actor.organizationId,
		performedBy: actor.userId,
		entityType: "payroll_comparison",
		entityId: id,
		action: `payroll_comparison.${action}` satisfies `${AuditAction}`,
	});
	return row.result;
}
export async function getPayrollComparison(
	id: string,
	database: PayrollComparisonDatabase = db,
): Promise<ReviewedPayrollComparison | null> {
	return readReviewedPayrollComparison(id, "view", database);
}
export async function downloadPayrollComparison(
	id: string,
	database: PayrollComparisonDatabase = db,
): Promise<{ fileName: string; content: string } | null> {
	const result = await readReviewedPayrollComparison(id, "download", database);
	if (!result) return null;
	return {
		fileName: `payroll-comparison-${id}.csv`,
		content: payrollComparisonCsv(result),
	};
}
export async function cleanupExpiredPayrollComparisons(database: PayrollComparisonDatabase = db) {
	return database
		.delete(payrollComparisonResult)
		.where(lte(payrollComparisonResult.expiresAt, dateFromInstant(systemClock.nowInstant())))
		.returning({ id: payrollComparisonResult.id });
}

/**
 * Pending absence decisions are unresolved payroll input, including proposals that move into the
 * period. Only employee days are payroll input (#1997): an External Contractor's unavailability and
 * a pending absence on a converted person's contractor days block nothing.
 */
async function readPendingAbsenceBlockers(
	reader: Reader,
	organizationId: string,
	payroll: PayrollScope,
	period: PayrollBaselineEvidence["period"],
) {
	const scope = [...payroll.employeeIds];
	if (!scope.length) return [];
	const start = dateFromInstant(
		parsePlainDate(period.startDate).toZonedDateTime("UTC").toInstant(),
	);
	const end = dateFromInstant(
		parsePlainDate(period.endDate).add({ days: 1 }).toZonedDateTime("UTC").toInstant(),
	);
	const pendingRows = await reader
		.select({
			employeeId: timeRecord.employeeId,
			startAt: timeRecord.startAt,
			endAt: timeRecord.endAt,
			startPeriod: timeRecordAbsence.startPeriod,
			endPeriod: timeRecordAbsence.endPeriod,
		})
		.from(timeRecord)
		.innerJoin(
			timeRecordAbsence,
			and(
				eq(timeRecordAbsence.recordId, timeRecord.id),
				eq(timeRecordAbsence.organizationId, organizationId),
			),
		)
		.innerJoin(
			absenceCategory,
			and(
				eq(absenceCategory.id, timeRecordAbsence.absenceCategoryId),
				eq(absenceCategory.organizationId, organizationId),
			),
		)
		.where(
			and(
				eq(timeRecord.organizationId, organizationId),
				inArray(timeRecord.employeeId, scope),
				eq(timeRecord.recordKind, "absence"),
				inArray(timeRecord.approvalState, ["pending", "draft"]),
				ne(absenceCategory.type, CONTRACTOR_UNAVAILABILITY_TYPE),
				lt(timeRecord.startAt, end),
				or(isNull(timeRecord.endAt), gte(timeRecord.endAt, start)),
			),
		);
	const pending = pendingRows.filter(
		(row) => payroll.employeeTime.employeeDaysOf(row.employeeId, absenceRecordDates(row)) !== null,
	);
	const changeRows = await reader
		.select({
			employeeId: absenceChangeRequest.employeeId,
			original: absenceChangeRequest.original,
			proposed: absenceChangeRequest.proposed,
		})
		.from(absenceChangeRequest)
		.where(
			and(
				eq(absenceChangeRequest.organizationId, organizationId),
				inArray(absenceChangeRequest.employeeId, scope),
				eq(absenceChangeRequest.status, "pending"),
				sql`(
 (${absenceChangeRequest.original}->>'startDate' <= ${period.endDate} AND ${absenceChangeRequest.original}->>'endDate' >= ${period.startDate}) OR
 (${absenceChangeRequest.proposed}->>'startDate' <= ${period.endDate} AND ${absenceChangeRequest.proposed}->>'endDate' >= ${period.startDate}) OR
 ${absenceChangeRequest.original}->>'startDate' IS NULL
 )`,
			),
		);
	// A change blocks when its original or proposed dates reach an employee day; an original without
	// dates stays unresolved input, as the query above keeps it.
	const reachesEmployeeDay = (employeeId: string, dates: unknown, withoutDates: boolean) => {
		const { startDate, endDate } = (dates ?? {}) as { startDate?: unknown; endDate?: unknown };
		if (typeof startDate !== "string" || typeof endDate !== "string") return withoutDates;
		return payroll.employeeTime.employeeDaysOf(employeeId, { startDate, endDate }) !== null;
	};
	const changes = changeRows.filter(
		(row) =>
			reachesEmployeeDay(row.employeeId, row.original, true) ||
			reachesEmployeeDay(row.employeeId, row.proposed, false),
	);
	return [
		...pending.map((row) => ({
			employeeId: row.employeeId,
			reason: "pending_absence",
			message: "Review and decide the pending absence in the Absences workspace.",
		})),
		...changes.map((row) => ({
			employeeId: row.employeeId,
			reason: "pending_absence_change",
			message:
				"Review and decide the pending absence change or cancellation in the Absences workspace.",
		})),
	];
}
