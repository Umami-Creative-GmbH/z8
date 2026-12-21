import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { db } from "@/db";
import {
	absenceCategory,
	absenceEntry,
	employee,
	holiday,
	holidayCategory,
	importBatch,
	importStagedRow,
	surchargeModel,
	team,
	timeEntry,
	workCategory,
} from "@/db/schema";
import { loadEngagementKindsOnDays } from "@/lib/absences/absence-engagement";
import {
	absenceEngagementRefusal,
	ENGAGEMENT_CATEGORY_REFUSAL_MESSAGES,
} from "@/lib/absences/category-rules";
import {
	assertHistoricalVacationNotOverlapping,
	historicalVacationRefusalOf,
} from "@/lib/absences/historical-vacation";
import type { PlannedReconciledAbsence } from "@/lib/absences/vacation-reconciliation";
import { withVacationReconciliation } from "@/lib/absences/vacation-reconciliation";
import { dateFromInstant, type Instant, systemClock } from "@/lib/datetime/temporal-core";
import {
	type ClockingStore,
	createDatabaseClockingStore,
	insertChainedClockIn,
} from "@/lib/time-tracking/clocking-core";
import { monthClosedRefusalOf } from "@/lib/time-tracking/closed-months/refusal";
import { assertAbsenceDaysOpen, workInterval } from "@/lib/time-tracking/closed-months/store";
import type { ImportedWorkHold } from "@/lib/time-tracking/imported-work-interval";
import { sendBackChangedPeriodSubmissions } from "@/lib/time-tracking/period-submissions/submission-send-back";
import {
	createImportedCompletedWork,
	type ImportedWorkAttribution,
	type ImportedWorkCommand,
	recordImportedWork,
	replayImportedWork,
	resolveImportedAttribution,
} from "@/lib/time-tracking/record-imported-work";
import { resolveFallbackTimezoneCapture } from "@/lib/time-tracking/timezone-capture";
import {
	acquireExclusiveOrganizationConfigurationGuard,
	acquireOrganizationConfigurationGuard,
} from "@/lib/time-tracking/work-transaction";
import { commitCsvWorkRow } from "./csv-work-import";
import { type CustomerImportHold, commitCustomerRow } from "./customer-committer";
import { reviewedImportRowMapping, withReviewedImportTransaction } from "./import-work-transaction";
import { importedWorkProviderEvidence } from "./imported-work-evidence";
import type { ImportCommitJobData, ImportProvider } from "./types";
import { sqlRows } from "@/db/sql-rows";

type CommitRowError = { rowId: string; message: string };
type CommitSummary = {
	remainingRows: number;
	totalCommittedRows: number;
	terminalFailedRows: number;
};
type CommitResult = {
	committedRows: number;
	/** Rows that failed and may succeed on a retry; held rows are not retried. */
	failedRows: number;
	/** Rows the work operation held for review, with their evidence on the row. */
	heldRows: number;
	errors: CommitRowError[];
	summary: CommitSummary;
};
type CommitOptions = { finalAttempt?: boolean };
type ChainHead = { id: string; hash: string } | null;
type CommitDb = Pick<typeof db, "execute" | "insert" | "query" | "select" | "update">;
type CommitRowOutcome =
	| { status: "committed" }
	| { status: "blocked"; message: string }
	| { status: "held"; message: string }
	| { status: "skipped" };
type BlockOptions = { finalAttempt: boolean };

interface WorkPeriodPayload {
	employeeId: string;
	startsAt: string;
	endsAt?: string | null;
	/**
	 * The reviewed row's Z8 project and optional billability (#900). Adapters set
	 * it once they map provider projects (#907); rows staged without it commit
	 * without a project, so they are never billable.
	 */
	attribution?: unknown;
}

/** The staged row's attribution, when it is well formed; anything else is none. */
function stagedWorkAttribution(
	payload: Partial<WorkPeriodPayload>,
): ImportedWorkAttribution | undefined {
	const value = payload.attribution;
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const { projectId, billable, nonBillableWhenRefused } = value as Record<string, unknown>;
	if (typeof projectId !== "string" || projectId.length === 0) return undefined;
	if (typeof billable !== "boolean") return { projectId };
	// A provider's billable value downgrades to non-billable instead of holding (#907).
	return nonBillableWhenRefused === true
		? { projectId, billable, nonBillableWhenRefused: true }
		: { projectId, billable };
}

interface AbsencePayload {
	employeeId: string;
	startsAt: string;
	endsAt: string;
	categoryName?: string | null;
	note?: string | null;
}

interface SetupReferencePayload {
	name?: string | null;
	description?: string | null;
	note?: string | null;
	active?: boolean | null;
	isActive?: boolean | null;
	factor?: string | number | null;
	color?: string | null;
	categoryId?: string | null;
	date?: string | null;
	startDate?: string | null;
	endDate?: string | null;
	recurrenceType?: "none" | "yearly" | "custom" | null;
	recurrenceRule?: string | null;
}

async function markCommitted(
	database: CommitDb,
	rowId: string,
	job: ImportCommitJobData,
	tableName: string,
	targetId: string,
) {
	await database
		.update(importStagedRow)
		.set({
			rowStatus: "committed",
			commitTargetTable: tableName,
			commitTargetId: targetId,
			commitError: null,
		})
		.where(
			and(
				eq(importStagedRow.id, rowId),
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "committing"),
			),
		);
}

async function markBlocked(
	database: CommitDb,
	rowId: string,
	job: ImportCommitJobData,
	message: string,
) {
	await database
		.update(importStagedRow)
		.set({
			rowStatus: "blocked",
			commitError: message,
		})
		.where(
			and(
				eq(importStagedRow.id, rowId),
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "committing"),
			),
		);
}

/**
 * A row the work operation (or the customer import, #906) held for review keeps
 * its evidence durably: it is blocked immediately, on any attempt, because
 * retrying cannot change the outcome.
 */
async function markHeld(
	database: CommitDb,
	rowId: string,
	job: ImportCommitJobData,
	hold: ImportedWorkHold | CustomerImportHold,
): Promise<CommitRowOutcome> {
	const message = `Held for review: ${hold.reason}`;
	await database
		.update(importStagedRow)
		.set({
			rowStatus: "blocked",
			issueSeverity: "blocking",
			commitError: message,
			commitHold: hold,
		})
		.where(
			and(
				eq(importStagedRow.id, rowId),
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "committing"),
			),
		);
	return { status: "held", message };
}

async function releaseBlocked(database: CommitDb, rowId: string, job: ImportCommitJobData) {
	await database
		.update(importStagedRow)
		.set({
			rowStatus: "accepted",
			commitError: null,
		})
		.where(
			and(
				eq(importStagedRow.id, rowId),
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "committing"),
			),
		);
}

async function blockRow(
	database: CommitDb,
	rowId: string,
	job: ImportCommitJobData,
	message: string,
	options: BlockOptions,
): Promise<CommitRowOutcome> {
	if (options.finalAttempt) await markBlocked(database, rowId, job, message);
	else await releaseBlocked(database, rowId, job);
	return { status: "blocked", message };
}

async function markCommitFailed(rowId: string, job: ImportCommitJobData, error: unknown) {
	const [updated] = await db
		.update(importStagedRow)
		.set({
			rowStatus: "commit_failed",
			commitError: error instanceof Error ? error.message : String(error),
		})
		.where(
			and(
				eq(importStagedRow.id, rowId),
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "accepted"),
			),
		)
		.returning({ id: importStagedRow.id });
	return Boolean(updated);
}

async function claimRow(database: CommitDb, rowId: string, job: ImportCommitJobData) {
	const [claimed] = await database
		.update(importStagedRow)
		.set({
			rowStatus: "committing",
			commitError: null,
			// A fresh attempt replaces any earlier hold evidence with its own outcome.
			commitHold: null,
		})
		.where(
			and(
				eq(importStagedRow.id, rowId),
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "accepted"),
			),
		)
		.returning();
	return claimed ?? null;
}

async function assertEmployeeInOrganization(
	database: CommitDb,
	employeeId: string,
	organizationId: string,
): Promise<void> {
	const found = await database.query.employee.findFirst({
		where: and(eq(employee.id, employeeId), eq(employee.organizationId, organizationId)),
	});

	if (!found) {
		throw new Error(`Employee ${employeeId} does not belong to organization ${organizationId}`);
	}
}

async function getChainHead(
	database: CommitDb,
	employeeId: string,
	organizationId: string,
): Promise<ChainHead> {
	const result = await database.execute<{ id: string; hash: string }>(sql`
		select candidate.id, candidate.hash
		from ${timeEntry} as candidate
		where candidate.employee_id = ${employeeId}
			and candidate.organization_id = ${organizationId}
			and not exists (
				select 1
				from ${timeEntry} as child
				where child.employee_id = ${employeeId}
					and child.organization_id = ${organizationId}
					and child.previous_entry_id = candidate.id
			)
		limit 2
	`);
	const leaves = Array.isArray(result) ? result : sqlRows(result);
	if (leaves.length > 1) {
		throw new Error(
			`Ambiguous time entry chain for employee ${employeeId} in organization ${organizationId}: multiple leaves found`,
		);
	}
	return leaves[0] ?? null;
}

async function getPersistedRowStatus(rowId: string, job: ImportCommitJobData) {
	const persisted = await db.query.importStagedRow.findFirst({
		where: and(
			eq(importStagedRow.id, rowId),
			eq(importStagedRow.batchId, job.batchId),
			eq(importStagedRow.organizationId, job.organizationId),
			eq(importStagedRow.entityType, job.entityType),
		),
		columns: { rowStatus: true },
	});
	return persisted?.rowStatus ?? null;
}

async function getCommitSummary(
	job: ImportCommitJobData,
	csvReviewHolds = false,
): Promise<CommitSummary> {
	const rows = await db.query.importStagedRow.findMany({
		where: and(
			eq(importStagedRow.batchId, job.batchId),
			eq(importStagedRow.organizationId, job.organizationId),
			eq(importStagedRow.entityType, job.entityType),
		),
		columns: { rowStatus: true },
	});

	return rows.reduce<CommitSummary>(
		(summary, row) => {
			if (row.rowStatus === "accepted" || row.rowStatus === "committing") {
				summary.remainingRows++;
			} else if (row.rowStatus === "committed") {
				summary.totalCommittedRows++;
			} else if (
				(!csvReviewHolds && row.rowStatus === "blocked") ||
				row.rowStatus === "commit_failed"
			) {
				summary.terminalFailedRows++;
			}
			return summary;
		},
		{ remainingRows: 0, totalCommittedRows: 0, terminalFailedRows: 0 },
	);
}

function requiredName(payload: SetupReferencePayload, entityType: string) {
	const name = payload.name?.trim();
	if (!name) throw new Error(`${entityType} import row requires a name before commit`);
	return name;
}

function isActiveValue(payload: SetupReferencePayload) {
	return payload.isActive ?? payload.active ?? true;
}

/**
 * A provider instant with Temporal (dates.md): its own offset, or UTC when it
 * names none.
 */
function parseUtcInstant(value: string, fieldName: string): Instant {
	try {
		const instant = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
			? Temporal.Instant.from(value)
			: Temporal.PlainDateTime.from(value).toZonedDateTime("UTC").toInstant();
		// Millisecond precision, as the stored timestamps keep it.
		return instant.round({
			smallestUnit: "millisecond",
			roundingMode: "trunc",
		});
	} catch {
		throw new Error(`Invalid ${fieldName}: ${value}`);
	}
}

/**
 * Legacy import of open work, which is live work, for organizations that have not
 * adopted appends. It runs under the reviewed-import transaction, which holds the
 * shared employee key, and keeps its established unique-leaf head selection.
 * Clocking's store writes the live work (Time Tracking ADR 0010). Completed work
 * goes through work records instead (`createImportedCompletedWork`).
 */
async function commitLegacyOpenWorkPeriod(
	database: CommitDb,
	store: ClockingStore,
	row: typeof importStagedRow.$inferSelect,
	job: ImportCommitJobData,
	attribution: { projectId: string; isBillable: boolean } | null,
) {
	const payload = row.normalizedPayload as unknown as WorkPeriodPayload;
	const start = parseUtcInstant(payload.startsAt, "startsAt");
	const startDate = dateFromInstant(start);
	const capture = resolveFallbackTimezoneCapture({
		timestamp: startDate,
		timezone: "UTC",
		timezoneSource: "backfill",
	});
	const previous = await getChainHead(database, payload.employeeId, job.organizationId);
	const clockIn = await insertChainedClockIn(
		store,
		{
			employeeId: payload.employeeId,
			organizationId: job.organizationId,
			createdBy: job.committedBy,
			action: { instant: start, ...capture },
			source: { ipAddress: null, deviceInfo: null },
		},
		previous,
	);
	const period = await store.insertActivePeriod({
		employeeId: payload.employeeId,
		organizationId: job.organizationId,
		clockInId: clockIn.id,
		startTime: startDate,
		projectId: attribution?.projectId ?? null,
		isBillable: attribution?.isBillable ?? false,
	});
	// Imported live work in a submitted period sends it back to the employee (#805): it
	// counts at its start.
	await sendBackChangedPeriodSubmissions(database, {
		organizationId: job.organizationId,
		employeeId: payload.employeeId,
		causedByUserId: job.committedBy,
		work: [workInterval(startDate, startDate)],
	});

	await markCommitted(database, row.id, job, "work_period", period.id);
}

async function ensureAbsenceCategory(
	database: CommitDb,
	organizationId: string,
	categoryName: string,
) {
	const existing = await database.query.absenceCategory.findFirst({
		where: and(
			eq(absenceCategory.organizationId, organizationId),
			eq(absenceCategory.name, categoryName),
		),
		columns: { id: true },
	});
	if (existing) return existing.id;

	const [created] = await database
		.insert(absenceCategory)
		.values({
			organizationId,
			name: categoryName,
			type: "custom",
			requiresApproval: false,
			countsAgainstVacation: false,
			isActive: true,
		})
		.returning({ id: absenceCategory.id });
	return created.id;
}

/** The type of the category an unmapped import is written with: an existing one, else custom. */
async function importedCategoryType(
	database: CommitDb,
	organizationId: string,
	categoryName: string,
): Promise<string> {
	const named = await database.query.absenceCategory.findFirst({
		where: and(
			eq(absenceCategory.organizationId, organizationId),
			eq(absenceCategory.name, categoryName),
		),
	});
	return named?.type ?? "custom";
}

async function commitAbsence(
	database: CommitDb,
	row: typeof importStagedRow.$inferSelect,
	job: ImportCommitJobData,
	options: BlockOptions,
	reviewed?: PlannedReconciledAbsence,
): Promise<CommitRowOutcome> {
	const payload = row.normalizedPayload as unknown as AbsencePayload;
	await assertEmployeeInOrganization(database, payload.employeeId, job.organizationId);
	const startDate =
		reviewed?.absence.startDate ??
		parseUtcInstant(payload.startsAt, "startsAt")
			.toZonedDateTimeISO("UTC")
			.toPlainDate()
			.toString();
	const endDate =
		reviewed?.absence.endDate ??
		parseUtcInstant(payload.endsAt, "endsAt").toZonedDateTimeISO("UTC").toPlainDate().toString();
	// Unknown provider category mappings must never bypass historical-vacation safety.
	const knownCategory =
		reviewed?.category ??
		(payload.categoryName
			? await database.query.absenceCategory.findFirst({
					where: and(
						eq(absenceCategory.organizationId, job.organizationId),
						eq(absenceCategory.name, payload.categoryName),
					),
				})
			: null);
	// An External Contractor gets only unavailability, an employee never (#1996), decided by the
	// stints the absence's days fall in. An unmapped category is written as the custom
	// "Imported absence" category below.
	const categoryName = payload.categoryName?.trim() || "Imported absence";
	const categoryType: string = knownCategory
		? knownCategory.type
		: await importedCategoryType(database, job.organizationId, categoryName);
	const engagementRefusal = absenceEngagementRefusal(
		await loadEngagementKindsOnDays(database, {
			organizationId: job.organizationId,
			employeeId: payload.employeeId,
			startDate,
			endDate,
		}),
		categoryType,
	);
	if (engagementRefusal) {
		return blockRow(
			database,
			row.id,
			job,
			ENGAGEMENT_CATEGORY_REFUSAL_MESSAGES[engagementRefusal],
			options,
		);
	}
	// An absence touching a closed month is blocked, never written (#762).
	try {
		await assertAbsenceDaysOpen(database, {
			organizationId: job.organizationId,
			employeeId: payload.employeeId,
			days: [{ startDate, endDate }],
		});
		await assertHistoricalVacationNotOverlapping(database, {
			organizationId: job.organizationId,
			employeeId: payload.employeeId,
			startDate,
			endDate,
			categoryId: knownCategory?.id,
			unresolvedImport: !knownCategory,
		});
	} catch (error) {
		const historical = historicalVacationRefusalOf(error);
		if (historical) return blockRow(database, row.id, job, historical.message, options);
		const closed = monthClosedRefusalOf(error);
		if (!closed) throw error;
		return blockRow(database, row.id, job, closed.message, options);
	}

	const categoryId =
		reviewed?.category.id ??
		(await ensureAbsenceCategory(database, job.organizationId, categoryName));
	const [absence] = await database
		.insert(absenceEntry)
		.values({
			employeeId: payload.employeeId,
			organizationId: job.organizationId,
			categoryId,
			startDate,
			endDate,
			startPeriod: reviewed?.absence.startPeriod ?? "full_day",
			endPeriod: reviewed?.absence.endPeriod ?? "full_day",
			status: "approved",
			notes: payload.note ?? null,
		})
		.returning({ id: absenceEntry.id });
	// An imported absence in a submitted period sends it back to the employee (#1062).
	await sendBackChangedPeriodSubmissions(database, {
		organizationId: job.organizationId,
		employeeId: payload.employeeId,
		causedByUserId: job.committedBy,
		days: [{ startDate, endDate }],
	});

	await markCommitted(database, row.id, job, "absence_entry", absence.id);
	return { status: "committed" };
}

async function commitTeam(
	database: CommitDb,
	row: typeof importStagedRow.$inferSelect,
	job: ImportCommitJobData,
) {
	const payload = row.normalizedPayload as unknown as SetupReferencePayload;
	const [created] = await database
		.insert(team)
		.values({
			organizationId: job.organizationId,
			name: requiredName(payload, "team"),
			description: payload.description?.trim() || null,
		})
		.returning({ id: team.id });

	await markCommitted(database, row.id, job, "team", created.id);
}

async function commitWorkCategory(
	database: CommitDb,
	row: typeof importStagedRow.$inferSelect,
	job: ImportCommitJobData,
) {
	const payload = row.normalizedPayload as unknown as SetupReferencePayload;
	const [created] = await database
		.insert(workCategory)
		.values({
			organizationId: job.organizationId,
			name: requiredName(payload, "work_category"),
			description: payload.description?.trim() || payload.note?.trim() || null,
			factor: payload.factor == null ? "1.00" : String(payload.factor),
			color: payload.color?.trim() || null,
			isActive: isActiveValue(payload),
			createdBy: job.committedBy,
		})
		.returning({ id: workCategory.id });

	await markCommitted(database, row.id, job, "work_category", created.id);
}

async function commitHoliday(
	database: CommitDb,
	row: typeof importStagedRow.$inferSelect,
	job: ImportCommitJobData,
	options: BlockOptions,
): Promise<CommitRowOutcome> {
	const payload = row.normalizedPayload as unknown as SetupReferencePayload;
	if (!payload.categoryId) {
		const message = "holiday import row requires a confirmed categoryId before commit";
		return blockRow(database, row.id, job, message, options);
	}
	const category = await database.query.holidayCategory.findFirst({
		where: and(
			eq(holidayCategory.id, payload.categoryId),
			eq(holidayCategory.organizationId, job.organizationId),
		),
		columns: { id: true },
	});
	if (!category) {
		const message = `Holiday category ${payload.categoryId} does not belong to organization ${job.organizationId}`;
		return blockRow(database, row.id, job, message, options);
	}
	const startsAt = payload.startDate ?? payload.date;
	const endsAt = payload.endDate ?? startsAt;
	if (!startsAt || !endsAt) {
		const message = "holiday import row requires date or startDate before commit";
		return blockRow(database, row.id, job, message, options);
	}
	const name = payload.name?.trim();
	if (!name) {
		const message = "holiday import row requires a name before commit";
		return blockRow(database, row.id, job, message, options);
	}

	const [created] = await database
		.insert(holiday)
		.values({
			organizationId: job.organizationId,
			categoryId: payload.categoryId,
			name,
			description: payload.description?.trim() || null,
			startDate: dateFromInstant(parseUtcInstant(startsAt, "startDate")),
			endDate: dateFromInstant(parseUtcInstant(endsAt, "endDate")),
			recurrenceType: payload.recurrenceType ?? "none",
			recurrenceRule: payload.recurrenceRule ?? null,
			isActive: isActiveValue(payload),
			createdBy: job.committedBy,
		})
		.returning({ id: holiday.id });

	await markCommitted(database, row.id, job, "holiday", created.id);
	return { status: "committed" };
}

async function commitSurcharge(
	database: CommitDb,
	row: typeof importStagedRow.$inferSelect,
	job: ImportCommitJobData,
) {
	const payload = row.normalizedPayload as unknown as SetupReferencePayload;
	const [created] = await database
		.insert(surchargeModel)
		.values({
			organizationId: job.organizationId,
			name: requiredName(payload, "surcharge"),
			description: payload.description?.trim() || payload.note?.trim() || null,
			isActive: isActiveValue(payload),
			createdBy: job.committedBy,
		})
		.returning({ id: surchargeModel.id });

	await markCommitted(database, row.id, job, "surcharge_model", created.id);
}

type StagedRow = typeof importStagedRow.$inferSelect;

async function getBatchProvider(job: ImportCommitJobData): Promise<ImportProvider> {
	const batch = await db.query.importBatch.findFirst({
		where: and(eq(importBatch.id, job.batchId), eq(importBatch.organizationId, job.organizationId)),
		columns: { provider: true },
	});
	if (!batch) throw new Error(`Import batch ${job.batchId} not found`);
	if (batch.provider === "accounting") {
		throw new Error(`Import batch ${job.batchId} has no work from a time-tracking tool`);
	}
	return batch.provider;
}

function importedWorkCommand(
	row: StagedRow,
	job: ImportCommitJobData,
	provider: ImportProvider,
): ImportedWorkCommand {
	const payload = row.normalizedPayload as Partial<WorkPeriodPayload>;
	const attribution = stagedWorkAttribution(payload);
	return {
		...(attribution ? { attribution } : {}),
		version: 1,
		operationId: row.id,
		source: {
			provider,
			batchId: job.batchId,
			entityType: "work_period",
			providerSourceId: row.providerSourceId,
			sourcePayloadHash: row.sourcePayloadHash,
		},
		startsAt: String(payload.startsAt),
		endsAt: payload.endsAt ?? null,
		providerEvidence: importedWorkProviderEvidence(provider, row.sourcePayload),
	};
}

/**
 * Commits one reviewed work row inside the reviewed-import transaction (#284).
 * Routing reads the employee and source identity from the staged row; under
 * protection the claimed row must still route there, otherwise a reviewer
 * remapped it after routing and the attempt restarts. Receipt replay runs first
 * in every mode. Adopted organizations then use the completed-work operation,
 * which commits the whole graph or holds the row with its evidence. The others
 * create completed work through work records without a receipt (#1223), and keep
 * the legacy writer for open work.
 */
function commitReviewedWorkRow(
	rowId: string,
	job: ImportCommitJobData,
	provider: ImportProvider,
): Promise<CommitRowOutcome> {
	return withReviewedImportTransaction(
		{
			organizationId: job.organizationId,
			batchId: job.batchId,
			rowId,
			provider,
			importerUserId: job.committedBy,
		},
		async (scope): Promise<CommitRowOutcome> => {
			const database = scope.db as CommitDb;
			const claimed = await claimRow(database, rowId, job);
			if (!claimed) return { status: "skipped" };
			const routed = scope.route.snapshot;
			const claimedMapping = reviewedImportRowMapping(claimed, provider);
			if (
				routed === null ||
				claimedMapping.employeeId !== routed.employeeId ||
				claimedMapping.sourceKey !== routed.sourceKey
			) {
				return scope.restart();
			}
			const command = importedWorkCommand(claimed, job, provider);
			const scoped = {
				organizationId: job.organizationId,
				employeeId: routed.employeeId,
			};
			const outcome =
				(await replayImportedWork(scope, { ...scoped, command })) ??
				(scope.admission === "append"
					? await recordImportedWork(scope, {
							...scoped,
							importerUserId: job.committedBy,
							command,
							now: systemClock.nowInstant(),
						})
					: null);
			if (!outcome) {
				// The legacy writer records the same attribution, or holds the row (#900).
				const attribution = await resolveImportedAttribution(
					scope.db,
					job.organizationId,
					command.attribution,
				);
				if (attribution.kind === "held") {
					return markHeld(database, claimed.id, job, attribution.hold);
				}
				const payload = claimed.normalizedPayload as unknown as WorkPeriodPayload;
				await assertEmployeeInOrganization(database, payload.employeeId, job.organizationId);
				if (!payload.endsAt) {
					await commitLegacyOpenWorkPeriod(
						database,
						createDatabaseClockingStore(scope.db),
						claimed,
						job,
						attribution.recorded,
					);
					return { status: "committed" };
				}
				// Completed work is created through work records with its canonical work record
				// and its effects, as in adopted organizations (#1223).
				const created = await createImportedCompletedWork(scope, {
					...scoped,
					importerUserId: job.committedBy,
					start: parseUtcInstant(payload.startsAt, "startsAt"),
					end: parseUtcInstant(payload.endsAt, "endsAt"),
					recorded: attribution.recorded,
				});
				if (created.kind === "held") return markHeld(database, claimed.id, job, created.hold);
				await markCommitted(
					database,
					claimed.id,
					job,
					"work_period",
					created.creation.segment.workPeriodId,
				);
				return { status: "committed" };
			}
			if (outcome.kind === "held") return markHeld(database, claimed.id, job, outcome.hold);
			await markCommitted(database, claimed.id, job, "work_period", outcome.result.workPeriodId);
			return { status: "committed" };
		},
	);
}

/**
 * Setup entities whose rows manual preparation reads (#318): organization
 * holidays (blocking whenever their category blocks) and work categories,
 * which Clockodo stages as `service` rows. Their commit takes exclusive
 * organization configuration protection before claiming the row, so it drains
 * and fences fresh manual submissions. Teams (created without members),
 * absences and surcharge models are not manual dependencies.
 */
const MANUAL_DEPENDENCY_SETUP_ENTITIES: ReadonlySet<ImportCommitJobData["entityType"]> = new Set([
	"holiday",
	"service",
	"work_category",
]);

function mappingRequiredMessage(entityType: ImportCommitJobData["entityType"]) {
	return `${entityType} import rows require mapping confirmation before commit`;
}

export async function commitAcceptedRowsForEntity(
	job: ImportCommitJobData,
	options: CommitOptions = {},
): Promise<CommitResult> {
	if (job.historicalReconciliation) {
		if (job.entityType !== "absence")
			throw new Error("Historical reconciliation requires an absence job.");
		const result = await db.transaction((tx) =>
			withVacationReconciliation(
				tx,
				{
					organizationId: job.organizationId,
					actorUserId: job.committedBy,
					proof: job.historicalReconciliation!,
					expectedImportBatchId: job.batchId,
				},
				async (review) => {
					const plan = review.sourceState.input;
					if (plan.kind !== "import" || plan.batchId !== job.batchId)
						throw new Error("The reviewed import batch does not match this job.");
					const bySourceRow = new Map(
						review.candidates.map((candidate) => [candidate.sourceRowId, candidate]),
					);
					for (const mapped of review.importRows) {
						const claimed = await tx
							.update(importStagedRow)
							.set({ rowStatus: "committing", commitError: null })
							.where(
								and(
									eq(importStagedRow.id, mapped.row.id),
									eq(importStagedRow.organizationId, job.organizationId),
									eq(importStagedRow.batchId, job.batchId),
									eq(importStagedRow.rowStatus, mapped.row.rowStatus),
								),
							)
							.returning();
						if (!claimed[0]) throw new Error("The reviewed import row changed.");
						if (mapped.replayTargetId) {
							await markCommitted(tx, mapped.row.id, job, "absence_entry", mapped.replayTargetId);
							continue;
						}
						const candidate = bySourceRow.get(mapped.row.id);
						if (!candidate) throw new Error("The reviewed import mapping is missing.");
						const outcome = await commitAbsence(
							tx,
							claimed[0],
							job,
							{ finalAttempt: true },
							candidate,
						);
						if (outcome.status !== "committed")
							throw new Error("The reviewed absence was refused; no reconciliation was applied.");
					}
					const targets = await tx
						.select({
							rowId: importStagedRow.id,
							absenceId: importStagedRow.commitTargetId,
						})
						.from(importStagedRow)
						.where(
							and(
								eq(importStagedRow.organizationId, job.organizationId),
								eq(importStagedRow.batchId, job.batchId),
								inArray(
									importStagedRow.id,
									review.importRows.map((value) => value.row.id),
								),
							),
						);
					return { committedRows: review.importRows.length, targets };
				},
			),
		);
		return {
			...result,
			failedRows: 0,
			heldRows: 0,
			errors: [],
			summary: await getCommitSummary(job),
		};
	}
	const finalAttempt = options.finalAttempt ?? true;
	const rows = await db
		.select()
		.from(importStagedRow)
		.where(
			and(
				eq(importStagedRow.batchId, job.batchId),
				eq(importStagedRow.organizationId, job.organizationId),
				eq(importStagedRow.entityType, job.entityType),
				eq(importStagedRow.rowStatus, "accepted"),
			),
		)
		// Deterministic staging order: the order rows append to an employee's history.
		.orderBy(asc(importStagedRow.createdAt), asc(importStagedRow.id));
	let committedRows = 0;
	let heldRows = 0;
	const errors: CommitRowError[] = [];
	const blockOptions = { finalAttempt };
	const provider =
		job.entityType === "work_period" && rows.length > 0 ? await getBatchProvider(job) : null;

	for (const row of rows) {
		if (row.rowStatus !== "accepted") continue;

		try {
			const outcome = provider
				? provider === "csv"
					? await commitCsvWorkRow(row.id, job)
					: await commitReviewedWorkRow(row.id, job, provider)
				: await db.transaction(async (tx): Promise<CommitRowOutcome> => {
						if (MANUAL_DEPENDENCY_SETUP_ENTITIES.has(job.entityType)) {
							await acquireExclusiveOrganizationConfigurationGuard(tx, job.organizationId);
						} else if (job.entityType === "absence") {
							await acquireOrganizationConfigurationGuard(tx, job.organizationId);
						}
						const claimedRow = await claimRow(tx as CommitDb, row.id, job);
						if (!claimedRow) return { status: "skipped" };

						switch (job.entityType) {
							case "absence":
								return commitAbsence(tx as CommitDb, claimedRow, job, blockOptions);
							case "team":
								await commitTeam(tx as CommitDb, claimedRow, job);
								return { status: "committed" };
							case "service":
							case "work_category":
								await commitWorkCategory(tx as CommitDb, claimedRow, job);
								return { status: "committed" };
							case "holiday":
								return commitHoliday(tx as CommitDb, claimedRow, job, blockOptions);
							case "surcharge":
								await commitSurcharge(tx as CommitDb, claimedRow, job);
								return { status: "committed" };
							case "customer": {
								const outcome = await commitCustomerRow(tx, claimedRow, job);
								if (outcome.kind === "held") {
									return markHeld(tx as CommitDb, claimedRow.id, job, outcome.hold);
								}
								await markCommitted(
									tx as CommitDb,
									claimedRow.id,
									job,
									"customer",
									outcome.customerId,
								);
								return { status: "committed" };
							}
							case "target_hours":
							case "work_policy":
							case "holiday_quota":
							case "employee":
							case "absence_category": {
								const message = mappingRequiredMessage(job.entityType);
								return blockRow(tx as CommitDb, claimedRow.id, job, message, blockOptions);
							}
							default:
								throw new Error(`Unsupported import review commit entity type: ${job.entityType}`);
						}
					});
			if (outcome.status === "skipped") continue;
			if (outcome.status === "held") {
				heldRows++;
				errors.push({ rowId: row.id, message: outcome.message });
				continue;
			}
			if (outcome.status === "blocked") {
				errors.push({ rowId: row.id, message: outcome.message });
				continue;
			}
			committedRows++;
		} catch (error) {
			const stillOwned = finalAttempt
				? await markCommitFailed(row.id, job, error)
				: (await getPersistedRowStatus(row.id, job)) === "accepted";
			if (!stillOwned) continue;
			errors.push({
				rowId: row.id,
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return {
		committedRows,
		failedRows: errors.length - heldRows,
		heldRows,
		errors,
		summary: await getCommitSummary(job, provider === "csv"),
	};
}
