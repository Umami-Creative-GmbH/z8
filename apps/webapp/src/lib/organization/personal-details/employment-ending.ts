import "server-only";

import { employmentEndingAuditMetadata } from "@/lib/employee-lifecycle/employment-ending/cause";
import type { EmploymentEndingParticipant } from "@/lib/employee-lifecycle/employment-ending/types";
import { countedChecklistItems } from "@/lib/employee-lifecycle/reactivation-checklist";
import {
	afterPersonalDetailsRequestsCancelled,
	cancelPersonalDetailsRequestsAtEmploymentEnd,
	openPersonalDetailsRequestsOfEmployee,
	type PersonalDetailsRequestReference,
} from "./change-requests";

type Transaction = Parameters<typeof cancelPersonalDetailsRequestsAtEmploymentEnd>[0];

export type PersonalDetailsRequestsEndingPlan = { requests: PersonalDetailsRequestReference[] };
export type PersonalDetailsRequestsEndingApplied = {
	cancelledRequests: PersonalDetailsRequestReference[];
};

/**
 * The employee's open personal details change requests (both parts) end with
 * the employment (#2075, spec #2068), for every cause, through their approval
 * workflows, so they leave the deciders' inboxes. The personal details
 * themselves stay as they are. Nobody is told: like cancelled document
 * requests and a deactivation's absence cancellations, it is silent; the
 * former employee no longer reaches Z8, and nothing about their personal
 * details changed, so the mandatory "personal details changed" notice does not
 * apply. Nothing reopens them; after a reactivation the checklist says so, and
 * the employee asks again.
 */
export const personalDetailsRequestsEndingParticipant: EmploymentEndingParticipant<
	PersonalDetailsRequestsEndingPlan,
	PersonalDetailsRequestsEndingApplied,
	"personalDetailsRequests"
> = {
	key: "personalDetailsRequests",
	async plan(reader, ctx) {
		return {
			requests: await openPersonalDetailsRequestsOfEmployee(reader as Transaction, ctx),
		};
	},
	async apply(tx, _plan, ctx) {
		const { cancelled, workflowIds } = await cancelPersonalDetailsRequestsAtEmploymentEnd(
			tx as Transaction,
			{
				organizationId: ctx.organizationId,
				employeeId: ctx.employeeId,
				actorUserId: ctx.actorUserId,
				auditMetadata: employmentEndingAuditMetadata(ctx),
				audit: ctx.audit,
				now: ctx.now,
			},
		);
		const applied = { cancelledRequests: cancelled };
		// A departure has no after-commit step: the scheduled delivery pass picks
		// the cancelled workflows up.
		if (ctx.cause.kind === "departure" || workflowIds.length === 0) return { applied };
		return {
			applied,
			afterCommit: [
				async () =>
					afterPersonalDetailsRequestsCancelled({
						organizationId: ctx.organizationId,
						workflowIds,
					}),
			],
		};
	},
	reactivationItems: (applied, subject) =>
		countedChecklistItems({
			group: "personalDetailsRequests",
			kind: "personal_details_requests",
			count: applied.cancelledRequests.length,
			href: `/settings/employees/${subject.employeeId}`,
		}),
};
