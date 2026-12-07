import "server-only";

import { SpanStatusCode, trace } from "@opentelemetry/api";
import { and, eq, isNull, or } from "drizzle-orm";
import { Effect } from "effect";
import {
	absenceCategory,
	absenceEntry,
	employee,
	timeRecord,
	timeRecordAbsence,
} from "@/db/schema";
import {
	type AbsenceDayRange,
	countAbsenceDays,
	type IsWorkingDay,
	NO_WORKING_DAYS_MESSAGE,
	refusalForAbsenceDays,
} from "@/lib/absences/absence-days";
import { loadWorkingDays } from "@/lib/absences/absence-days-resolver";
import { dateRangesOverlap } from "@/lib/absences/date-utils";
import { loadEngagementKindsOnDays } from "@/lib/absences/absence-engagement";
import {
	absenceEngagementRefusal,
	ENGAGEMENT_CATEGORY_REFUSAL_MESSAGES,
} from "@/lib/absences/category-rules";
import { DEPUTY_REFUSAL_MESSAGES } from "@/lib/absences/deputy";
import { notifyAbsenceDeputies } from "@/lib/absences/deputy-notifier";
import { checkDeputyNaming, recordDeputyChange } from "@/lib/absences/deputy-store";
import {
	assertHistoricalVacationNotOverlapping,
	historicalVacationRefusalOf,
} from "@/lib/absences/historical-vacation";
import { type AuditTrail, withAuditTrail } from "@/lib/audit-trail";
import {
	type NormalizedAbsenceDurationInput,
	normalizeAbsenceDurationInput,
	toAbsenceEntryDurationFields,
	validateAbsenceDurationInput,
} from "@/lib/absences/duration";
import {
	adjustVacationAbsencesForSickness,
	getBlockingOverlapMessage,
	type VacationOverrideSummary,
} from "@/lib/absences/sick-vacation-override";
import type { AbsenceRequest } from "@/lib/absences/types";
import { findYearsExceedingBalance } from "@/lib/absences/vacation-year-balance-store";
import { captureAbsenceLegacyApprovalState } from "@/lib/approvals/domain-adapters/absence-legacy-state";
import {
	createLegacyApprovalWriteCoordinator,
	createObservedWorkflowReader,
} from "@/lib/approvals/domain-adapters/legacy-write-coordinator";
import type { ApprovalWorkflowTransactionContext } from "@/lib/approvals/domain-adapters/types";
import type { AbsenceRawCoverageInput } from "@/lib/approvals/evidence/absence-facts";
import { captureCanonicalAbsenceSubmissionEvidence } from "@/lib/approvals/evidence/absence-submission";
import {
	captureLegacyAbsenceSubmissionEvidence,
	type LegacyObservedMirror,
} from "@/lib/approvals/evidence/legacy-absence";
import { getPrimaryEligibleManagerIdForRequester } from "@/lib/approvals/policies/manager-eligibility-db";
import { absenceCategoryNeedsApproval } from "@/lib/approvals/route-rules";
import {
	type AbsenceApprovalWorkflowResult,
	type ApprovedAbsenceResult,
	createAbsenceApprovalWorkflow,
	finalizeAbsenceTerminalInTransaction,
	runAutoCompletedAbsenceMaintenance,
} from "@/lib/approvals/server/absence-approvals";
import {
	deleteCancelledTimeCorrectionsInTransaction,
	finalizeTimeCorrectionTerminalInTransaction,
} from "@/lib/approvals/server/time-correction-approvals";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
import { finalizeOrdinaryWorkPeriodTerminalFromWorkflowTransaction } from "@/lib/approvals/server/work-period-approvals";
import { pinApprovalWriteGate } from "@/lib/approvals/workflow/pinned-write-gate";
import { createProductionApprovalWorkflowRuntime } from "@/lib/approvals/workflow/runtime";
import {
	ApprovalWorkflowStartError,
	type StartApprovalWorkflowInput,
	startApprovalWorkflow,
} from "@/lib/approvals/workflow/start-workflow";
import { getAbility } from "@/lib/auth-helpers";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import { dateFromInstant, type Instant, systemClock } from "@/lib/datetime/temporal-core";
import {
	AbsenceDaysRefusedError,
	type AnyAppError,
	ConflictError,
	NotFoundError,
	ValidationError,
} from "@/lib/effect/errors";
import { runServerActionSafe, type ServerActionResult } from "@/lib/effect/result";
import { AuthService } from "@/lib/effect/services/auth.service";
import { DatabaseService, makeDatabaseService } from "@/lib/effect/services/database.service";
import {
	legacyDeliveryCycleId,
	recordLegacyDeliveryIntent,
} from "@/lib/approvals/delivery/intents";
import { kickApprovalDelivery } from "@/lib/approvals/delivery/kick";
import { createLogger } from "@/lib/logger";
import {
	onAbsenceRequestPendingApproval,
	onAbsenceRequestSubmitted,
} from "@/lib/notifications/triggers";
import { addCalendarSyncJob } from "@/lib/queue";
import {
	buildCanonicalAbsenceRecordValues,
	syncCanonicalAbsenceApprovalState,
} from "./actions.canonical";
import {
	createSickDetailValidationError,
	enqueueVacationOverrideCalendarSyncJobs,
	markAutoApprovedAbsenceWorkBalanceDirtyBestEffort,
	shouldApplySickVacationOverrideImmediately,
	validateAbsenceSickDetail,
} from "./request-absence-effect-helpers";
import { assertAbsenceDaysOpen } from "@/lib/time-tracking/closed-months/store";
import { acquireEmployeeCoordination } from "@/lib/time-tracking/work-transaction";
import { sendBackChangedPeriodSubmissions } from "@/lib/time-tracking/period-submissions/submission-send-back";

const logger = createLogger("AbsenceActionsEffect");

export interface RequestAbsenceEmployeeContext {
	id: string;
	organizationId: string;
	teamId?: string | null;
}

interface AbsenceSubmissionApprovalLifecycle {
	withApprovalTransaction<T>(
		operation: (context: ApprovalWorkflowTransactionContext) => Promise<T>,
	): Promise<T>;
	captureLegacyState: typeof captureAbsenceLegacyApprovalState;
	startCanonicalWorkflow: typeof startApprovalWorkflow;
	finalizeCanonicalAutoCompletion: typeof finalizeAbsenceTerminalInTransaction;
	/** Defaults to the evidence module's transaction-bound capture. */
	captureCanonicalEvidence?: typeof captureCanonicalAbsenceSubmissionEvidence;
	/** Defaults to the evidence module's legacy-authority capture. */
	captureLegacyEvidence?: typeof captureLegacyAbsenceSubmissionEvidence;
	nowInstant(): Instant;
}

type RequestedAbsenceApprovalWorkflowResult =
	| AbsenceApprovalWorkflowResult
	| {
			kind: "canonical";
			workflowId: string;
			status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
	  };

function createTransactionDbService(
	contextDbService: ApprovalWorkflowTransactionContext["dbService"],
): ApprovalDbService {
	return makeDatabaseService(contextDbService.db as ApprovalDbService["db"]);
}

function createDefaultAbsenceSubmissionApprovalLifecycle(
	dbService: typeof DatabaseService.Service,
	currentEmployee: RequestAbsenceEmployeeContext,
): AbsenceSubmissionApprovalLifecycle {
	const runtime = createProductionApprovalWorkflowRuntime({
		db: dbService.db,
		adapters: {
			absence: {
				clock: systemClock,
				finalizeAbsenceTerminal: async (input) =>
					await finalizeAbsenceTerminalInTransaction({
						...input,
						dbService: createTransactionDbService(input.dbService),
					}),
				deleteCancelledAbsence: async () => {
					throw new Error("Absence cancellation is not wired into the approval workflow runtime");
				},
			},
			timeCorrection: {
				clock: systemClock,
				finalizeTimeCorrectionTerminal: finalizeTimeCorrectionTerminalInTransaction,
				deleteCancelledCorrections: deleteCancelledTimeCorrectionsInTransaction,
			},
			ordinaryWorkPeriod: {
				finalizeTerminal: finalizeOrdinaryWorkPeriodTerminalFromWorkflowTransaction,
			},
		},
		canManageApproval: async ({ organizationId, actorEmployeeId }) => {
			if (
				organizationId !== currentEmployee.organizationId ||
				actorEmployeeId !== currentEmployee.id
			) {
				return false;
			}
			const ability = await getAbility();
			return ability?.cannot("manage", "Approval") === false;
		},
		clock: systemClock,
	});

	return {
		withApprovalTransaction: (operation) => runtime.repository.withTransaction(operation),
		captureLegacyState: captureAbsenceLegacyApprovalState,
		startCanonicalWorkflow: startApprovalWorkflow,
		finalizeCanonicalAutoCompletion: finalizeAbsenceTerminalInTransaction,
		captureCanonicalEvidence: captureCanonicalAbsenceSubmissionEvidence,
		captureLegacyEvidence: captureLegacyAbsenceSubmissionEvidence,
		nowInstant: () => systemClock.nowInstant(),
	};
}

type EmployeeWithUserContact = {
	user: { name: string; email: string };
	userId: string;
	organizationId: string;
};

function validateRequestDates(data: AbsenceRequest) {
	const validationError = validateAbsenceDurationInput(data);

	if (validationError) {
		return Effect.fail(
			new ValidationError({
				message: validationError,
				field: "duration",
				value: data.durationKind ?? "full_day",
			}),
		);
	}

	return Effect.void;
}

/**
 * Refuses a request that overlaps the employee's approved or pending absences in a blocking way.
 * Called only inside the submission transaction, after the employee coordination guard (#1396).
 */
async function assertNoBlockingOverlap(
	tx: ApprovalDbService["db"],
	currentEmployee: RequestAbsenceEmployeeContext,
	data: Pick<AbsenceRequest, "startDate" | "startPeriod" | "endDate" | "endPeriod">,
	category: { type: string; requiresApproval: boolean },
	hasManagerApprovalWorkflow: boolean,
) {
	const overlappingAbsences = await tx.query.absenceEntry.findMany({
		where: and(
			eq(absenceEntry.employeeId, currentEmployee.id),
			eq(absenceEntry.organizationId, currentEmployee.organizationId),
			or(eq(absenceEntry.status, "approved"), eq(absenceEntry.status, "pending")),
		),
		with: { category: true },
	});

	for (const existing of overlappingAbsences) {
		if (!dateRangesOverlap(data.startDate, data.endDate, existing.startDate, existing.endDate)) {
			continue;
		}

		const message = getBlockingOverlapMessage({
			newCategoryType: category.type,
			newStartPeriod: data.startPeriod,
			newEndPeriod: data.endPeriod,
			existingStartPeriod: existing.startPeriod,
			existingEndPeriod: existing.endPeriod,
			existingStatus: existing.status,
			existingCountsAgainstVacation: existing.category.countsAgainstVacation,
			incomingRequiresApproval: category.requiresApproval,
			hasManagerApprovalWorkflow,
		});

		if (message) {
			throw new ConflictError({
				message,
				conflictType: "absence_overlap",
				details: {
					existingAbsenceId: existing.id,
					existingStart: existing.startDate,
					existingEnd: existing.endDate,
					existingStatus: existing.status,
				},
			});
		}
	}
}

function getAbsenceCategory(
	dbService: typeof DatabaseService.Service,
	categoryId: string,
	organizationId: string,
) {
	return dbService
		.query("getAbsenceCategory", async () => {
			return await dbService.db.query.absenceCategory.findFirst({
				where: and(
					eq(absenceCategory.id, categoryId),
					eq(absenceCategory.organizationId, organizationId),
					eq(absenceCategory.isActive, true),
				),
			});
		})
		.pipe(
			Effect.flatMap((category) =>
				category
					? Effect.succeed(category)
					: Effect.fail(
							new NotFoundError({
								message: "Invalid absence category",
								entityType: "absenceCategory",
								entityId: categoryId,
							}),
						),
			),
		);
}

function getRequestingEmployee(
	dbService: typeof DatabaseService.Service,
	userId: string,
	activeOrganizationId?: string | null,
) {
	return dbService
		.query("getEmployeeByUserId", async () => {
			return await dbService.db.query.employee.findFirst({
				where: activeOrganizationId
					? and(
							eq(employee.userId, userId),
							eq(employee.organizationId, activeOrganizationId),
							eq(employee.isActive, true),
						)
					: and(eq(employee.userId, userId), eq(employee.isActive, true)),
			});
		})
		.pipe(
			Effect.flatMap((employeeRecord) =>
				employeeRecord
					? Effect.succeed(employeeRecord as RequestAbsenceEmployeeContext)
					: Effect.fail(
							new NotFoundError({
								message: "Employee profile not found",
								entityType: "employee",
							}),
						),
			),
		);
}

export function createRequestedAbsenceRecordsInTransaction(params: {
	dbService: typeof DatabaseService.Service;
	currentEmployee: RequestAbsenceEmployeeContext;
	data: NormalizedAbsenceDurationInput & Pick<AbsenceRequest, "sickDetail">;
	/** Raw coverage as submitted, retained as evidence before lossy encodings. */
	submittedInput?: AbsenceRawCoverageInput;
	category: {
		name: string;
		countsAgainstVacation: boolean;
		requiresApproval: boolean;
		type: string;
	};
	createdBy: string;
	/** The deputy named on the request (#1011), already checked. */
	deputyEmployeeId?: string | null;
	/** What the overlap and balance checks need inside the transaction (#1396). */
	admission: {
		/** The employee's working days over the absence, already read for its absence days. */
		isWorkingDay: IsWorkingDay;
		/** The evaluation time of the per-year balance. */
		now: Instant;
		/** Whether a default approver was found; the overlap rules depend on it. */
		hasDefaultApprover: boolean;
	};
	hasManagerApprovalWorkflow: boolean;
	approvalWorkflow?: {
		categoryId: string;
		approverId: string | null;
		create?: typeof createApprovalWorkflow;
	};
	approvalLifecycle?: AbsenceSubmissionApprovalLifecycle;
}) {
	const { dbService, currentEmployee, data, category, createdBy, hasManagerApprovalWorkflow } =
		params;
	const approvalLifecycle = params.approvalWorkflow
		? (params.approvalLifecycle ??
			createDefaultAbsenceSubmissionApprovalLifecycle(dbService, currentEmployee))
		: undefined;
	const deputyEmployeeId = params.deputyEmployeeId ?? null;

	return dbService
		.query("createRequestedAbsenceRecords", async () => {
			const createRecords = async (
				audit: AuditTrail,
				tx: ApprovalDbService["db"],
				approvalContext?: ApprovalWorkflowTransactionContext,
			) => {
				// Guards in protocol order: the approval write gate (rank 2), the shared
				// organization configuration guard the closed-month check takes (rank 3),
				// then the employee coordination key (rank 5).
				const gate = params.approvalWorkflow
					? await approvalContext?.writeGate.acquire({
							organizationId: currentEmployee.organizationId,
							workflowType: "absence",
						})
					: undefined;
				// Refused before any write when its days touch a closed month (#762).
				await assertAbsenceDaysOpen(tx, {
					organizationId: currentEmployee.organizationId,
					employeeId: currentEmployee.id,
					days: [{ startDate: data.startDate, endDate: data.endDate }],
				});
				// One submission per employee at a time (#1396): a concurrent one waits
				// here, then the checks below see its committed pending absence.
				await acquireEmployeeCoordination(tx, [currentEmployee.id]);
				await assertNoBlockingOverlap(
					tx,
					currentEmployee,
					data,
					category,
					params.admission.hasDefaultApprover,
				);
				await assertVacationBalanceByYear(tx, currentEmployee, {
					absence: toAbsenceEntryDurationFields(data),
					isWorkingDay: params.admission.isWorkingDay,
					category,
					now: params.admission.now,
				});
				await assertHistoricalVacationNotOverlapping(tx, {
					organizationId: currentEmployee.organizationId,
					employeeId: currentEmployee.id,
					categoryId: data.categoryId,
					startDate: data.startDate,
					endDate: data.endDate,
				});
				let vacationOverrideSummary: VacationOverrideSummary = {
					updatedAbsenceIds: [],
					createdAbsenceIds: [],
					deletedAbsenceIds: [],
				};

				if (
					shouldApplySickVacationOverrideImmediately({
						categoryType: category.type,
						startPeriod: data.startPeriod,
						endPeriod: data.endPeriod,
						requiresApproval: category.requiresApproval,
						hasManagerApprovalWorkflow,
					})
				) {
					vacationOverrideSummary = await adjustVacationAbsencesForSickness({
						tx,
						organizationId: currentEmployee.organizationId,
						employeeId: currentEmployee.id,
						sickStartDate: data.startDate,
						sickEndDate: data.endDate,
						updatedBy: createdBy,
					});
				}

				const entryDuration = toAbsenceEntryDurationFields(data);
				const [newAbsence] = await tx
					.insert(absenceEntry)
					.values({
						employeeId: currentEmployee.id,
						organizationId: currentEmployee.organizationId,
						categoryId: data.categoryId,
						startDate: entryDuration.startDate,
						startPeriod: entryDuration.startPeriod,
						endDate: entryDuration.endDate,
						endPeriod: entryDuration.endPeriod,
						notes: data.notes,
						sickDetail: data.sickDetail ?? null,
						deputyEmployeeId,
						deputyAssignedAt: deputyEmployeeId ? currentTimestamp() : null,
						status: "pending",
						// The submission instant: only a request submitted by a leave deadline
						// protects its days on or before it (#2081).
						createdAt: dateFromInstant(params.admission.now),
						requestSubmittedAt: dateFromInstant(params.admission.now),
					})
					.returning();
				// A requested absence in a submitted period sends it back (#1062); the sick
				// override's adjusted vacation days lie inside the requested days.
				await sendBackChangedPeriodSubmissions(tx, {
					organizationId: currentEmployee.organizationId,
					employeeId: currentEmployee.id,
					causedByUserId: createdBy,
					days: [{ startDate: data.startDate, endDate: data.endDate }],
				});
				if (deputyEmployeeId) {
					await recordDeputyChange(audit, tx, {
						organizationId: currentEmployee.organizationId,
						absenceId: newAbsence.id,
						absentEmployeeId: currentEmployee.id,
						actorUserId: createdBy,
						from: null,
						to: deputyEmployeeId,
					});
				}

				const canonicalValues = buildCanonicalAbsenceRecordValues({
					organizationId: currentEmployee.organizationId,
					employeeId: currentEmployee.id,
					absenceCategoryId: data.categoryId,
					startDate: data.startDate,
					startPeriod: data.startPeriod,
					endDate: data.endDate,
					endPeriod: data.endPeriod,
					durationKind: data.durationKind,
					startTime: data.startTime,
					endTime: data.endTime,
					countsAgainstVacation: category.countsAgainstVacation,
					requiresApproval: category.requiresApproval,
					createdBy,
				});

				const [canonicalRecord] = await tx
					.insert(timeRecord)
					.values(canonicalValues.timeRecord)
					.returning({ id: timeRecord.id });

				// One after another: `tx` is one connection, and pg@9 refuses a query while another is executing.
				await tx.insert(timeRecordAbsence).values({
					recordId: canonicalRecord.id,
					...canonicalValues.timeRecordAbsence,
				});
				await tx
					.update(absenceEntry)
					.set({ canonicalRecordId: canonicalRecord.id })
					.where(
						and(
							eq(absenceEntry.id, newAbsence.id),
							eq(absenceEntry.organizationId, currentEmployee.organizationId),
						),
					);

				let approvalWorkflowResult: RequestedAbsenceApprovalWorkflowResult | undefined;
				let autoCompletion: ApprovedAbsenceResult | undefined;
				let legacyDeliveryIntent = false;
				if (params.approvalWorkflow) {
					if (!approvalContext || !approvalLifecycle || !gate) {
						throw new Error("Approval transaction context is required");
					}
					const sourceIdentity = {
						organizationId: currentEmployee.organizationId,
						workflowType: "absence" as const,
						sourceType: "absence_entry",
						sourceId: newAbsence.id,
					};
					const actor = {
						kind: "employee" as const,
						employeeId: currentEmployee.id,
						userId: createdBy,
					};
					const submissionKey = `absence:${newAbsence.id}:submission`;
					// The legacy coordinator and the transition engine rebind the
					// compatibility writer to this gate themselves.
					const pinnedGate = pinApprovalWriteGate({
						organizationId: currentEmployee.organizationId,
						workflowType: "absence",
						authority: gate,
					});
					const context = {
						...approvalContext,
						writeGate: pinnedGate,
					} as ApprovalWorkflowTransactionContext;
					const bindSourceWorkflow: StartApprovalWorkflowInput["bindSourceWorkflow"] = async (
						workflowId,
					) => {
						const rows = await tx
							.update(absenceEntry)
							.set({ approvalWorkflowId: workflowId })
							.where(
								and(
									eq(absenceEntry.id, newAbsence.id),
									eq(absenceEntry.organizationId, currentEmployee.organizationId),
									isNull(absenceEntry.approvalWorkflowId),
								),
							)
							.returning({
								id: absenceEntry.id,
								organizationId: absenceEntry.organizationId,
								approvalWorkflowId: absenceEntry.approvalWorkflowId,
							});
						if (
							rows.length !== 1 ||
							rows[0]?.id !== newAbsence.id ||
							rows[0]?.organizationId !== currentEmployee.organizationId ||
							rows[0]?.approvalWorkflowId !== workflowId
						) {
							throw new Error("Scoped absence workflow binding affected an unexpected row count");
						}
						return {
							organizationId: currentEmployee.organizationId,
							sourceType: "absence_entry",
							sourceId: newAbsence.id,
							workflowId,
							affectedRows: 1,
						};
					};

					if (gate.authority === "legacy") {
						const transactionalDbService = createTransactionDbService(approvalContext.dbService);
						const create = params.approvalWorkflow.create ?? createApprovalWorkflow;
						const capturedAt = approvalLifecycle.nowInstant();
						const coordinator = createLegacyApprovalWriteCoordinator({
							compatibilityWriter: approvalContext.compatibilityWriter,
							observedWorkflows: createObservedWorkflowReader(approvalContext),
						});
						// A submission has no legacy request yet: nothing to observe.
						const observation = await coordinator.observe({
							gate,
							sourceIdentity,
							requesterEmployeeId: currentEmployee.id,
							legacyApprovalRequestId: null,
						});
						const captureState = () =>
							approvalLifecycle.captureLegacyState({
								dbService: approvalContext.dbService,
								organizationId: currentEmployee.organizationId,
								absenceId: newAbsence.id,
								capturedAt,
							});
						let mirrored: LegacyObservedMirror | null = null;

						approvalWorkflowResult = await coordinator.execute({
							observation,
							actor,
							idempotencyKey: submissionKey,
							captureState,
							mutate: async (): Promise<RequestedAbsenceApprovalWorkflowResult> => {
								const result = await Effect.runPromise(
									create(
										transactionalDbService,
										currentEmployee,
										newAbsence.id,
										params.approvalWorkflow?.categoryId ?? data.categoryId,
										params.approvalWorkflow?.approverId ?? null,
									),
								);
								return result as RequestedAbsenceApprovalWorkflowResult;
							},
							afterMirror: async (observed) => {
								if (
									observed.snapshot.organizationId !== currentEmployee.organizationId ||
									observed.snapshot.workflowType !== "absence" ||
									observed.snapshot.sourceType !== "absence_entry" ||
									observed.snapshot.sourceId !== newAbsence.id
								) {
									throw new Error("Observed absence workflow scope mismatch");
								}
								await bindSourceWorkflow(observed.snapshot.id);
								mirrored = observed;
							},
						});
						if (approvalWorkflowResult.kind === "auto_completed") {
							autoCompletion = approvalWorkflowResult.autoCompletion;
						}
						if (approvalWorkflowResult.kind !== "canonical") {
							// Legacy authority stays authoritative; evidence joins its
							// transaction after the legacy rows and any observation exist.
							await (
								approvalLifecycle.captureLegacyEvidence ?? captureLegacyAbsenceSubmissionEvidence
							)(tx, {
								organizationId: currentEmployee.organizationId,
								absenceId: newAbsence.id,
								submissionKey,
								routing: approvalWorkflowResult,
								captureState,
								observed: mirrored,
								subjectEmployeeId: currentEmployee.id,
								requesterEmployeeId: currentEmployee.id,
								submitterUserId: createdBy,
								category: { id: data.categoryId, name: category.name },
								raw: params.submittedInput,
								normalized: data,
								entry: entryDuration,
								canonicalRecord: {
									id: canonicalRecord.id,
									startAt: canonicalValues.timeRecord.startAt,
									endAt: canonicalValues.timeRecord.endAt,
								},
							});
						}
						if (
							approvalWorkflowResult.kind === "default_created" ||
							approvalWorkflowResult.kind === "chain_created"
						) {
							// The cycle's first lifecycle intent, only while a delivery
							// control exists (#384): the owner sends its cards.
							legacyDeliveryIntent = await recordLegacyDeliveryIntent(tx, {
								organizationId: currentEmployee.organizationId,
								workflowType: "absence",
								sourceType: "absence_entry",
								sourceId: newAbsence.id,
								approvalRequestId: approvalWorkflowResult.approvalRequestId,
								cycleId: legacyDeliveryCycleId({
									chainInstanceId:
										approvalWorkflowResult.kind === "chain_created"
											? approvalWorkflowResult.chainInstanceId
											: null,
									approvalRequestId: approvalWorkflowResult.approvalRequestId,
								}),
								event: "submitted",
							});
						}
					} else {
						const verifySourceWorkflow: StartApprovalWorkflowInput["verifySourceWorkflow"] = async (
							workflowId,
						) => {
							const linked = await tx.query.absenceEntry.findFirst({
								where: and(
									eq(absenceEntry.id, newAbsence.id),
									eq(absenceEntry.organizationId, currentEmployee.organizationId),
									eq(absenceEntry.approvalWorkflowId, workflowId),
								),
								columns: { id: true },
							});
							return {
								organizationId: currentEmployee.organizationId,
								sourceType: "absence_entry",
								sourceId: newAbsence.id,
								workflowId,
								affectedRows: linked?.id === newAbsence.id ? 1 : 0,
							};
						};
						const startResult = await approvalLifecycle.startCanonicalWorkflow({
							context,
							organizationId: currentEmployee.organizationId,
							workflowType: "absence",
							sourceIdentity,
							requesterEmployeeId: currentEmployee.id,
							actor,
							submissionKey,
							defaultApproverEmployeeId: params.approvalWorkflow.approverId,
							routingContext: {
								organizationId: currentEmployee.organizationId,
								workflowType: "absence",
								source: { type: "absence_entry", id: newAbsence.id },
								requesterEmployeeId: currentEmployee.id,
								teamIds: currentEmployee.teamId ? [currentEmployee.teamId] : [],
								locationId: null,
								absenceCategoryId: data.categoryId,
								travelExpenseAmount: null,
								overtimeRisk: null,
								employeeGroupIds: [],
							},
							displayProjection: {
								displayPayload: {
									absenceId: newAbsence.id,
									employeeId: currentEmployee.id,
									categoryName: category.name,
									startDate: data.startDate,
									endDate: data.endDate,
								},
								searchText: `${category.name} ${data.startDate} ${data.endDate}`,
							},
							bindSourceWorkflow,
							verifySourceWorkflow,
						});
						approvalWorkflowResult = {
							kind: "canonical",
							workflowId: startResult.snapshot.id,
							status: startResult.status,
						};
						if (startResult.kind === "created" && startResult.status === "approved") {
							autoCompletion = (await approvalLifecycle.finalizeCanonicalAutoCompletion({
								dbService: createTransactionDbService(approvalContext.dbService),
								organizationId: currentEmployee.organizationId,
								absenceId: newAbsence.id,
								expectedApprovalWorkflowId: startResult.snapshot.id,
								expectedCanonicalRecordId: canonicalRecord.id,
								actorEmployeeId: currentEmployee.id,
								actorUserId: createdBy,
								transition: { kind: "approve" },
								finalizedAt: startResult.snapshot.completedAt ?? approvalLifecycle.nowInstant(),
							})) as ApprovedAbsenceResult;
						}
						await (
							approvalLifecycle.captureCanonicalEvidence ??
							captureCanonicalAbsenceSubmissionEvidence
						)(tx, {
							organizationId: currentEmployee.organizationId,
							absenceId: newAbsence.id,
							submissionKey,
							start: startResult,
							subjectEmployeeId: currentEmployee.id,
							requesterEmployeeId: currentEmployee.id,
							submitterUserId: createdBy,
							category: {
								id: data.categoryId,
								name: category.name,
							},
							raw: params.submittedInput,
							normalized: data,
							entry: entryDuration,
							canonicalRecord: {
								id: canonicalRecord.id,
								startAt: canonicalValues.timeRecord.startAt,
								endAt: canonicalValues.timeRecord.endAt,
							},
						});
						if (gate.compatibilityWriting) {
							await approvalContext.compatibilityWriter.mirrorCanonicalToLegacy({
								result: {
									snapshot: startResult.snapshot,
									events: startResult.events,
									projection: startResult.projection,
									outbox: startResult.outbox,
								},
							});
						}
					}
				}

				return {
					...newAbsence,
					status: autoCompletion?.absence.status ?? newAbsence.status,
					canonicalRecordId: canonicalRecord.id,
					vacationOverrideSummary,
					approvalWorkflowResult,
					autoCompletion,
					legacyDeliveryIntent,
				};
			};

			if (params.approvalWorkflow) {
				if (!approvalLifecycle) throw new Error("Approval lifecycle is unavailable");
				// The deputy's audit entry leaves for the external service only once committed.
				return await withAuditTrail((audit) =>
					approvalLifecycle.withApprovalTransaction((context) =>
						createRecords(audit, context.dbService.db as ApprovalDbService["db"], context),
					),
				);
			}

			return await withAuditTrail((audit) =>
				dbService.db.transaction((tx) => createRecords(audit, tx)),
			);
		})
		.pipe(
			Effect.mapError((error) => {
				const historical = historicalVacationRefusalOf(error);
				if (historical)
					return new ValidationError({ message: historical.message, refusal: historical.refusal });
				if (error.cause instanceof ValidationError) return error.cause;
				if (error.cause instanceof ConflictError) return error.cause;
				if (
					error.cause instanceof ApprovalWorkflowStartError &&
					error.cause.code === "NO_DEFAULT_APPROVER"
				) {
					return new ValidationError({
						message: "No manager assigned to approve absence requests",
						field: "managerId",
					});
				}
				return error;
			}),
		);
}

function createApprovalWorkflow(
	dbService: ApprovalDbService,
	currentEmployee: RequestAbsenceEmployeeContext,
	absenceId: string,
	categoryId: string,
	approverId: string | null,
) {
	return createAbsenceApprovalWorkflow(dbService, {
		absence: {
			id: absenceId,
			organizationId: currentEmployee.organizationId,
			employeeId: currentEmployee.id,
			categoryId,
			employee: { teamId: currentEmployee.teamId ?? null },
		},
		defaultApproverId: approverId,
		transactionBehavior: "existing",
	});
}

function getAbsenceDefaultApproverId(
	dbService: typeof DatabaseService.Service,
	currentEmployee: RequestAbsenceEmployeeContext,
) {
	return dbService.query("getAbsenceDefaultApprover", async () => {
		return await getPrimaryEligibleManagerIdForRequester({
			db: dbService.db,
			requesterEmployeeId: currentEmployee.id,
			organizationId: currentEmployee.organizationId,
		});
	});
}

function updateAutoApprovedAbsence(
	dbService: typeof DatabaseService.Service,
	absenceId: string,
	queryName: "autoApproveAbsence" | "autoApproveNoManager",
) {
	return dbService.query(queryName, async () => {
		return await dbService.db
			.update(absenceEntry)
			.set({
				status: "approved",
				approvedAt: currentTimestamp(),
			})
			.where(eq(absenceEntry.id, absenceId));
	});
}

function getManagerAndEmployeeDetails(
	dbService: typeof DatabaseService.Service,
	managerId: string,
	currentEmployeeId: string,
	organizationId: string,
) {
	return Effect.all([
		dbService
			.query("getManagerWithUser", async () => {
				return await dbService.db.query.employee.findFirst({
					where: and(eq(employee.id, managerId), eq(employee.organizationId, organizationId)),
					with: { user: true },
				});
			})
			.pipe(
				Effect.flatMap((manager) =>
					manager
						? Effect.succeed(manager as EmployeeWithUserContact)
						: Effect.fail(
								new NotFoundError({
									message: "Manager not found",
									entityType: "employee",
									entityId: managerId,
								}),
							),
				),
			),
		dbService
			.query("getEmployeeWithUser", async () => {
				return await dbService.db.query.employee.findFirst({
					where: and(
						eq(employee.id, currentEmployeeId),
						eq(employee.organizationId, organizationId),
					),
					with: { user: true },
				});
			})
			.pipe(
				Effect.flatMap((employeeRecord) =>
					employeeRecord
						? Effect.succeed(employeeRecord as EmployeeWithUserContact)
						: Effect.fail(
								new NotFoundError({
									message: "Employee not found",
									entityType: "employee",
									entityId: currentEmployeeId,
								}),
							),
				),
			),
	]);
}

async function deliverPendingAbsenceSubmissionBestEffort(params: {
	dbService: typeof DatabaseService.Service;
	currentEmployee: RequestAbsenceEmployeeContext;
	defaultApproverId: string;
	absenceId: string;
	data: AbsenceRequest;
	categoryName: string;
	absenceDays: number;
}) {
	try {
		const [manager, employeeRecord] = await Effect.runPromise(
			getManagerAndEmployeeDetails(
				params.dbService,
				params.defaultApproverId,
				params.currentEmployee.id,
				params.currentEmployee.organizationId,
			),
		);
		// Notification fan-out owns both emails and honors each recipient's preferences,
		// language and the organization's mail transport (#1152).
		await onAbsenceRequestSubmitted({
			absenceId: params.absenceId,
			employeeUserId: employeeRecord.userId,
			employeeName: employeeRecord.user.name,
			organizationId: params.currentEmployee.organizationId,
			categoryName: params.categoryName,
			startDate: params.data.startDate,
			endDate: params.data.endDate,
			managerName: manager.user.name,
			days: params.absenceDays,
		});
		await onAbsenceRequestPendingApproval({
			absenceId: params.absenceId,
			employeeUserId: employeeRecord.userId,
			employeeName: employeeRecord.user.name,
			organizationId: params.currentEmployee.organizationId,
			categoryName: params.categoryName,
			startDate: params.data.startDate,
			endDate: params.data.endDate,
			managerUserId: manager.userId,
			managerName: manager.user.name,
			days: params.absenceDays,
			notes: params.data.notes,
		});
		logger.info(
			{
				absenceId: params.absenceId,
				employeeEmail: employeeRecord.user.email,
				managerEmail: manager.user.email,
			},
			"Absence request notifications sent",
		);
	} catch (error) {
		logger.error(
			{ error, absenceId: params.absenceId },
			"Failed to deliver absence submission notifications after commit",
		);
	}
}

/**
 * Request an absence with Effect-based workflow
 * - Type-safe error handling
 * - OTEL tracing with business context
 * - Retry logic for email notifications
 * - Parallel email sending
 */
export async function requestAbsenceEffect(
	data: AbsenceRequest,
): Promise<ServerActionResult<{ absenceId: string }>> {
	return requestAbsenceWithResolverEffect(
		data,
		Effect.gen(function* () {
			const authService = yield* AuthService;
			const session = yield* authService.getSession();
			const dbService = yield* DatabaseService;
			const currentEmployee = yield* getRequestingEmployee(
				dbService,
				session.user.id,
				session.session.activeOrganizationId,
			);

			return {
				currentEmployee,
				userId: session.user.id,
			};
		}),
	);
}

export async function requestAbsenceForEmployeeEffect(
	data: AbsenceRequest,
	currentEmployee: RequestAbsenceEmployeeContext,
	userId: string,
	approvalLifecycle?: AbsenceSubmissionApprovalLifecycle,
): Promise<ServerActionResult<{ absenceId: string }>> {
	return requestAbsenceWithResolverEffect(
		data,
		Effect.succeed({
			currentEmployee,
			userId,
		}),
		approvalLifecycle,
	);
}

/** The machine-readable refusal of vacation beyond a year's recorded balance (#1340). */
export const INSUFFICIENT_VACATION_BALANCE_REFUSAL = "insufficient_balance";

/**
 * Refuses vacation whose absence days in a calendar year exceed that year's recorded remaining
 * balance (#1340). A year whose balance is unavailable warns in the preview but never blocks.
 * Called only inside the submission transaction, after the employee coordination guard, so a
 * concurrent submission's pending vacation is already charged (#1396).
 */
async function assertVacationBalanceByYear(
	tx: ApprovalDbService["db"],
	currentEmployee: RequestAbsenceEmployeeContext,
	input: {
		absence: AbsenceDayRange;
		/** The working days already read for the absence days. */
		isWorkingDay: IsWorkingDay;
		category: { countsAgainstVacation: boolean };
		now: Instant;
	},
) {
	if (!input.category.countsAgainstVacation) return;
	const [exceeded] = await findYearsExceedingBalance(tx, {
		organizationId: currentEmployee.organizationId,
		employeeId: currentEmployee.id,
		absence: input.absence,
		isWorkingDay: input.isWorkingDay,
		currentDate: dateFromInstant(input.now),
	});
	if (!exceeded) return;
	throw new ValidationError({
		message: exceeded.futureYear
			? `The requested dates exceed your available vacation balance for ${exceeded.year}. Carryover and accrual for future years are not counted yet.`
			: `The requested dates exceed your available vacation balance for ${exceeded.year}.`,
		field: "endDate",
		refusal: INSUFFICIENT_VACATION_BALANCE_REFUSAL,
	});
}

function requestAbsenceWithResolverEffect(
	data: AbsenceRequest,
	resolveRequester: Effect.Effect<
		{ currentEmployee: RequestAbsenceEmployeeContext; userId: string },
		AnyAppError,
		AuthService | DatabaseService
	>,
	approvalLifecycle?: AbsenceSubmissionApprovalLifecycle,
): Promise<ServerActionResult<{ absenceId: string }>> {
	const normalizedData = normalizeAbsenceDurationInput(data);
	const requestData = { ...normalizedData, sickDetail: data.sickDetail };
	const tracer = trace.getTracer("absences");

	const effect = tracer.startActiveSpan(
		"requestAbsence",
		{
			attributes: {
				"absence.start_date": requestData.startDate,
				"absence.end_date": requestData.endDate,
				"absence.start_period": requestData.startPeriod,
				"absence.end_period": requestData.endPeriod,
				"absence.category_id": requestData.categoryId,
			},
		},
		(span) => {
			return Effect.gen(function* () {
				const { currentEmployee, userId } = yield* resolveRequester;

				span.setAttribute("user.id", userId);

				const dbService = yield* DatabaseService;

				span.setAttribute("employee.id", currentEmployee.id);
				span.setAttribute("organization.id", currentEmployee.organizationId);

				logger.info(
					{
						employeeId: currentEmployee.id,
						organizationId: currentEmployee.organizationId,
						userId,
					},
					"Processing absence request",
				);

				yield* validateRequestDates(requestData);
				const category = yield* getAbsenceCategory(
					dbService,
					requestData.categoryId,
					currentEmployee.organizationId,
				);

				// An External Contractor records only unavailability; an employee never does (#1996).
				// Decided by the stints the absence's days fall in, not by the kind today.
				const kindsOnDays = yield* dbService.query("absences.engagementKindsOnDays", () =>
					loadEngagementKindsOnDays(dbService.db, {
						organizationId: currentEmployee.organizationId,
						employeeId: currentEmployee.id,
						startDate: normalizedData.startDate,
						endDate: normalizedData.endDate,
					}),
				);
				const engagementRefusal = absenceEngagementRefusal(kindsOnDays, category.type);
				if (engagementRefusal) {
					return yield* Effect.fail(
						new ValidationError({
							message: ENGAGEMENT_CATEGORY_REFUSAL_MESSAGES[engagementRefusal],
							field: "categoryId",
							refusal: engagementRefusal,
						}),
					);
				}

				const sickDetailError = validateAbsenceSickDetail({
					categoryType: category.type,
					sickDetail: data.sickDetail,
				});
				if (sickDetailError) {
					yield* Effect.fail(createSickDetailValidationError(sickDetailError));
				}

				const deputyRefusal = yield* dbService.query("absences.checkDeputy", () =>
					checkDeputyNaming(dbService.db, {
						organizationId: currentEmployee.organizationId,
						absentEmployeeId: currentEmployee.id,
						deputyEmployeeId: data.deputyEmployeeId,
						deputyRequired: category.deputyRequired,
					}),
				);
				if (deputyRefusal) {
					yield* Effect.fail(
						new ValidationError({
							message: DEPUTY_REFUSAL_MESSAGES[deputyRefusal],
							field: "deputyEmployeeId",
							refusal: deputyRefusal,
						}),
					);
				}

				const absenceDayRange = toAbsenceEntryDurationFields(normalizedData);
				const isWorkingDay = yield* dbService.query("getRequestedAbsenceDays", () =>
					loadWorkingDays(dbService.db, {
						organizationId: currentEmployee.organizationId,
						employeeId: currentEmployee.id,
						startDate: absenceDayRange.startDate,
						endDate: absenceDayRange.endDate,
					}),
				);
				const absenceDays = countAbsenceDays(absenceDayRange, isWorkingDay);
				span.setAttribute("absence.absence_days", absenceDays);
				const refusal = refusalForAbsenceDays({
					countsAgainstVacation: category.countsAgainstVacation,
					absenceDays,
				});
				if (refusal) {
					return yield* Effect.fail(
						new AbsenceDaysRefusedError({
							message: NO_WORKING_DAYS_MESSAGE,
							reason: refusal,
						}),
					);
				}

				// The rule the approval route preview applies too.
				const needsApproval = absenceCategoryNeedsApproval(category);
				const defaultApproverId = needsApproval
					? yield* getAbsenceDefaultApproverId(dbService, currentEmployee)
					: null;
				span.setAttribute("absence.category_name", category.name);
				span.setAttribute("absence.requires_approval", needsApproval);

				logger.info(
					{
						categoryId: requestData.categoryId,
						categoryName: category.name,
						absenceDays,
						requiresApproval: needsApproval,
					},
					"Absence request validated",
				);

				const newAbsence = yield* createRequestedAbsenceRecordsInTransaction({
					dbService,
					currentEmployee,
					data: requestData,
					category,
					createdBy: userId,
					deputyEmployeeId: data.deputyEmployeeId ?? null,
					submittedInput: data,
					admission: {
						isWorkingDay,
						now: approvalLifecycle ? approvalLifecycle.nowInstant() : systemClock.nowInstant(),
						hasDefaultApprover: Boolean(defaultApproverId),
					},
					hasManagerApprovalWorkflow: needsApproval,
					approvalWorkflow: needsApproval
						? {
								categoryId: requestData.categoryId,
								approverId: defaultApproverId,
							}
						: undefined,
					approvalLifecycle,
				});

				span.setAttribute("absence.id", newAbsence.id);
				span.setAttribute("absence.status", newAbsence.status);
				const canonicalRecordId = newAbsence.canonicalRecordId;
				enqueueVacationOverrideCalendarSyncJobs({
					employeeId: currentEmployee.id,
					organizationId: currentEmployee.organizationId,
					summary: newAbsence.vacationOverrideSummary,
				});

				logger.info({ absenceId: newAbsence.id }, "Absence entry created");
				const autoCompletion = newAbsence.autoCompletion;
				if (autoCompletion) {
					yield* Effect.promise(() => runAutoCompletedAbsenceMaintenance(autoCompletion));
					span.setAttribute("absence.auto_approved", true);
				} else if (needsApproval) {
					if (defaultApproverId && newAbsence.approvalWorkflowResult?.kind !== "canonical") {
						span.setAttribute("absence.has_approval_request", true);
						span.setAttribute("absence.approver_id", defaultApproverId);
						yield* Effect.promise(() =>
							deliverPendingAbsenceSubmissionBestEffort({
								dbService,
								currentEmployee,
								defaultApproverId,
								absenceId: newAbsence.id,
								data: requestData,
								categoryName: category.name,
								absenceDays,
							}),
						);
						if (newAbsence.legacyDeliveryIntent) {
							// The legacy cycle's intent committed with the submission;
							// this only runs the delivery owner sooner (#384).
							kickApprovalDelivery({
								organizationId: currentEmployee.organizationId,
							});
						}
					} else if (newAbsence.approvalWorkflowResult?.kind === "canonical") {
						// The initial card's intent committed with the workflow; the
						// delivery owner sends it (and the scheduled pass recovers it).
						kickApprovalDelivery({
							organizationId: currentEmployee.organizationId,
							workflowId: newAbsence.approvalWorkflowResult.workflowId,
						});
					}
				} else if (!needsApproval) {
					yield* updateAutoApprovedAbsence(dbService, newAbsence.id, "autoApproveAbsence");
					yield* Effect.promise(() =>
						markAutoApprovedAbsenceWorkBalanceDirtyBestEffort({
							employeeId: currentEmployee.id,
							organizationId: currentEmployee.organizationId,
							absenceId: newAbsence.id,
							startDate: requestData.startDate,
						}),
					);

					yield* Effect.promise(() =>
						syncCanonicalAbsenceApprovalState({
							organizationId: currentEmployee.organizationId,
							canonicalRecordId,
							approvalState: "approved",
							updatedBy: userId,
						}),
					);

					span.setAttribute("absence.auto_approved", true);

					void addCalendarSyncJob({
						absenceId: newAbsence.id,
						employeeId: currentEmployee.id,
						organizationId: currentEmployee.organizationId,
						action: "create",
					});

					logger.info({ absenceId: newAbsence.id }, "Absence auto-approved (no approval required)");
				}
				// A pending absence names nobody yet; one approved on creation (or
				// vacations a sick absence changed) tells their deputies (#1013).
				yield* Effect.promise(() =>
					notifyAbsenceDeputies(dbService.db, {
						organizationId: currentEmployee.organizationId,
						events: [
							{ kind: "vacation_override", summary: newAbsence.vacationOverrideSummary },
							...(autoCompletion
								? [
										{
											kind: "vacation_override" as const,
											summary: autoCompletion.vacationOverrideSummary,
										},
									]
								: []),
							...(autoCompletion || !needsApproval
								? [{ kind: "approved" as const, absenceId: newAbsence.id }]
								: []),
						],
					}),
				);

				span.setStatus({ code: SpanStatusCode.OK });
				span.end();

				return { absenceId: newAbsence.id };
			}).pipe(
				Effect.catch((error) => {
					span.recordException(error as Error);
					span.setStatus({
						code: SpanStatusCode.ERROR,
						message: String(error),
					});
					span.end();

					logger.error({ error }, "Failed to process absence request");

					return Effect.fail(error);
				}),
			);
		},
	);

	return runServerActionSafe(effect);
}
