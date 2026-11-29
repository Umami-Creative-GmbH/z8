import { and, eq, sql } from "drizzle-orm";
import type { db as rootDatabase } from "@/db";
import { employeeDepartureReview } from "@/db/schema/employee-lifecycle";
import {
	type ApprovalReleaseInput,
	type ApprovalReleaseOutcome,
	isOwnerRoutedApprovalKind,
	type OwnerRoutedApprovalKind,
	ownerRoutedWorkflowSql,
} from "@/lib/approvals/workflow/owner-routed-kinds";
import { type Clock, dateFromInstant } from "@/lib/datetime/temporal-core";
import { isCanonicalUuid } from "@/lib/validations/canonical-uuid";
import { handoverAnchorOf } from "./approval-handover";
import { type DepartureTaskHandler, DepartureTaskNeedsResolutionError } from "./delivery";
import { enqueueReviewNotifications } from "./notifications";
import type { LifecycleClient } from "./types";

/*
 * The departure's side of an owner-routed approval kind (#2072,
 * `owner-routed-kinds.ts`): such a kind fixes its own reviewers, so a leaver's
 * pending assignment is never handed over to a replacement. Instead, inside the
 * transaction that makes the departure (or deactivation) effective, one
 * `approval_release` task names each such assignment, and the worker asks the
 * kind's module to release the leaver from it. A request no one is left to
 * decide becomes an *Approval duties need a replacement* review with reason
 * `no_reviewer`; retrying the failed task once someone may decide re-routes it.
 */

/** Release reason of a request no one is left to decide. Client-safe. */
export const NO_REVIEWER_REVIEW_REASON = "no_reviewer";

type ApprovalReleaseTaskPayload = Omit<ApprovalReleaseInput, "organizationId"> & {
	workflowType: OwnerRoutedApprovalKind;
	fromEmployeeId: string;
};

function parseApprovalReleaseTaskPayload(value: unknown): ApprovalReleaseTaskPayload | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (
		typeof record.workflowType !== "string" ||
		!isOwnerRoutedApprovalKind(record.workflowType) ||
		!isCanonicalUuid(record.workflowId) ||
		!isCanonicalUuid(record.stageId) ||
		!isCanonicalUuid(record.assignmentId) ||
		!isCanonicalUuid(record.fromEmployeeId)
	) {
		return null;
	}
	return {
		workflowType: record.workflowType,
		workflowId: record.workflowId,
		stageId: record.stageId,
		assignmentId: record.assignmentId,
		fromEmployeeId: record.fromEmployeeId,
	};
}

/**
 * Captures one `approval_release` task per pending assignment the leaver holds
 * in the current human stage of a pending workflow of an owner-routed kind, in
 * the transaction that makes the departure or deactivation effective. The
 * handover capture skips exactly these (`handedOverWorkflowSql`).
 */
export async function captureApprovalReleases(
	tx: Pick<LifecycleClient, "execute">,
	anchor: {
		organizationId: string;
		employeeId: string;
		employmentPeriodId: string;
		departureId: string | null;
		deactivationId: string | null;
	},
): Promise<void> {
	const anchorId = anchor.departureId ?? anchor.deactivationId;
	if (!anchorId) throw new Error("An approval release needs a departure or a deactivation");
	await tx.execute(sql`
		INSERT INTO employee_departure_task
			(organization_id, employee_id, employment_period_id, departure_id, deactivation_id, kind,
				dedupe_key, payload)
		SELECT a.organization_id, ${anchor.employeeId}::uuid, ${anchor.employmentPeriodId}::uuid,
			${anchor.departureId}::uuid, ${anchor.deactivationId}::uuid, 'approval_release',
			'release:' || ${anchorId} || ':' || a.id::text,
			jsonb_build_object(
				'workflowType', w.workflow_type, 'workflowId', a.workflow_id, 'stageId', a.stage_id,
				'assignmentId', a.id, 'fromEmployeeId', a.approver_employee_id
			)
		FROM approval_stage_assignment a
		JOIN approval_workflow_stage s
			ON s.id = a.stage_id AND s.organization_id = a.organization_id
		JOIN approval_workflow w
			ON w.id = a.workflow_id AND w.organization_id = a.organization_id
		WHERE a.organization_id = ${anchor.organizationId}
			AND a.approver_employee_id = ${anchor.employeeId}::uuid AND a.status = 'pending'
			AND w.status = 'pending' AND s.status = 'pending' AND s.activation_mode = 'human'
			AND s.stage_order = w.current_stage_order AND ${ownerRoutedWorkflowSql("w")}
		ON CONFLICT DO NOTHING
	`);
}

type ReleaseDatabase = Pick<typeof rootDatabase, "insert" | "update" | "execute">;

/** Each owner-routed kind's module releases a leaver from one of its assignments. */
export type ApprovalReleases = Record<
	OwnerRoutedApprovalKind,
	(input: ApprovalReleaseInput) => Promise<ApprovalReleaseOutcome>
>;

/**
 * Delivers one claimed `approval_release` task through the kind's module. A
 * request no one is left to decide opens a review and fails the task for an
 * admin to retry; any other outcome completes it and resolves that review.
 */
export function createApprovalReleaseHandler(deps: {
	database: ReleaseDatabase;
	clock: Clock;
	releases: ApprovalReleases;
}): DepartureTaskHandler {
	return async (claim, context) => {
		const anchor = handoverAnchorOf(claim);
		const intent = parseApprovalReleaseTaskPayload(claim.payload);
		if (!anchor || !intent) {
			throw new DepartureTaskNeedsResolutionError("invalid_release_payload");
		}
		const outcome = await deps.releases[intent.workflowType]({
			organizationId: claim.organizationId,
			workflowId: intent.workflowId,
			stageId: intent.stageId,
			assignmentId: intent.assignmentId,
		});
		const review = {
			organizationId: claim.organizationId,
			employeeId: claim.employeeId,
			employmentPeriodId: claim.employmentPeriodId,
			departureId: anchor.departureId,
			deactivationId: anchor.deactivationId,
			kind: "approval_handover" as const,
			subjectId: intent.assignmentId,
		};
		if (outcome === "no_reviewer") {
			const metadata = {
				reason: NO_REVIEWER_REVIEW_REASON,
				releaseTaskId: claim.id,
				workflowType: intent.workflowType,
				workflowId: intent.workflowId,
				stageId: intent.stageId,
				assignmentId: intent.assignmentId,
			};
			await deps.database
				.insert(employeeDepartureReview)
				.values({ ...review, metadata })
				.onConflictDoUpdate({
					target: [
						employeeDepartureReview.organizationId,
						employeeDepartureReview.departureId,
						employeeDepartureReview.deactivationId,
						employeeDepartureReview.kind,
						employeeDepartureReview.subjectId,
					],
					set: { status: "open", metadata, resolvedAt: null, resolvedBy: null, resolution: null },
				});
			await enqueueReviewNotifications(deps.database, {
				organizationId: claim.organizationId,
				...anchor,
			});
			throw new DepartureTaskNeedsResolutionError(NO_REVIEWER_REVIEW_REASON);
		}
		await context.recordProgress({ outcome });
		await deps.database
			.update(employeeDepartureReview)
			.set({
				status: "resolved",
				resolvedAt: dateFromInstant(deps.clock.nowInstant()),
				resolution: "handover_completed",
			})
			.where(
				and(
					eq(employeeDepartureReview.organizationId, claim.organizationId),
					anchor.deactivationId !== null
						? eq(employeeDepartureReview.deactivationId, anchor.deactivationId)
						: eq(employeeDepartureReview.departureId, anchor.departureId),
					eq(employeeDepartureReview.kind, "approval_handover"),
					eq(employeeDepartureReview.subjectId, intent.assignmentId),
					eq(employeeDepartureReview.status, "open"),
				),
			);
	};
}
