import "server-only";

import { and, eq } from "drizzle-orm";
import type { db as applicationDatabase } from "@/db";
import { approvalStageAssignment, approvalWorkflowStage, employee } from "@/db/schema";
import { kickApprovalDelivery } from "@/lib/approvals/delivery/kick";
import { createLogger } from "@/lib/logger";
import type { NotificationCopy } from "@/lib/notifications/notification-copy";
import { translatedContent } from "@/lib/notifications/notification-copy";
import { createNotification } from "@/lib/notifications/notification-service";
import { myRequestHref } from "@/lib/time-tracking/period-submissions/blocker-navigation";
import { loadChangeRequest, type StoredChangeRequest } from "./change-request-store";
import type { ChildRequestAction, PersonalDetailsPart } from "./types";

/*
 * The standard approval notifications of a personal details change request
 * (#2072): its deciders hear of a new request, the employee of the outcome.
 * They name the part only, never a value or the rejection reason (a kiosk-only
 * employee's notifications are forwarded to their managers): the outcome links
 * to the request in the employee's own My requests, which shows the stored
 * decision reason to the employee alone. The mandatory "personal details changed"
 * notice of an applied request is separate (`changed-notice.ts`).
 */

const logger = createLogger("PersonalDetailsRequestNotifications");

type Database = typeof applicationDatabase;

/** The standard approval notifications' copy, by the request's part. */
const COPY = {
	bank_account: {
		submitted: {
			titleKey: "common:notifications.content.personalDetailsRequestSubmitted.title",
			titleDefault: "Bank account change awaiting approval",
			messageKey: "common:notifications.content.personalDetailsRequestSubmitted.message",
			messageDefault: "An employee asks to change their bank account from {validFrom}.",
		},
		approved: {
			titleKey: "common:notifications.content.personalDetailsRequestApproved.title",
			titleDefault: "Bank account change approved",
			messageKey: "common:notifications.content.personalDetailsRequestApproved.message",
			messageDefault: "Your bank account change from {validFrom} was approved.",
		},
		rejected: {
			titleKey: "common:notifications.content.personalDetailsRequestRejected.title",
			titleDefault: "Bank account change rejected",
			messageKey: "common:notifications.content.personalDetailsRequestRejected.message",
			messageDefault:
				"Your bank account change from {validFrom} was rejected. Open the request to see why.",
		},
	},
	health_insurance: {
		submitted: {
			titleKey:
				"common:notifications.content.personalDetailsRequestSubmitted.healthInsurance.title",
			titleDefault: "Health insurance change awaiting approval",
			messageKey:
				"common:notifications.content.personalDetailsRequestSubmitted.healthInsurance.message",
			messageDefault: "An employee asks to change their health insurance from {validFrom}.",
		},
		approved: {
			titleKey: "common:notifications.content.personalDetailsRequestApproved.healthInsurance.title",
			titleDefault: "Health insurance change approved",
			messageKey:
				"common:notifications.content.personalDetailsRequestApproved.healthInsurance.message",
			messageDefault: "Your health insurance change from {validFrom} was approved.",
		},
		rejected: {
			titleKey: "common:notifications.content.personalDetailsRequestRejected.healthInsurance.title",
			titleDefault: "Health insurance change rejected",
			messageKey:
				"common:notifications.content.personalDetailsRequestRejected.healthInsurance.message",
			messageDefault:
				"Your health insurance change from {validFrom} was rejected. Open the request to see why.",
		},
	},
	home_address: {
		submitted: {
			titleKey: "common:notifications.content.personalDetailsRequestSubmitted.homeAddress.title",
			titleDefault: "Home address change awaiting approval",
			messageKey:
				"common:notifications.content.personalDetailsRequestSubmitted.homeAddress.message",
			messageDefault: "An employee asks to change their home address from {validFrom}.",
		},
		approved: {
			titleKey: "common:notifications.content.personalDetailsRequestApproved.homeAddress.title",
			titleDefault: "Home address change approved",
			messageKey: "common:notifications.content.personalDetailsRequestApproved.homeAddress.message",
			messageDefault: "Your home address change from {validFrom} was approved.",
		},
		rejected: {
			titleKey: "common:notifications.content.personalDetailsRequestRejected.homeAddress.title",
			titleDefault: "Home address change rejected",
			messageKey: "common:notifications.content.personalDetailsRequestRejected.homeAddress.message",
			messageDefault:
				"Your home address change from {validFrom} was rejected. Open the request to see why.",
		},
	},
} satisfies Record<
	PersonalDetailsPart,
	Record<"submitted" | "approved" | "rejected", NotificationCopy>
>;

/** A child request's copy (#2109), by its action: it names no child and no date. */
const CHILD_COPY = {
	add: {
		submitted: {
			titleKey: "common:notifications.content.personalDetailsRequestSubmitted.childAdd.title",
			titleDefault: "Child addition awaiting approval",
			messageKey: "common:notifications.content.personalDetailsRequestSubmitted.childAdd.message",
			messageDefault: "An employee asks to add a child to their personal details.",
		},
		approved: {
			titleKey: "common:notifications.content.personalDetailsRequestApproved.childAdd.title",
			titleDefault: "Child addition approved",
			messageKey: "common:notifications.content.personalDetailsRequestApproved.childAdd.message",
			messageDefault: "Your request to add a child was approved.",
		},
		rejected: {
			titleKey: "common:notifications.content.personalDetailsRequestRejected.childAdd.title",
			titleDefault: "Child addition rejected",
			messageKey: "common:notifications.content.personalDetailsRequestRejected.childAdd.message",
			messageDefault: "Your request to add a child was rejected. Open the request to see why.",
		},
	},
	correct: {
		submitted: {
			titleKey: "common:notifications.content.personalDetailsRequestSubmitted.childCorrect.title",
			titleDefault: "Child correction awaiting approval",
			messageKey:
				"common:notifications.content.personalDetailsRequestSubmitted.childCorrect.message",
			messageDefault: "An employee asks to correct a child in their personal details.",
		},
		approved: {
			titleKey: "common:notifications.content.personalDetailsRequestApproved.childCorrect.title",
			titleDefault: "Child correction approved",
			messageKey:
				"common:notifications.content.personalDetailsRequestApproved.childCorrect.message",
			messageDefault: "Your request to correct a child was approved.",
		},
		rejected: {
			titleKey: "common:notifications.content.personalDetailsRequestRejected.childCorrect.title",
			titleDefault: "Child correction rejected",
			messageKey:
				"common:notifications.content.personalDetailsRequestRejected.childCorrect.message",
			messageDefault: "Your request to correct a child was rejected. Open the request to see why.",
		},
	},
	remove: {
		submitted: {
			titleKey: "common:notifications.content.personalDetailsRequestSubmitted.childRemove.title",
			titleDefault: "Child removal awaiting approval",
			messageKey:
				"common:notifications.content.personalDetailsRequestSubmitted.childRemove.message",
			messageDefault: "An employee asks to remove a child from their personal details.",
		},
		approved: {
			titleKey: "common:notifications.content.personalDetailsRequestApproved.childRemove.title",
			titleDefault: "Child removal approved",
			messageKey: "common:notifications.content.personalDetailsRequestApproved.childRemove.message",
			messageDefault: "Your request to remove a child was approved.",
		},
		rejected: {
			titleKey: "common:notifications.content.personalDetailsRequestRejected.childRemove.title",
			titleDefault: "Child removal rejected",
			messageKey: "common:notifications.content.personalDetailsRequestRejected.childRemove.message",
			messageDefault: "Your request to remove a child was rejected. Open the request to see why.",
		},
	},
} satisfies Record<
	ChildRequestAction,
	Record<"submitted" | "approved" | "rejected", NotificationCopy>
>;

/** The copy of a request's notification: by its part, or a child request's action. */
function copyOf(request: StoredChangeRequest, outcome: "submitted" | "approved" | "rejected") {
	if (request.part === "child")
		return translatedContent(CHILD_COPY[request.childAction][outcome], {});
	return translatedContent(COPY[request.part][outcome], {
		validFrom: { kind: "plainDate" as const, date: request.validFrom },
	});
}

/** After a request's commit: kicks approval delivery and notifies; never fails the request. */
export async function publishPersonalDetailsRequest(
	database: Database,
	input: { organizationId: string; workflowId: string; requestId: string },
) {
	kickApprovalDelivery(input);
	try {
		const request = await loadChangeRequest(database, {
			organizationId: input.organizationId,
			id: input.requestId,
		});
		if (!request || request.selfApproved) return;
		if (request.status === "open") {
			const assignees = await database
				.select({ userId: employee.userId, assignmentId: approvalStageAssignment.id })
				.from(approvalStageAssignment)
				.innerJoin(
					approvalWorkflowStage,
					and(
						eq(approvalWorkflowStage.id, approvalStageAssignment.stageId),
						eq(approvalWorkflowStage.organizationId, input.organizationId),
						eq(approvalWorkflowStage.status, "pending"),
					),
				)
				.innerJoin(
					employee,
					and(
						eq(employee.id, approvalStageAssignment.approverEmployeeId),
						eq(employee.organizationId, input.organizationId),
					),
				)
				.where(
					and(
						eq(approvalStageAssignment.organizationId, input.organizationId),
						eq(approvalStageAssignment.workflowId, input.workflowId),
						eq(approvalStageAssignment.status, "pending"),
					),
				);
			const content = copyOf(request, "submitted");
			await Promise.all(
				assignees.map(({ userId, assignmentId }) =>
					createNotification({
						organizationId: input.organizationId,
						userId,
						type: "approval_request_submitted",
						title: content.title,
						message: content.message,
						metadata: { i18n: content.i18n },
						entityType: "personal_details_change_request",
						entityId: request.id,
						actionUrl: "/approvals/inbox?types=personal_details_change_request",
						idempotencyKey: `personal-details-request:${request.id}:${assignmentId}`,
					}),
				),
			);
			return;
		}
		if (request.status !== "approved" && request.status !== "rejected") return;
		const content = copyOf(request, request.status);
		await createNotification({
			organizationId: input.organizationId,
			userId: request.submittedBy,
			type:
				request.status === "approved" ? "approval_request_approved" : "approval_request_rejected",
			title: content.title,
			message: content.message,
			metadata: { i18n: content.i18n },
			entityType: "personal_details_change_request",
			entityId: request.id,
			actionUrl: myRequestHref("personal_details_change", request.id),
			idempotencyKey: `personal-details-request:${request.id}:${request.status}`,
		});
	} catch (error) {
		logger.warn(
			{ errorName: error instanceof Error ? error.name : "Unknown" },
			"Could not publish personal details request notifications",
		);
	}
}
