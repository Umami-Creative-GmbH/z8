"use server";

import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	lte,
	or,
	sql,
} from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import {
	absenceCategory,
	absenceEntry,
	employee,
	employeeManagers,
	team,
	timeRecord,
	timeRecordAbsence,
} from "@/db/schema";
import {
	getAbsenceDays,
	loadWorkingDaysForEmployees,
} from "@/lib/absences/absence-days-resolver";
import {
	loadEngagementKindsOfStints,
	loadEngagementKindsOnDays,
} from "@/lib/absences/absence-engagement";
import {
	absenceEngagementRefusal,
	ENGAGEMENT_CATEGORY_REFUSAL_MESSAGES,
} from "@/lib/absences/category-rules";
import { dateRangesOverlap } from "@/lib/absences/date-utils";
import { DEPUTY_REFUSAL_MESSAGES } from "@/lib/absences/deputy";
import {
	loadDeputyDisplays,
	loadDeputyViewer,
} from "@/lib/absences/deputy-display-store";
import {
	findDeputyMissingAbsenceIds,
	loadAbsentEmployeeTodays,
} from "@/lib/absences/deputy-missing-store";
import { notifyAbsenceDeputies } from "@/lib/absences/deputy-notifier";
import {
	checkDeputyNaming,
	recordDeputyChange,
} from "@/lib/absences/deputy-store";
import {
	normalizeAbsenceDurationInput,
	toAbsenceEntryDurationFields,
} from "@/lib/absences/duration";
import {
	assertHistoricalVacationNotOverlapping,
	historicalVacationRefusalOf,
} from "@/lib/absences/historical-vacation";
import {
	adjustVacationAbsencesForSickness,
	getBlockingOverlapMessage,
} from "@/lib/absences/sick-vacation-override";
import type { AbsenceWithCategory } from "@/lib/absences/types";
import { loadBalanceViewer } from "@/lib/absences/severe-disability/additional-leave-visibility";
import { balanceView } from "@/lib/absences/severe-disability/balance-view";
import { loadVacationBalances } from "@/lib/absences/vacation-balance-store";
import { withVacationReconciliation } from "@/lib/absences/vacation-reconciliation";
import { AuditTrail } from "@/lib/audit-trail";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import {
	type Instant,
	parseInstant,
	systemClock,
} from "@/lib/datetime/temporal-core";
import type { ServerActionResult } from "@/lib/effect/result";
import { createLogger } from "@/lib/logger";
import { resolvePersonnelFileAccess } from "@/lib/personnel-file/access-store";
import { countSickNotesForAbsences } from "@/lib/personnel-file/sick-note-store";
import {
	type AbsenceWithSickNotes,
	createAbsenceWithStagedSickNotes,
	type StagedSickNoteInput,
} from "@/lib/personnel-file/sick-note-upload";
import { addCalendarSyncJob } from "@/lib/queue";
import { monthClosedActionResult } from "@/lib/time-tracking/closed-months/refusal-message";
import { assertAbsenceDaysOpen } from "@/lib/time-tracking/closed-months/store";
import { sendBackChangedPeriodSubmissions } from "@/lib/time-tracking/period-submissions/submission-send-back";
import { acquireOrganizationConfigurationGuard } from "@/lib/time-tracking/work-transaction";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isCanonicalUuid } from "@/lib/validations/canonical-uuid";
import {
	buildCanonicalAbsenceRecordValues,
	buildInaccessibleTeamAbsenceListResult,
	buildManagerAbsenceRowAbsences,
	clampManagerAbsencePage,
	isManagerAbsenceMetricSort,
	type ManagerAbsenceListInput,
	managerAbsenceAdvisoryLockKey,
	normalizeManagerAbsenceListParams,
	validateManagerAbsenceSickDetail,
	validateRecordAbsenceDateRange,
} from "./manager-absence-action-helpers";
import { calculateManagerAbsenceMetrics } from "./manager-absence-metrics";
import {
	canActorManageTarget,
	canUseManagerAbsencePage,
} from "./manager-absence-permissions";
import type {
	ManagerAbsenceActor,
	ManagerAbsenceCalendarResult,
	ManagerAbsenceEmployeeRow,
	ManagerAbsenceListResult,
	ManagerAbsenceSortDirection,
	ManagerAbsenceSortKey,
	ManagerAbsenceTeamOption,
	RecordAbsenceForEmployeeInput,
} from "./manager-absence-types";

const logger = createLogger("ManagerAbsenceActions");
const ACCESS_ERROR = "Employee not found or not accessible";

type ActorEmployee = typeof employee.$inferSelect & {
	user: { name: string; email: string };
};

type ListedEmployee = Pick<
	typeof employee.$inferSelect,
	| "id"
	| "userId"
	| "employeeNumber"
	| "position"
	| "role"
	| "organizationId"
	| "isActive"
	| "engagementKind"
> & {
	userName: string;
	userEmail: string;
	userImage: string | null;
	teamId: string | null;
	teamName: string | null;
};

type TargetEmployee = typeof employee.$inferSelect & {
	user: { name: string; email: string };
};

export async function getManagerAbsenceEmployees(
	params: ManagerAbsenceListInput,
): Promise<ServerActionResult<ManagerAbsenceListResult>> {
	try {
		const actorResult = await resolveActor();
		if (!actorResult.success) return actorResult;

		const actor = actorResult.data;
		const normalized = normalizeManagerAbsenceListParams(params);
		const search = normalized.search ? `%${normalized.search}%` : null;
		const baseConditions = [
			eq(employee.organizationId, actor.organizationId),
			eq(employee.isActive, true),
		];

		if (search) {
			baseConditions.push(
				or(
					ilike(employee.employeeNumber, search),
					ilike(user.name, search),
					ilike(user.email, search),
				)!,
			);
		}
		if (normalized.teamId) {
			baseConditions.push(eq(employee.teamId, normalized.teamId));
		}

		const teams = await selectVisibleTeams(actor);
		const accessibleTeamIds = new Set(teams.map((teamOption) => teamOption.id));
		if (normalized.teamId && !accessibleTeamIds.has(normalized.teamId)) {
			return {
				success: true,
				data: buildInaccessibleTeamAbsenceListResult(normalized, teams),
			};
		}

		const totalRows =
			actor.role === "manager"
				? await db
						.select({ value: count() })
						.from(employee)
						.innerJoin(user, eq(employee.userId, user.id))
						.innerJoin(
							employeeManagers,
							eq(employeeManagers.employeeId, employee.id),
						)
						.where(
							and(...baseConditions, eq(employeeManagers.managerId, actor.id)),
						)
				: await db
						.select({ value: count() })
						.from(employee)
						.innerJoin(user, eq(employee.userId, user.id))
						.where(and(...baseConditions));
		const total = totalRows[0]?.value ?? 0;
		const pageCount = Math.ceil(total / normalized.pageSize);
		const effectivePage = clampManagerAbsencePage({
			requestedPage: normalized.page,
			pageSize: normalized.pageSize,
			total,
		});
		const offset = (effectivePage - 1) * normalized.pageSize;

		const rowsWithMetrics = isManagerAbsenceMetricSort(normalized.sort)
			? await selectMetricSortedRows({
					baseConditions,
					managerId: actor.role === "manager" ? actor.id : undefined,
					viewerUserId: actor.userId,
					year: normalized.year,
					organizationId: actor.organizationId,
					sort: normalized.sort,
					direction: normalized.direction,
					offset,
					pageSize: normalized.pageSize,
				})
			: await selectNonMetricSortedRows({
					baseConditions,
					managerId: actor.role === "manager" ? actor.id : undefined,
					viewerUserId: actor.userId,
					year: normalized.year,
					organizationId: actor.organizationId,
					sort: normalized.sort,
					direction: normalized.direction,
					offset,
					pageSize: normalized.pageSize,
				});

		return {
			success: true,
			data: {
				rows: rowsWithMetrics,
				teams,
				total,
				page: effectivePage,
				pageSize: normalized.pageSize,
				year: normalized.year,
				teamId: normalized.teamId,
				sort: normalized.sort,
				direction: normalized.direction,
				pageCount,
			},
		};
	} catch (error) {
		logger.error({ error }, "Failed to list manager absence employees");
		return {
			success: false,
			error: "Failed to load employees",
			code: "UNKNOWN_ERROR",
		};
	}
}

export async function getManagerAbsenceCalendar(params: {
	year?: number;
	teamId?: string | null;
	/**
	 * Only the absences this employee covers as deputy that have not ended at
	 * `at` (ISO instant), on each absent employee's day: what a departure at
	 * `at` clears (#1014, the offboarding checklist's link).
	 */
	deputyCover?: { deputyEmployeeId: string; at: string };
}): Promise<ServerActionResult<ManagerAbsenceCalendarResult>> {
	try {
		const actorResult = await resolveActor();
		if (!actorResult.success) return actorResult;

		const actor = actorResult.data;
		const normalized = normalizeManagerAbsenceListParams({
			year: params.year,
			teamId: params.teamId ?? null,
		});
		const teams = await selectVisibleTeams(actor);
		const accessibleTeamIds = new Set(teams.map((teamOption) => teamOption.id));

		if (normalized.teamId && !accessibleTeamIds.has(normalized.teamId)) {
			return {
				success: true,
				data: { year: normalized.year, teamId: null, entries: [] },
			};
		}

		const yearStart = `${normalized.year}-01-01`;
		const yearEnd = `${normalized.year}-12-31`;
		const employeeConditions = [
			eq(employee.organizationId, actor.organizationId),
			eq(employee.isActive, true),
		];

		if (normalized.teamId) {
			employeeConditions.push(eq(employee.teamId, normalized.teamId));
		}

		const selectedFields = {
			id: absenceEntry.id,
			employeeId: absenceEntry.employeeId,
			employeeName: user.name,
			startDate: absenceEntry.startDate,
			startPeriod: absenceEntry.startPeriod,
			endDate: absenceEntry.endDate,
			endPeriod: absenceEntry.endPeriod,
			status: absenceEntry.status,
			categoryName: absenceCategory.name,
			categoryType: absenceCategory.type,
			categoryColor: absenceCategory.color,
			deputyEmployeeId: absenceEntry.deputyEmployeeId,
			deputyRequired: absenceCategory.deputyRequired,
		};
		const absenceConditions = [
			eq(absenceEntry.organizationId, actor.organizationId),
			eq(absenceCategory.organizationId, actor.organizationId),
			...employeeConditions,
			lte(absenceEntry.startDate, yearEnd),
			gte(absenceEntry.endDate, yearStart),
			or(
				eq(absenceEntry.status, "approved"),
				eq(absenceEntry.status, "pending"),
			)!,
		];
		const deputyCover = parseDeputyCover(params.deputyCover);
		if (params.deputyCover && !deputyCover) {
			return {
				success: false,
				error: "Invalid deputy filter",
				code: "ValidationError",
			};
		}
		if (deputyCover) {
			absenceConditions.push(
				eq(absenceEntry.deputyEmployeeId, deputyCover.deputyEmployeeId),
			);
		}

		const listedRows =
			actor.role === "manager"
				? await db
						.select(selectedFields)
						.from(absenceEntry)
						.innerJoin(employee, eq(absenceEntry.employeeId, employee.id))
						.innerJoin(user, eq(employee.userId, user.id))
						.innerJoin(
							absenceCategory,
							eq(absenceEntry.categoryId, absenceCategory.id),
						)
						.innerJoin(
							employeeManagers,
							eq(employeeManagers.employeeId, employee.id),
						)
						.where(
							and(
								...absenceConditions,
								eq(employeeManagers.managerId, actor.id),
							),
						)
						.orderBy(asc(absenceEntry.startDate), asc(user.name))
				: await db
						.select(selectedFields)
						.from(absenceEntry)
						.innerJoin(employee, eq(absenceEntry.employeeId, employee.id))
						.innerJoin(user, eq(employee.userId, user.id))
						.innerJoin(
							absenceCategory,
							eq(absenceEntry.categoryId, absenceCategory.id),
						)
						.where(and(...absenceConditions))
						.orderBy(asc(absenceEntry.startDate), asc(user.name));
		const rows = deputyCover
			? await notEndedAt(listedRows, actor.organizationId, deputyCover.at)
			: listedRows;

		const [sickNotes, deputyMissing, { deputies, todays }] = await Promise.all([
			// Only that sick notes exist (#982, ADR 0002); opening them is not offered here.
			countSickNotesForAbsences(db, {
				organizationId: actor.organizationId,
				absenceIds: rows
					.filter((row) => row.categoryType === "sick")
					.map((row) => row.id),
				access: null,
			}),
			findDeputyMissingAbsenceIds(db, {
				organizationId: actor.organizationId,
				at: systemClock.nowInstant(),
				absences: rows,
			}),
			// Every listed absence is one the actor manages; its deputy can change
			// until it has ended on the absent employee's own day (#1012).
			loadCalendarDeputies(actor, rows),
		]);

		return {
			success: true,
			data: {
				year: normalized.year,
				teamId: normalized.teamId,
				entries: rows.map((row) => ({
					...(sickNotes.has(row.id)
						? { sickNoteCount: sickNotes.get(row.id)?.count }
						: {}),
					...(deputyMissing.has(row.id)
						? { deputyMissing: true as const }
						: {}),
					deputy: row.deputyEmployeeId
						? (deputies.get(row.deputyEmployeeId) ?? null)
						: null,
					canChangeDeputy:
						row.endDate >= (todays.get(row.employeeId) ?? row.endDate),
					deputyRequired: row.deputyRequired,
					id: row.id,
					employeeId: row.employeeId,
					employeeName: row.employeeName,
					startDate: row.startDate,
					startPeriod: row.startPeriod,
					endDate: row.endDate,
					endPeriod: row.endPeriod,
					status: row.status as "approved" | "pending",
					category: {
						name: row.categoryName,
						type: row.categoryType,
						color: row.categoryColor,
					},
				})),
			},
		};
	} catch (error) {
		logger.error({ error }, "Failed to load manager absence calendar");
		return {
			success: false,
			error: "Failed to load absence calendar",
			code: "UNKNOWN_ERROR",
		};
	}
}

export async function recordAbsenceForEmployee(
	input: RecordAbsenceForEmployeeInput,
): Promise<ServerActionResult<{ absenceId: string }>> {
	try {
		const actorResult = await resolveActor();
		if (!actorResult.success) return actorResult;

		const actor = actorResult.data;
		const normalizedInput = normalizeAbsenceDurationInput(input);
		const dateError = validateRecordAbsenceDateRange({
			categoryId: normalizedInput.categoryId,
			startDate: normalizedInput.startDate,
			startPeriod: normalizedInput.startPeriod,
			endDate: normalizedInput.endDate,
			endPeriod: normalizedInput.endPeriod,
			durationKind: input.durationKind,
			startTime: normalizedInput.startTime,
			endTime: normalizedInput.endTime,
		});
		if (dateError) {
			return { success: false, error: dateError, code: "ValidationError" };
		}

		const targetResult = await resolveAccessibleTarget(actor, input.employeeId);
		if (!targetResult.success) return targetResult;

		const target = targetResult.data;
		const category = await db.query.absenceCategory.findFirst({
			where: and(
				eq(absenceCategory.id, normalizedInput.categoryId),
				eq(absenceCategory.organizationId, actor.organizationId),
				eq(absenceCategory.isActive, true),
			),
		});

		if (!category) {
			return {
				success: false,
				error: "Invalid absence category",
				code: "NotFoundError",
			};
		}

		// An External Contractor records only unavailability; an employee never does (#1996).
		// Decided by the stints the absence's days fall in, not by the kind today.
		const engagementRefusal = absenceEngagementRefusal(
			await loadEngagementKindsOnDays(db, {
				organizationId: actor.organizationId,
				employeeId: target.id,
				startDate: normalizedInput.startDate,
				endDate: normalizedInput.endDate,
			}),
			category.type,
		);
		if (engagementRefusal) {
			return {
				success: false,
				error: ENGAGEMENT_CATEGORY_REFUSAL_MESSAGES[engagementRefusal],
				code: "ValidationError",
				refusal: engagementRefusal,
			};
		}

		const sickDetailError = validateManagerAbsenceSickDetail({
			categoryType: category.type,
			sickDetail: input.sickDetail,
		});
		if (sickDetailError) {
			return {
				success: false,
				error: sickDetailError,
				code: "ValidationError",
			};
		}

		const deputyEmployeeId = input.deputyEmployeeId || null;
		const deputyRefusal = await checkDeputyNaming(db, {
			organizationId: actor.organizationId,
			absentEmployeeId: target.id,
			deputyEmployeeId,
			deputyRequired: category.deputyRequired,
		});
		if (deputyRefusal) {
			return {
				success: false,
				error: DEPUTY_REFUSAL_MESSAGES[deputyRefusal],
				code: "ValidationError",
				refusal: deputyRefusal,
			};
		}

		const audit = new AuditTrail();
		const transactionResult = await db.transaction(async (tx) => {
			const createManagerAbsenceRecords = async () => {
				await tx.execute(
					sql`select pg_advisory_xact_lock(hashtext(${managerAbsenceAdvisoryLockKey(target.id)}))`,
				);
				// Refused before any write when its days touch a closed month (#762).
				await assertAbsenceDaysOpen(tx, {
					organizationId: actor.organizationId,
					employeeId: target.id,
					days: [
						{
							startDate: normalizedInput.startDate,
							endDate: normalizedInput.endDate,
						},
					],
				});

				await assertHistoricalVacationNotOverlapping(tx, {
					organizationId: actor.organizationId,
					employeeId: target.id,
					categoryId: normalizedInput.categoryId,
					startDate: normalizedInput.startDate,
					endDate: normalizedInput.endDate,
				});
				const existingAbsences = await tx.query.absenceEntry.findMany({
					where: and(
						eq(absenceEntry.employeeId, target.id),
						eq(absenceEntry.organizationId, actor.organizationId),
						or(
							eq(absenceEntry.status, "pending"),
							eq(absenceEntry.status, "approved"),
						),
					),
					with: { category: true },
				});

				for (const absence of existingAbsences) {
					if (
						!dateRangesOverlap(
							normalizedInput.startDate,
							normalizedInput.endDate,
							absence.startDate,
							absence.endDate,
						)
					) {
						continue;
					}

					const overlapMessage = getBlockingOverlapMessage({
						newCategoryType: category.type,
						newStartPeriod: normalizedInput.startPeriod,
						newEndPeriod: normalizedInput.endPeriod,
						existingStartPeriod: absence.startPeriod,
						existingEndPeriod: absence.endPeriod,
						existingStatus: absence.status,
						existingCountsAgainstVacation:
							absence.category.countsAgainstVacation,
					});

					if (overlapMessage) {
						return { success: false as const, error: overlapMessage };
					}
				}

				const vacationOverrideSummary =
					category.type === "sick" &&
					normalizedInput.startPeriod === "full_day" &&
					normalizedInput.endPeriod === "full_day"
						? await adjustVacationAbsencesForSickness({
								tx,
								organizationId: actor.organizationId,
								employeeId: target.id,
								sickStartDate: normalizedInput.startDate,
								sickEndDate: normalizedInput.endDate,
								updatedBy: actor.userId,
							})
						: {
								updatedAbsenceIds: [],
								createdAbsenceIds: [],
								deletedAbsenceIds: [],
							};

				const entryDuration = toAbsenceEntryDurationFields(normalizedInput);
				const [absence] = await tx
					.insert(absenceEntry)
					.values({
						employeeId: target.id,
						organizationId: actor.organizationId,
						categoryId: normalizedInput.categoryId,
						startDate: entryDuration.startDate,
						startPeriod: entryDuration.startPeriod,
						endDate: entryDuration.endDate,
						endPeriod: entryDuration.endPeriod,
						notes: normalizedInput.notes,
						sickDetail: input.sickDetail ?? null,
						deputyEmployeeId,
						deputyAssignedAt: deputyEmployeeId ? currentTimestamp() : null,
						status: "approved",
						approvedBy: actor.id,
						approvedAt: currentTimestamp(),
					})
					.returning({ id: absenceEntry.id });
				// A recorded absence in a submitted period sends it back to the employee (#1062).
				await sendBackChangedPeriodSubmissions(tx, {
					organizationId: actor.organizationId,
					employeeId: target.id,
					causedByUserId: actor.userId,
					days: [
						{
							startDate: normalizedInput.startDate,
							endDate: normalizedInput.endDate,
						},
					],
				});
				if (deputyEmployeeId) {
					await recordDeputyChange(audit, tx, {
						organizationId: actor.organizationId,
						absenceId: absence.id,
						absentEmployeeId: target.id,
						actorUserId: actor.userId,
						from: null,
						to: deputyEmployeeId,
					});
				}

				const canonicalValues = buildCanonicalAbsenceRecordValues({
					organizationId: actor.organizationId,
					employeeId: target.id,
					categoryId: normalizedInput.categoryId,
					startDate: normalizedInput.startDate,
					startPeriod: normalizedInput.startPeriod,
					endDate: normalizedInput.endDate,
					endPeriod: normalizedInput.endPeriod,
					durationKind: input.durationKind,
					startTime: normalizedInput.startTime,
					endTime: normalizedInput.endTime,
					countsAgainstVacation: category.countsAgainstVacation,
					createdBy: actor.userId,
				});

				const [canonicalRecord] = await tx
					.insert(timeRecord)
					.values(canonicalValues.timeRecord)
					.returning({ id: timeRecord.id });

				await tx.insert(timeRecordAbsence).values({
					...canonicalValues.timeRecordAbsence,
					recordId: canonicalRecord.id,
				});

				await tx
					.update(absenceEntry)
					.set({ canonicalRecordId: canonicalRecord.id })
					.where(
						and(
							eq(absenceEntry.id, absence.id),
							eq(absenceEntry.organizationId, actor.organizationId),
						),
					);

				return {
					success: true as const,
					absenceId: absence.id,
					vacationOverrideSummary,
				};
			};
			if (input.historicalReconciliation)
				return withVacationReconciliation(
					tx,
					{
						organizationId: actor.organizationId,
						actorUserId: actor.userId,
						proof: input.historicalReconciliation,
						expectedManual: input,
					},
					createManagerAbsenceRecords,
				);
			await acquireOrganizationConfigurationGuard(tx, actor.organizationId);
			return createManagerAbsenceRecords();
		});

		if (!transactionResult.success) {
			return {
				success: false,
				error: transactionResult.error,
				code: "ConflictError",
			};
		}
		audit.forwardCommitted();
		await notifyAbsenceDeputies(db, {
			organizationId: actor.organizationId,
			events: [
				{ kind: "approved", absenceId: transactionResult.absenceId },
				{
					kind: "vacation_override",
					summary: transactionResult.vacationOverrideSummary,
				},
			],
		});

		void addCalendarSyncJob({
			absenceId: transactionResult.absenceId,
			employeeId: target.id,
			organizationId: actor.organizationId,
			action: "create",
		}).catch((error) =>
			logger.error(
				{ error, absenceId: transactionResult.absenceId },
				"Failed to queue calendar sync",
			),
		);

		for (const absenceId of transactionResult.vacationOverrideSummary
			.updatedAbsenceIds) {
			void addCalendarSyncJob({
				absenceId,
				employeeId: target.id,
				organizationId: actor.organizationId,
				action: "update",
			}).catch((error) =>
				logger.error(
					{ error, absenceId },
					"Failed to queue calendar sync for adjusted vacation",
				),
			);
		}

		for (const absenceId of transactionResult.vacationOverrideSummary
			.createdAbsenceIds) {
			void addCalendarSyncJob({
				absenceId,
				employeeId: target.id,
				organizationId: actor.organizationId,
				action: "create",
			}).catch((error) =>
				logger.error(
					{ error, absenceId },
					"Failed to queue calendar sync for adjusted vacation",
				),
			);
		}

		for (const absenceId of transactionResult.vacationOverrideSummary
			.deletedAbsenceIds) {
			void addCalendarSyncJob({
				absenceId,
				employeeId: target.id,
				organizationId: actor.organizationId,
				action: "delete",
			}).catch((error) =>
				logger.error(
					{ error, absenceId },
					"Failed to queue calendar sync for adjusted vacation",
				),
			);
		}

		void notifyEmployeeOfManagerRecordedAbsence({
			absenceId: transactionResult.absenceId,
			actor,
			target,
			categoryName: category.name,
			input: { ...input, ...normalizedInput, durationKind: input.durationKind },
		});

		return { success: true, data: { absenceId: transactionResult.absenceId } };
	} catch (error) {
		const closed = await monthClosedActionResult(error);
		if (closed) return closed;
		const historical = historicalVacationRefusalOf(error);
		if (historical)
			return {
				success: false,
				error: historical.message,
				code: "ConflictError",
			};
		logger.error({ error }, "Failed to record absence for employee");
		return {
			success: false,
			error: "Failed to record absence",
			code: "UNKNOWN_ERROR",
		};
	}
}

/**
 * Records an absence for an employee with sick notes staged in the recording
 * dialog (#984, Personnel File ADR 0002). The absence is recorded exactly as
 * without notes; only then is each staged upload attached on the recorder's
 * authority, granted for this absence alone: a shared sick note the employee
 * sees, which a recorder who does not manage the employee's sick notes cannot
 * open afterwards. This is the only way a manager uploads a sick note. See
 * `createAbsenceWithStagedSickNotes` for what becomes of the uploads.
 */
export async function recordAbsenceWithSickNotes(
	input: RecordAbsenceForEmployeeInput,
	stagedSickNotes: readonly StagedSickNoteInput[],
): Promise<ServerActionResult<AbsenceWithSickNotes>> {
	const { getRequestSession } = await import("@/lib/auth/request-session");
	const session = await getRequestSession();
	return createAbsenceWithStagedSickNotes(db, {
		userId: session?.user?.id ?? null,
		stagedSickNotes,
		create: () => recordAbsenceForEmployee(input),
		attacher: async () => {
			const actorResult = await resolveActor();
			if (!actorResult.success) return null;
			const actor = actorResult.data;
			const access = await resolvePersonnelFileAccess(db, {
				userId: actor.userId,
				organizationId: actor.organizationId,
			});
			return access
				? {
						authority: "recorder",
						access,
						employeeId: input.employeeId,
						uploaderName: actor.name,
					}
				: null;
		},
	});
}

function parseDeputyCover(
	input: { deputyEmployeeId: string; at: string } | undefined,
): { deputyEmployeeId: string; at: Instant } | null {
	if (!input || !isCanonicalUuid(input.deputyEmployeeId)) return null;
	try {
		return {
			deputyEmployeeId: input.deputyEmployeeId,
			at: parseInstant(input.at),
		};
	} catch {
		return null;
	}
}

/** The absences not ended at the instant, on each absent employee's own day. */
async function notEndedAt<T extends { employeeId: string; endDate: string }>(
	rows: T[],
	organizationId: string,
	at: Instant,
): Promise<T[]> {
	const todays = await loadAbsentEmployeeTodays(db, {
		organizationId,
		employeeIds: rows.map((row) => row.employeeId),
		at,
	});
	return rows.filter(
		(row) => row.endDate >= (todays.get(row.employeeId) ?? row.endDate),
	);
}

/** The deputies the actor sees on the calendar, and each absent employee's date today (#1012). */
async function loadCalendarDeputies(
	actor: ManagerAbsenceActor,
	absences: ReadonlyArray<{
		employeeId: string;
		deputyEmployeeId: string | null;
	}>,
) {
	const viewer = await loadDeputyViewer(db, {
		organizationId: actor.organizationId,
		userId: actor.userId,
	});
	const [deputies, todays] = await Promise.all([
		loadDeputyDisplays(db, {
			organizationId: actor.organizationId,
			viewer,
			deputyEmployeeIds: absences.flatMap((row) =>
				row.deputyEmployeeId ? [row.deputyEmployeeId] : [],
			),
		}),
		loadAbsentEmployeeTodays(db, {
			organizationId: actor.organizationId,
			employeeIds: absences.map((row) => row.employeeId),
			at: systemClock.nowInstant(),
		}),
	]);
	return { deputies, todays };
}

async function resolveActor(): Promise<
	ServerActionResult<ManagerAbsenceActor>
> {
	const { getRequestSession } = await import("@/lib/auth/request-session");
	const session = await getRequestSession();
	const activeOrganizationId = session?.session.activeOrganizationId;

	if (!session?.user || !activeOrganizationId) {
		return {
			success: false,
			error: "Authentication required",
			code: "AuthenticationError",
		};
	}

	const actor = (await db.query.employee.findFirst({
		where: and(
			eq(employee.userId, session.user.id),
			eq(employee.organizationId, activeOrganizationId),
			eq(employee.isActive, true),
		),
		with: { user: true },
	})) as ActorEmployee | undefined;

	if (!actor) {
		return {
			success: false,
			error: "Employee profile not found",
			code: "NotFoundError",
		};
	}

	if (!canUseManagerAbsencePage(actor.role)) {
		return {
			success: false,
			error: "Not authorized",
			code: "AuthorizationError",
		};
	}

	return {
		success: true,
		data: {
			id: actor.id,
			userId: actor.userId,
			organizationId: actor.organizationId,
			role: actor.role,
			name: actor.user.name,
		},
	};
}

async function selectVisibleEmployees(
	baseConditions: NonNullable<Parameters<typeof and>[number]>[],
	options: {
		managerId?: string;
		sort?: Extract<ManagerAbsenceSortKey, "employee" | "team">;
		direction?: ManagerAbsenceSortDirection;
		limit?: number;
		offset?: number;
	} = {},
): Promise<ListedEmployee[]> {
	const selectedFields = {
		id: employee.id,
		userId: employee.userId,
		employeeNumber: employee.employeeNumber,
		position: employee.position,
		role: employee.role,
		organizationId: employee.organizationId,
		isActive: employee.isActive,
		engagementKind: employee.engagementKind,
		userName: user.name,
		userEmail: user.email,
		userImage: user.image,
		teamId: employee.teamId,
		teamName: team.name,
	};

	const query = db
		.select(selectedFields)
		.from(employee)
		.innerJoin(user, eq(employee.userId, user.id))
		.leftJoin(
			team,
			and(
				eq(employee.teamId, team.id),
				eq(team.organizationId, employee.organizationId),
			),
		);

	const orderBy = buildNonMetricEmployeeOrderBy(
		options.sort ?? "employee",
		options.direction ?? "asc",
	);

	if (options.managerId) {
		const managerQuery = query
			.innerJoin(employeeManagers, eq(employeeManagers.employeeId, employee.id))
			.where(
				and(
					...baseConditions,
					eq(employeeManagers.managerId, options.managerId),
				),
			)
			.orderBy(...orderBy);

		if (options.limit !== undefined && options.offset !== undefined) {
			return await managerQuery.limit(options.limit).offset(options.offset);
		}

		return await managerQuery;
	}

	const organizationQuery = query
		.where(and(...baseConditions))
		.orderBy(...orderBy);
	if (options.limit !== undefined && options.offset !== undefined) {
		return await organizationQuery.limit(options.limit).offset(options.offset);
	}

	return await organizationQuery;
}

async function selectMetricSortedRows(params: {
	baseConditions: NonNullable<Parameters<typeof and>[number]>[];
	managerId?: string;
	viewerUserId: string;
	year: number;
	organizationId: string;
	sort: ManagerAbsenceSortKey;
	direction: ManagerAbsenceSortDirection;
	offset: number;
	pageSize: number;
}): Promise<ManagerAbsenceEmployeeRow[]> {
	const allRows = await selectVisibleEmployees(params.baseConditions, {
		managerId: params.managerId,
	});
	const allRowsWithMetrics = await addMetricsToRows(
		allRows,
		params.year,
		params.organizationId,
		params.viewerUserId,
		params.managerId === undefined,
	);
	const sortedRows = sortManagerAbsenceRows(
		allRowsWithMetrics,
		params.sort,
		params.direction,
	);

	return sortedRows.slice(params.offset, params.offset + params.pageSize);
}

async function selectNonMetricSortedRows(params: {
	baseConditions: NonNullable<Parameters<typeof and>[number]>[];
	managerId?: string;
	viewerUserId: string;
	year: number;
	organizationId: string;
	sort: Extract<ManagerAbsenceSortKey, "employee" | "team">;
	direction: ManagerAbsenceSortDirection;
	offset: number;
	pageSize: number;
}): Promise<ManagerAbsenceEmployeeRow[]> {
	const pageRows = await selectVisibleEmployees(params.baseConditions, {
		managerId: params.managerId,
		sort: params.sort,
		direction: params.direction,
		limit: params.pageSize,
		offset: params.offset,
	});

	return await addMetricsToRows(
		pageRows,
		params.year,
		params.organizationId,
		params.viewerUserId,
		params.managerId === undefined,
	);
}

function buildNonMetricEmployeeOrderBy(
	sort: Extract<ManagerAbsenceSortKey, "employee" | "team">,
	direction: ManagerAbsenceSortDirection,
) {
	if (sort === "team") {
		const teamSortValue = sql<string>`coalesce(${team.name}, ${employee.position}, '')`;

		return [
			direction === "desc" ? desc(teamSortValue) : asc(teamSortValue),
			asc(user.name),
		];
	}

	return [
		direction === "desc" ? desc(user.name) : asc(user.name),
		asc(employee.employeeNumber),
	];
}

async function selectVisibleTeams(
	actor: ManagerAbsenceActor,
): Promise<ManagerAbsenceTeamOption[]> {
	const selectedFields = {
		id: team.id,
		name: team.name,
	};

	if (actor.role === "manager") {
		return await db
			.selectDistinct(selectedFields)
			.from(team)
			.innerJoin(employee, eq(employee.teamId, team.id))
			.innerJoin(employeeManagers, eq(employeeManagers.employeeId, employee.id))
			.where(
				and(
					eq(team.organizationId, actor.organizationId),
					eq(employee.organizationId, actor.organizationId),
					eq(employee.isActive, true),
					eq(employeeManagers.managerId, actor.id),
				),
			)
			.orderBy(asc(team.name));
	}

	return await db
		.select(selectedFields)
		.from(team)
		.where(eq(team.organizationId, actor.organizationId))
		.orderBy(asc(team.name));
}

async function addMetricsToRows(
	rows: ListedEmployee[],
	year: number,
	organizationId: string,
	viewerUserId: string,
	/** An admin's organization-wide view: HR, who sees the HR-only allowance notes (#2137). */
	hrNotes: boolean,
): Promise<ManagerAbsenceEmployeeRow[]> {
	if (rows.length === 0) {
		return [];
	}

	const employeeIds = rows.map((row) => row.id);
	const yearStart = `${year}-01-01`;
	const yearEnd = `${year}-12-31`;
	// Totals only, unless the viewer is the employee or holds the permission (#2139).
	const seesComponents = await loadBalanceViewer(db, {
		organizationId,
		viewerUserId,
		employeeIds,
	});
	const [{ balances, configurations }, absences, workingDaysByEmployeeId, kindsOfStints] =
		await Promise.all([
			// The same vacation balances as every other page (#1111).
			loadVacationBalances(db, {
				organizationId,
				employeeIds,
				year,
				timezone: await loadOrganizationTimezone(db, organizationId),
				hrNotes,
			}),
			db.query.absenceEntry.findMany({
				where: and(
					eq(absenceEntry.organizationId, organizationId),
					inArray(absenceEntry.employeeId, employeeIds),
					lte(absenceEntry.startDate, yearEnd),
					gte(absenceEntry.endDate, yearStart),
				),
				with: { category: true },
			}),
			loadWorkingDaysForEmployees(db, {
				organizationId,
				employeeIds,
				startDate: yearStart,
				endDate: yearEnd,
			}),
			loadEngagementKindsOfStints(db, { organizationId, employeeIds }),
		]);

	const absencesByEmployeeId = new Map<string, AbsenceWithCategory[]>();
	for (const absence of absences as AbsenceWithCategory[]) {
		const existing = absencesByEmployeeId.get(absence.employeeId) ?? [];
		existing.push(absence);
		absencesByEmployeeId.set(absence.employeeId, existing);
	}

	return rows.map((row) => {
		const balance = balances.get(row.id);
		const metrics = calculateManagerAbsenceMetrics({
			year,
			balance: balance
				? balanceView(balance, { seesComponents: seesComponents(row.id) })
				: undefined,
			configuration: configurations.get(row.id) ?? null,
			absences: absencesByEmployeeId.get(row.id) ?? [],
			isWorkingDay: workingDaysByEmployeeId.get(row.id),
		});

		return {
			id: row.id,
			userId: row.userId,
			name: row.userName,
			email: row.userEmail,
			image: row.userImage,
			employeeNumber: row.employeeNumber,
			position: row.position,
			role: row.role,
			teamName: row.teamName,
			engagementKinds: kindsOfStints.get(row.id) ?? [row.engagementKind],
			...metrics,
			absences: buildManagerAbsenceRowAbsences(
				absencesByEmployeeId.get(row.id) ?? [],
				year,
			),
		};
	});
}

function sortManagerAbsenceRows(
	rows: ManagerAbsenceEmployeeRow[],
	sort: ManagerAbsenceSortKey,
	direction: ManagerAbsenceSortDirection,
): ManagerAbsenceEmployeeRow[] {
	return rows.toSorted((a, b) =>
		compareManagerAbsenceRows(a, b, sort, direction),
	);
}

function compareManagerAbsenceRows(
	a: ManagerAbsenceEmployeeRow,
	b: ManagerAbsenceEmployeeRow,
	sort: ManagerAbsenceSortKey,
	direction: ManagerAbsenceSortDirection,
): number {
	const multiplier = direction === "desc" ? -1 : 1;
	const compared = compareManagerAbsenceRowValues(a, b, sort) * multiplier;

	if (compared !== 0) {
		return compared;
	}

	return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

function compareManagerAbsenceRowValues(
	a: ManagerAbsenceEmployeeRow,
	b: ManagerAbsenceEmployeeRow,
	sort: ManagerAbsenceSortKey,
): number {
	if (sort === "employee") {
		return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
	}

	if (sort === "team") {
		const teamA = a.teamName ?? a.position ?? "";
		const teamB = b.teamName ?? b.position ?? "";

		return teamA.localeCompare(teamB, undefined, { sensitivity: "base" });
	}

	const valueA = a[sort];
	const valueB = b[sort];
	if (valueA === null) return valueB === null ? 0 : 1;
	if (valueB === null) return -1;
	return valueA - valueB;
}

async function resolveAccessibleTarget(
	actor: ManagerAbsenceActor,
	employeeId: string,
): Promise<ServerActionResult<TargetEmployee>> {
	const target = (await db.query.employee.findFirst({
		where: and(
			eq(employee.id, employeeId),
			eq(employee.organizationId, actor.organizationId),
			eq(employee.isActive, true),
		),
		with: { user: true },
	})) as TargetEmployee | undefined;

	if (!target) {
		return { success: false, error: ACCESS_ERROR, code: "NotFoundError" };
	}

	const managerRows = await db.query.employeeManagers.findMany({
		where: eq(employeeManagers.employeeId, target.id),
		columns: { managerId: true },
	});

	const canAccess = canActorManageTarget({
		actor,
		target,
		managerIdsForTarget: managerRows.map((row) => row.managerId),
	});

	if (!canAccess) {
		return { success: false, error: ACCESS_ERROR, code: "NotFoundError" };
	}

	return { success: true, data: target };
}

async function notifyEmployeeOfManagerRecordedAbsence(params: {
	absenceId: string;
	actor: ManagerAbsenceActor;
	target: TargetEmployee;
	categoryName: string;
	input: RecordAbsenceForEmployeeInput;
}) {
	try {
		const { onAbsenceRecordedByManager } = await import(
			"@/lib/notifications/triggers"
		);
		const days = await getAbsenceDays(db, {
			organizationId: params.actor.organizationId,
			employeeId: params.target.id,
			absence: params.input,
		});

		await onAbsenceRecordedByManager({
			absenceId: params.absenceId,
			employeeUserId: params.target.userId,
			employeeName: params.target.user.name,
			organizationId: params.actor.organizationId,
			categoryName: params.categoryName,
			startDate: params.input.startDate,
			endDate: params.input.endDate,
			managerName: params.actor.name,
			days,
		});
	} catch (error) {
		logger.error(
			{ error, absenceId: params.absenceId },
			"Failed to notify employee about manager-recorded absence",
		);
	}
}
