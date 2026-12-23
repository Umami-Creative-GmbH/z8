/**
 * Teams Notification Channel
 *
 * Handles sending notifications via Microsoft Teams.
 * Integrates with the Teams bot module for proactive messaging.
 */

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { approvalRequest, employee } from "@/db/schema";
import { isApprovalNotificationDeliveredByOwner } from "@/lib/approvals/delivery/store";
import {
	DurableDispatchConfirmedUnsentError,
	DurableDispatchUncertainError,
	extractRedactedErrorDiagnostics,
	isConfirmedUnsentError,
	isUncertainDispatchError,
} from "@/lib/chat-installations/durable-dispatch";
import {
	type ChatDispatchTargetHint,
	resolveSwitchedActiveChatInstallation,
} from "@/lib/chat-installations/runtime-target";
import { createLogger } from "@/lib/logger";
import { localizeOutboundNotification } from "./outbound-localization";
import { loggableParams } from "./recipient-only-metadata";
import type { NotificationType } from "./types";

const logger = createLogger("TeamsChannel");

interface TeamsNotificationParams {
	userId: string;
	organizationId: string;
	type: NotificationType;
	title: string;
	message: string;
	entityType?: string;
	entityId?: string;
	actionUrl?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Check if Teams is available for an organization.
 * Organization-owned active Teams installations operate independently of deployment
 * env vars (`MICROSOFT_APP_ID` / `MICROSOFT_APP_PASSWORD`).
 */
export async function isTeamsAvailable(
	organizationId: string,
	options: { throwOnError?: boolean } = {},
): Promise<boolean> {
	try {
		const switched = await resolveSwitchedActiveChatInstallation(organizationId, "teams");
		if (switched.kind === "organization_owned_active") {
			return true;
		}

		// Dynamically import to avoid circular dependencies
		const { isTeamsEnabledForOrganization, isBotConfigured } = await import("@/lib/teams");

		// Legacy deployment-managed bot must be configured at the system level
		if (!isBotConfigured()) {
			return false;
		}

		// Organization must have legacy Teams enabled
		return await isTeamsEnabledForOrganization(organizationId, options);
	} catch (error) {
		if (options.throwOnError) throw error;
		logger.debug({ error, organizationId }, "Teams availability check failed");
		return false;
	}
}

/**
 * Send a notification via Teams
 *
 * For approval-related notifications, this sends an interactive Adaptive Card.
 * For other notifications, this sends a simple text message.
 */
export async function sendTeamsNotification(
	params: TeamsNotificationParams,
	options: { durable?: boolean; dispatchTarget?: ChatDispatchTargetHint } = {},
): Promise<undefined | "unavailable"> {
	let providerCallStarted = false;
	try {
		// Dynamically import Teams module to avoid circular dependencies
		const {
			getConversationReferenceForUser,
			resolveTeamsOutboundTransportForOrganization,
			sendProactiveMessage,
			sendApprovalCardToManager,
		} = await import("@/lib/teams");

		// One owner per delivery effect (#293): where the approval delivery owner
		// has the absence card, this path sends neither the card nor a plain
		// message about the same request.
		if (
			params.type === "approval_request_submitted" &&
			(await isApprovalNotificationDeliveredByOwner({ ...params, provider: "teams" }))
		) {
			return options.durable ? "unavailable" : undefined;
		}

		// Handle approval-related notifications specially
		if (params.type === "approval_request_submitted" && params.entityType === "approval_request") {
			// Get the approval request details
			const approval = await db.query.approvalRequest.findFirst({
				where: and(
					eq(approvalRequest.id, params.entityId || ""),
					eq(approvalRequest.organizationId, params.organizationId),
				),
			});

			if (approval) {
				// Get employee ID from user ID
				const emp = await db.query.employee.findFirst({
					where: and(
						eq(employee.userId, params.userId),
						eq(employee.organizationId, params.organizationId),
						eq(employee.isActive, true),
					),
				});

				if (emp) {
					// Send approval card
					providerCallStarted = true;
					await sendApprovalCardToManager(
						approval.id,
						emp.id,
						params.organizationId,
						options.dispatchTarget,
					);
					return options.durable ? "unavailable" : undefined;
				}
			}
			// Missing approval/recipient evidence must not fall through to raw details.
			return options.durable ? "unavailable" : undefined;
		}

		// For other notifications, send a simple message
		const hasTarget = Boolean(
			options.dispatchTarget?.installationId || options.dispatchTarget?.credentialRevisionId,
		);
		const conversationRef = hasTarget
			? await getConversationReferenceForUser(
					params.userId,
					params.organizationId,
					options.dispatchTarget,
				)
			: await getConversationReferenceForUser(params.userId, params.organizationId);

		if (!conversationRef) {
			logger.debug(
				{ userId: params.userId, organizationId: params.organizationId },
				"No Teams conversation found for user",
			);
			return options.durable ? "unavailable" : undefined;
		}

		const transport =
			typeof resolveTeamsOutboundTransportForOrganization === "function"
				? await resolveTeamsOutboundTransportForOrganization(
						params.organizationId,
						options.dispatchTarget,
					)
				: null;

		if (transport && transport.kind !== "ok") {
			if (options.durable) {
				throw new DurableDispatchConfirmedUnsentError(
					`teams_transport_unavailable:${transport.reason}`,
					{ reason: transport.reason },
				);
			}
			logger.warn(
				{ organizationId: params.organizationId, reason: transport.reason },
				"Teams outbound transport unavailable",
			);
			return undefined;
		}

		const localized = await localizeOutboundNotification({
			userId: params.userId,
			organizationId: params.organizationId,
			title: params.title,
			message: params.message,
			metadata: params.metadata,
			withActionLabel: true,
		});
		let text = `**${localized.title}**\n\n${localized.message}`;
		if (params.actionUrl) {
			text += `\n\n[${localized.actionLabel}](${params.actionUrl})`;
		}

		providerCallStarted = true;
		const acknowledgement =
			transport?.kind === "ok" && transport.source === "organization_owned"
				? await sendProactiveMessage(
						conversationRef,
						{ type: "message", text },
						{ adapter: transport.adapter, appId: transport.appId },
					)
				: await sendProactiveMessage(conversationRef, {
						type: "message",
						text,
					});
		if (options.durable && !acknowledgement) {
			throw new DurableDispatchUncertainError("teams_delivery_unacknowledged", {
				reason: "provider_unacknowledged",
			});
		}

		logger.debug({ userId: params.userId, type: params.type }, "Teams notification sent");
	} catch (error) {
		if (options.durable) {
			if (isConfirmedUnsentError(error) || isUncertainDispatchError(error)) {
				throw error;
			}
			const message = error instanceof Error ? error.message : "teams_delivery_failed";
			if (!providerCallStarted) {
				throw new DurableDispatchConfirmedUnsentError(
					message,
					extractRedactedErrorDiagnostics(error, "teams_preflight_failed"),
					error,
				);
			}
			throw new DurableDispatchUncertainError(
				message,
				extractRedactedErrorDiagnostics(error, "teams_provider_call_uncertain"),
				{ classification: "provider_error", causeError: error },
			);
		}
		logger.error({ error, params: loggableParams(params) }, "Failed to send Teams notification");
		throw error;
	}
}
