import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Cause, Effect, Exit, Option, Result } from "effect";
import type { db as appDb } from "@/db";
import { member } from "@/db/auth-schema";
import {
	approvalChainStageInstance,
	approvalPolicy,
	approvalPolicyCondition,
	employee,
	employeeManagers,
	team,
	teamMembership,
	travelExpenseReport,
	travelExpenseSettings,
} from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { withAuditTrail } from "@/lib/audit-trail";
import { hasOrganizationRole } from "@/lib/auth/organization-role";
import { dateFromInstant, type Instant, systemClock } from "@/lib/datetime/temporal-core";
import { failureOfCause as failureOf } from "@/lib/effect/cause-failure";
import { ValidationError } from "@/lib/effect/errors";
import {
	resolveSubmittedAdjustmentBaseline,
	type SubmittedAdjustmentRefusal,
} from "@/lib/travel-expenses/adjustment-store";
import { recordReportApprovalTeams } from "@/lib/travel-expenses/approval-teams";
import { expenseAuditEntry } from "@/lib/travel-expenses/expense-audit";
import { stampMileagePolicies } from "@/lib/travel-expenses/mileage-item-store";
import {
	OWNER_SELF_APPROVAL_REASON,
	type OwnerSelfApprovalBlocker,
	ownerSelfApprovalBlockers,
} from "@/lib/travel-expenses/owner-self-approval";
import { stampPerDiemPolicies } from "@/lib/travel-expenses/per-diem-store";
import { resolveReportProjectAttribution } from "@/lib/travel-expenses/project-attribution-store";
import { notifyReadyForReimbursement } from "@/lib/travel-expenses/ready-for-reimbursement";
import { receiptExceptionContext } from "@/lib/travel-expenses/receipt-exception";
import { loadReceiptExceptionsAllowed } from "@/lib/travel-expenses/receipt-exception-read";
import { storeSubmittedReferenceConversions } from "@/lib/travel-expenses/reference-rate-freeze";
import {
	EDITABLE_REPORT_STATUSES,
	isEditableReportStatus,
} from "@/lib/travel-expenses/report-return";
import { resolveReportReviewer } from "@/lib/travel-expenses/report-reviewer-routing";
import type { ReportOwner } from "@/lib/travel-expenses/report-store";
import {
	checkReportSubmission,
	type ReportSubmissionTotals,
	type ReviewedReportVersions,
} from "@/lib/travel-expenses/report-submission";
import type { TripReportMissingRequirements } from "@/lib/travel-expenses/trip-report";
import { acquireApprovalWriteGate } from "../authority";
import { kickApprovalDelivery } from "../delivery/kick";
import { loadEmployeeLabel } from "../evidence/absence-submission";
import { buildTravelExpenseReportSubmittedFacts } from "../evidence/travel-expense-report-facts";
import { captureTravelExpenseReportSubmittedRevision } from "../evidence/travel-expense-report-store";
import {
	loadTravelExpenseReportFactsInput,
	recordTravelExpenseReportOwnerSelfApproval,
	verifyTravelExpenseReportLifecycle,
} from "../evidence/travel-expense-report-submission";
import { createApprovalAuditLogger } from "../infrastructure/audit-logger";
import { resolvePolicyAndCreateApproval } from "../policies/chain-service";
import {
	APPROVAL_AMOUNT_THRESHOLD_CURRENCY,
	type ApprovalPolicyEvaluationContext,
} from "../policies/types";
import { expenseSelfApprovalRule } from "../route-rules";
import { recordTravelExpenseReportDeliveryIntent } from "./travel-expense-report-delivery";
import type { ApprovalDbService } from "./types";

/**
 * Submission owner of travel expense reports (#602). In one transaction, under
 * the `travel_expense` rollout gate and the report row lock (the lock receipt
 * finalization and draft saves take), it checks the saved report against what
 * the employee reviewed, routes it to one eligible reviewer other than the
 * requester, creates the legacy approval rows and freezes the complete
 * revision. Any refusal or failure rolls everything back. Nothing is approved
 * during submission, whatever the reimbursable total, except an organization
 * owner's report while nobody else can review it (#679): it is approved on
 * submit and its evidence says so.
 */

type Database = typeof appDb;

export type SubmitTravelExpenseReportResult =
	| {
			kind: "submitted";
			approvalRequestId: string;
			reviewerEmployeeId: string;
			submittedRevisionId: string;
			submissionCycle: number;
			totals: ReportSubmissionTotals;
	  }
	/** An owner's report, approved on submit because nobody else can review it (#679). */
	| {
			kind: "self_approved";
			approvalRequestId: string;
			submittedRevisionId: string;
			submissionCycle: number;
			totals: ReportSubmissionTotals;
	  }
	| { kind: "not_found" }
	| { kind: "not_draft" }
	| { kind: "changed_since_review" }
	| { kind: "incomplete"; missing: TripReportMissingRequirements }
	/** These expenses' projects are not proven on their expense dates (#605). */
	| { kind: "project_ineligible"; itemIds: string[] }
	/** Nobody but the requester could review it; setup guidance applies. */
	| { kind: "no_reviewer"; reason: "requester_inactive" | "no_eligible_reviewer" }
	/** A matched approval policy would let the requester approve their own report. */
	| { kind: "self_approval_route" }
	/**
	 * An owner alone in review submitted exceptions that need another
	 * reviewer's explicit acceptance (#604, #610); they never accept their own.
	 */
	| { kind: "self_approval_blocked"; blockers: OwnerSelfApprovalBlocker[] }
	/** A matched approval policy could not resolve a stage approver; `message` is for logs. */
	| { kind: "routing_failed"; message: string }
	/** Amount-threshold policies exist, but the report is not in their currency. */
	| { kind: "threshold_currency_unsupported"; currency: string }
	/** The organization moved `travel_expense` to canonical authority, which has no report adapter. */
	| { kind: "authority_unsupported" }
	/**
	 * An adjustment (#615) whose original report is no longer approved, is in
	 * another currency, or was corrected by another approved adjustment since
	 * this one was copied (`source_superseded`).
	 */
	| { kind: "adjustment_unavailable"; reason: SubmittedAdjustmentRefusal };

type Refusal = Exclude<SubmitTravelExpenseReportResult, { kind: "submitted" | "self_approved" }>;

class SubmissionRefused extends Error {
	constructor(readonly result: Refusal) {
		super(result.kind);
	}
}

function refuse(result: Refusal): never {
	throw new SubmissionRefused(result);
}

async function loadRoutingDirectory(
	tx: ApprovalDbService["db"],
	input: { organizationId: string; requesterEmployeeId: string; requesterUserId: string },
) {
	// One after another: `tx` is one connection, and pg@9 refuses a query while another is executing.
	const employees = await tx
		.select({
			id: employee.id,
			organizationId: employee.organizationId,
			isActive: employee.isActive,
			role: employee.role,
			teamId: employee.teamId,
		})
		.from(employee)
		.where(eq(employee.organizationId, input.organizationId));
	const managerLinks = await tx
		.select({
			employeeId: employeeManagers.employeeId,
			managerId: employeeManagers.managerId,
			isPrimary: employeeManagers.isPrimary,
		})
		.from(employeeManagers)
		.where(eq(employeeManagers.employeeId, input.requesterEmployeeId));
	const memberships = await tx
		.select({ employeeId: teamMembership.employeeId, teamId: teamMembership.teamId })
		.from(teamMembership)
		.where(
			and(
				eq(teamMembership.organizationId, input.organizationId),
				eq(teamMembership.employeeId, input.requesterEmployeeId),
			),
		);
	const teams = await tx
		.select({
			id: team.id,
			organizationId: team.organizationId,
			primaryManagerId: team.primaryManagerId,
		})
		.from(team)
		.where(eq(team.organizationId, input.organizationId));
	const settings = await tx
		.select({ expenseApproverEmployeeId: travelExpenseSettings.expenseApproverEmployeeId })
		.from(travelExpenseSettings)
		.where(eq(travelExpenseSettings.organizationId, input.organizationId))
		.limit(1);
	// The owner's self-approval (#679) reads the membership in this transaction.
	const requesterMembership = await tx
		.select({ role: member.role })
		.from(member)
		.where(
			and(
				eq(member.organizationId, input.organizationId),
				eq(member.userId, input.requesterUserId),
				eq(member.status, "approved"),
			),
		)
		.limit(1);
	return {
		employees,
		managerLinks,
		teamMemberships: memberships,
		teams,
		expenseApproverEmployeeId: settings[0]?.expenseApproverEmployeeId ?? null,
		requesterIsOrganizationOwner: hasOrganizationRole(requesterMembership[0]?.role, "owner"),
	};
}

/** Whether an active approval policy of the organization routes by amount. */
async function hasAmountThresholdPolicy(
	tx: ApprovalDbService["db"],
	organizationId: string,
): Promise<boolean> {
	const rows = await tx
		.select({ id: approvalPolicyCondition.id })
		.from(approvalPolicyCondition)
		.innerJoin(
			approvalPolicy,
			and(
				eq(approvalPolicy.id, approvalPolicyCondition.policyId),
				eq(approvalPolicy.organizationId, approvalPolicyCondition.organizationId),
			),
		)
		.where(
			and(
				eq(approvalPolicyCondition.organizationId, organizationId),
				eq(approvalPolicyCondition.conditionType, "travel_expense_amount"),
				eq(approvalPolicy.isActive, true),
			),
		)
		.limit(1);
	return rows.length > 0;
}

function policyContext(input: {
	organizationId: string;
	reportId: string;
	requesterEmployeeId: string;
	teamId: string | null;
	totals: ReportSubmissionTotals;
}): ApprovalPolicyEvaluationContext {
	return {
		organizationId: input.organizationId,
		approvalType: "travel_expense_report",
		requesterEmployeeId: input.requesterEmployeeId,
		teamId: input.teamId,
		locationId: null,
		absenceCategoryId: null,
		// Thresholds measure everything the reviewer approves, company-paid
		// costs included, so a zero reimbursable total never skips a stage.
		// Only an amount in the threshold currency is ever compared.
		travelExpenseAmount:
			input.totals.currency === APPROVAL_AMOUNT_THRESHOLD_CURRENCY
				? Number(input.totals.total)
				: null,
		overtimeRisk: null,
		employeeGroupIds: [],
		entityType: "travel_expense_report",
		entityId: input.reportId,
	};
}

export async function submitTravelExpenseReport(
	database: Database,
	input: { owner: ReportOwner; reportId: string; reviewed: ReviewedReportVersions },
	now: Instant = systemClock.nowInstant(),
): Promise<SubmitTravelExpenseReportResult> {
	const { owner } = input;
	const submittedAt = dateFromInstant(now);
	let deliveryIntent = false;
	try {
		const result = await withAuditTrail((audit) =>
			database.transaction(async (tx) => {
				const dbService: ApprovalDbService = {
					db: tx,
					query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
				};
				// Rollout gate first, so the authority read holds until commit.
				const gate = await acquireApprovalWriteGate(dbService, {
					organizationId: owner.organizationId,
					workflowType: "travel_expense",
				});
				if (gate.authority !== "legacy") refuse({ kind: "authority_unsupported" });

				const [locked] = await tx
					.select({
						status: travelExpenseReport.status,
						submissionCount: travelExpenseReport.submissionCount,
						detailsVersion: travelExpenseReport.detailsVersion,
						reimbursementCurrency: travelExpenseReport.reimbursementCurrency,
					})
					.from(travelExpenseReport)
					.where(
						and(
							eq(travelExpenseReport.id, input.reportId),
							eq(travelExpenseReport.organizationId, owner.organizationId),
							eq(travelExpenseReport.employeeId, owner.employeeId),
						),
					)
					.for("update");
				if (!locked) refuse({ kind: "not_found" });
				// A returned report (#603) is resubmitted as the next cycle.
				if (!isEditableReportStatus(locked.status)) refuse({ kind: "not_draft" });
				// #608: store the reference conversions this cycle freezes, so they are read below.
				await storeSubmittedReferenceConversions(
					tx,
					{ ...owner, reportId: input.reportId, ...locked },
					now,
				);

				const live = await loadTravelExpenseReportFactsInput(tx, {
					organizationId: owner.organizationId,
					reportId: input.reportId,
				});
				if (!live) refuse({ kind: "not_found" });
				const report = live.report;
				// Prices mileage with the policy effective today and stamps it for the frozen facts (#606).
				const mileage = await stampMileagePolicies(tx, {
					organizationId: owner.organizationId,
					reimbursementCurrency: report.reimbursementCurrency,
					items: live.items,
				});
				// Calculates the trip's per diem and stamps its rule edition and versions (#609).
				// Ordered writes in the submission transaction, after the mileage stamps.
				// react-doctor-disable-next-line react-doctor/server-sequential-independent-await
				const perDiem = await stampPerDiemPolicies(tx, { report, items: live.items });
				// Read under a shared lock: a concurrent change of the setting waits (#604).
				const receiptExceptionsAllowed = await loadReceiptExceptionsAllowed(
					tx,
					owner.organizationId,
					{
						lock: "share",
					},
				);
				const check = checkReportSubmission(
					{
						kind: report.kind,
						reimbursementCurrency: report.reimbursementCurrency,
						detailsVersion: locked.detailsVersion,
						details:
							report.kind === "trip" && report.tripTimeZone
								? {
										purpose: report.tripPurpose,
										startDate: report.tripStartDate,
										endDate: report.tripEndDate,
										timeZone: report.tripTimeZone,
										destinations: report.tripDestinations,
									}
								: null,
						items: live.items
							.toSorted((left, right) => left.position - right.position)
							.map((item) => ({
								id: item.id,
								version: item.version,
								type: item.type,
								mileage: mileage.get(item.id) ?? null,
								perDiem: perDiem.get(item.id) ?? null,
								receiptIds: live.receipts
									.filter((receipt) => receipt.itemId === item.id)
									.map((receipt) => receipt.id),
								conversion: live.conversions?.find((row) => row.itemId === item.id)?.conversion,
								draft: {
									expenseDate: item.expenseDate,
									category: item.category,
									description: item.description,
									amount: item.originalAmount,
									currency: item.originalCurrency,
									paidBy: item.paidBy,
									accountingReference: item.accountingReference,
								},
								receiptException: receiptExceptionContext(
									item.receiptExceptionReason,
									receiptExceptionsAllowed,
								),
								receiptExceptionVersion: item.receiptExceptionVersion,
							})),
					},
					input.reviewed,
					// The instant `submittedAt` records: nothing dated after it is submitted (#685).
					now,
				);
				if (!check.ok) {
					refuse(
						check.reason === "incomplete"
							? { kind: "incomplete", missing: check.missing }
							: { kind: "changed_since_review" },
					);
				}
				const projects = await resolveReportProjectAttribution(tx, owner, live);
				if (!projects.ok) refuse({ kind: "project_ineligible", itemIds: projects.itemIds });
				// An adjustment report (#615) freezes its delta against the baseline in force now.
				const adjustment = await resolveSubmittedAdjustmentBaseline(tx, {
					organizationId: owner.organizationId,
					reportId: input.reportId,
					reimbursementCurrency: report.reimbursementCurrency,
				});
				if (adjustment.status === "refused") {
					refuse({ kind: "adjustment_unavailable", reason: adjustment.reason });
				}

				const directory = await loadRoutingDirectory(tx, {
					organizationId: owner.organizationId,
					requesterEmployeeId: owner.employeeId,
					requesterUserId: owner.userId,
				});
				const reviewer = resolveReportReviewer({
					organizationId: owner.organizationId,
					requesterEmployeeId: owner.employeeId,
					...directory,
				});
				if (!reviewer.ok && reviewer.reason === "requester_inactive") {
					refuse({ kind: "no_reviewer", reason: reviewer.reason });
				}
				// The organization owner alone in review (#679); a matching policy's
				// own stages still route the report.
				const ownerAlone = reviewer.ok && reviewer.source === "owner_self_approval";
				// Thresholds are denominated in one known currency: an amount in another
				// currency is never compared as an unlabeled number where one could route.
				if (
					check.totals.currency !== APPROVAL_AMOUNT_THRESHOLD_CURRENCY &&
					(await hasAmountThresholdPolicy(tx, owner.organizationId))
				) {
					refuse({ kind: "threshold_currency_unsupported", currency: check.totals.currency });
				}

				const submissionCycle = locked.submissionCount + 1;
				const [submitted] = await tx
					.update(travelExpenseReport)
					.set({
						status: "submitted",
						submissionCount: sql`${travelExpenseReport.submissionCount} + 1`,
						submittedAt,
						decidedAt: null,
						updatedAt: submittedAt,
						updatedBy: owner.userId,
					})
					.where(
						and(
							eq(travelExpenseReport.id, input.reportId),
							eq(travelExpenseReport.organizationId, owner.organizationId),
							inArray(travelExpenseReport.status, [...EDITABLE_REPORT_STATUSES]),
						),
					)
					.returning({ submissionCount: travelExpenseReport.submissionCount });
				if (submitted?.submissionCount !== submissionCycle) refuse({ kind: "not_draft" });

				const requester = directory.employees.find(
					(candidate) => candidate.id === owner.employeeId,
				);
				const routingExit = await Effect.runPromiseExit(
					resolvePolicyAndCreateApproval(dbService, {
						context: policyContext({
							organizationId: owner.organizationId,
							reportId: input.reportId,
							requesterEmployeeId: owner.employeeId,
							teamId: requester?.teamId ?? null,
							totals: check.totals,
						}),
						// Used only when no approval policy matches the report. The owner
						// alone is their own default reviewer, which completes the request.
						defaultApproverId: reviewer.ok ? reviewer.reviewerId : null,
						...(ownerAlone
							? {
									metadataForResultKind: (kind) =>
										kind === "auto_completed"
											? { ownerSelfApproval: { reason: OWNER_SELF_APPROVAL_REASON } }
											: undefined,
								}
							: {}),
						transactionBehavior: "existing",
					}),
				);
				if (Exit.isFailure(routingExit)) {
					const failure = failureOf(routingExit.cause);
					if (failure instanceof ValidationError) {
						// Only the unmatched-policy path needs the default reviewer ("managerId").
						refuse(
							!reviewer.ok && failure.field === "managerId"
								? { kind: "no_reviewer", reason: reviewer.reason }
								: { kind: "routing_failed", message: failure.message },
						);
					}
					throw failure;
				}
				const routing = routingExit.value;
				// A policy chain's stages, each resolved to an approver.
				const chainApproverIds =
					routing.kind === "chain_created"
						? (
								await tx
									.select({
										approverEmployeeId: approvalChainStageInstance.resolvedApproverEmployeeId,
									})
									.from(approvalChainStageInstance)
									.where(
										and(
											eq(approvalChainStageInstance.organizationId, owner.organizationId),
											eq(approvalChainStageInstance.chainInstanceId, routing.chainInstanceId),
										),
									)
									.orderBy(asc(approvalChainStageInstance.stepOrder))
							).flatMap((stage) => (stage.approverEmployeeId ? [stage.approverEmployeeId] : []))
						: [];
				// The owner alone may approve their own report (#679); any other route that
				// completes, or reaches the requester, is refused. The approval route
				// preview applies the same rule (#1603).
				const selfApprovalOf = (stageApproverIds: readonly string[]) =>
					expenseSelfApprovalRule({
						requesterEmployeeId: owner.employeeId,
						autoCompleted: routing.kind === "auto_completed",
						stageApproverIds,
						ownerAlone,
					});
				// Refused before the lifecycle check, so a lifecycle failure can't hide the refusal.
				const selfApproval = selfApprovalOf(chainApproverIds);
				if (selfApproval === "refused") refuse({ kind: "self_approval_route" });
				const selfApproved = selfApproval === "owner_self_approval";
				const lifecycle = await verifyTravelExpenseReportLifecycle(tx, {
					organizationId: owner.organizationId,
					reportId: input.reportId,
					routing,
				});
				// The request's own approver: a default request has no chain stages.
				if (selfApprovalOf([lifecycle.approverEmployeeId]) === "refused") {
					refuse({ kind: "self_approval_route" });
				}

				const frozen = await loadTravelExpenseReportFactsInput(tx, {
					organizationId: owner.organizationId,
					reportId: input.reportId,
				});
				if (!frozen) refuse({ kind: "not_found" });
				const facts = buildTravelExpenseReportSubmittedFacts({
					...frozen,
					submittedAt: now,
					receiptExceptionsAllowed,
					projectAttribution: projects.attribution,
					...(adjustment.status === "ok" ? { adjustmentBaseline: adjustment.baseline } : {}),
				});
				if (selfApproved) {
					const blockers = ownerSelfApprovalBlockers(facts.items);
					if (blockers.length > 0) refuse({ kind: "self_approval_blocked", blockers });
				}
				// One after another: `tx` is one connection, and pg@9 refuses a query while another is executing.
				const subject = await loadEmployeeLabel(tx, owner.organizationId, {
					employeeId: owner.employeeId,
				});
				const submitter = await loadEmployeeLabel(tx, owner.organizationId, {
					userId: owner.userId,
				});
				if (!subject || submitter?.employeeId !== owner.employeeId) {
					throw new Error("The submitting employee could not be identified");
				}
				const revision = await captureTravelExpenseReportSubmittedRevision(tx, {
					organizationId: owner.organizationId,
					submittedAt: now,
					facts,
					labels: {
						subjectName: subject.name,
						submitterName: submitter.name,
						receiptFileNames: frozen.fileNames,
					},
					submitter: { employeeId: owner.employeeId, userId: owner.userId },
					legacy: {
						approvalRequestId: routing.approvalRequestId,
						chainInstanceId: lifecycle.chainInstanceId,
						observedWorkflowId: null,
					},
				});
				const auditSubmission = (approver: Record<string, unknown>) =>
					audit.record(
						tx,
						expenseAuditEntry(owner, AuditAction.TRAVEL_EXPENSE_SUBMITTED, input.reportId, {
							model: "report",
							...approver,
							submissionCycle,
							submittedRevisionId: revision.id,
						}),
					);
				if (selfApproved) {
					// Decided with the submission: the report's decision time is its submission time.
					const [decided] = await tx
						.update(travelExpenseReport)
						.set({
							status: "approved",
							decidedAt: submittedAt,
							updatedAt: submittedAt,
							updatedBy: owner.userId,
						})
						.where(
							and(
								eq(travelExpenseReport.id, input.reportId),
								eq(travelExpenseReport.organizationId, owner.organizationId),
								eq(travelExpenseReport.status, "submitted"),
							),
						)
						.returning({ id: travelExpenseReport.id });
					if (!decided) refuse({ kind: "not_draft" });
					await recordReportApprovalTeams(tx, {
						organizationId: owner.organizationId,
						reportId: input.reportId,
					});
					await recordTravelExpenseReportOwnerSelfApproval(tx, {
						organizationId: owner.organizationId,
						revision,
						approvalRequestId: routing.approvalRequestId,
						chainStageId: lifecycle.chainStageId,
					});
					// The decision log entry a reviewer's approval writes, naming the basis.
					await Effect.runPromise(
						createApprovalAuditLogger(dbService).log({
							organizationId: owner.organizationId,
							approvalId: routing.approvalRequestId,
							approvalType: "travel_expense_report",
							entityId: input.reportId,
							action: "approve",
							performedBy: owner.userId,
							previousStatus: "pending",
							newStatus: "approved",
							metadata: { selfApproval: OWNER_SELF_APPROVAL_REASON },
						}),
					);
					// The cycle's `decided` intent (#623): no request waits, so no card is planned.
					deliveryIntent = await recordTravelExpenseReportDeliveryIntent(tx, {
						organizationId: owner.organizationId,
						reportId: input.reportId,
						approvalRequestId: routing.approvalRequestId,
						revision: revision.legacy,
						event: "decided",
					});
					await auditSubmission({
						approverId: owner.employeeId,
						selfApproval: OWNER_SELF_APPROVAL_REASON,
					});
					return {
						kind: "self_approved",
						approvalRequestId: routing.approvalRequestId,
						submittedRevisionId: revision.id,
						submissionCycle,
						totals: check.totals,
					} as const;
				}
				// The cycle's first lifecycle intent, only while a delivery control exists (#623).
				deliveryIntent = await recordTravelExpenseReportDeliveryIntent(tx, {
					organizationId: owner.organizationId,
					reportId: input.reportId,
					approvalRequestId: routing.approvalRequestId,
					revision: revision.legacy,
					event: "submitted",
				});
				await auditSubmission({ approverId: lifecycle.approverEmployeeId });
				return {
					kind: "submitted",
					approvalRequestId: routing.approvalRequestId,
					reviewerEmployeeId: lifecycle.approverEmployeeId,
					submittedRevisionId: revision.id,
					submissionCycle,
					totals: check.totals,
				} as const;
			}),
		);
		if (deliveryIntent) kickApprovalDelivery({ organizationId: owner.organizationId });
		if (result.kind === "self_approved") {
			// After commit, like a reviewer's approval (#756).
			await notifyReadyForReimbursement(database, {
				organizationId: owner.organizationId,
				reportId: input.reportId,
			});
		}
		return result;
	} catch (error) {
		if (error instanceof SubmissionRefused) return error.result;
		throw error;
	}
}
