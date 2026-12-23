/**
 * Telegram Notification Channel
 *
 * Handles sending notifications via Telegram.
 * Mirrors the Teams notification channel pattern.
 */

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { approvalRequest, employee } from "@/db/schema";
import { isApprovalNotificationDeliveredByOwner } from "@/lib/approvals/delivery/store";
import { resolveBotTemporalContext } from "@/lib/bot-platform/temporal-context";
import {
	DurableDispatchConfirmedUnsentError,
	DurableDispatchUncertainError,
	extractRedactedErrorDiagnostics,
	isConfirmedUnsentError,
	isUncertainDispatchError,
} from "@/lib/chat-installations/durable-dispatch";
import type { ChatDispatchTargetHint } from "@/lib/chat-installations/runtime-target";
import { createLogger } from "@/lib/logger";
import { localizeOutboundNotification } from "./outbound-localization";
import { loggableParams } from "./recipient-only-metadata";
import { resolveRecipientDisplayContext } from "./recipient-display-context";
import type { NotificationType } from "./types";

const logger = createLogger("TelegramChannel");

interface TelegramNotificationParams {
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
 * Check if Telegram is available for an organization
 */
export async function isTelegramAvailable(
	organizationId: string,
	options: { throwOnError?: boolean } = {},
): Promise<boolean> {
	try {
		const { isTelegramEnabledForOrganization } = await import("@/lib/telegram");
		return await isTelegramEnabledForOrganization(organizationId);
	} catch (error) {
		if (options.throwOnError) throw error;
		logger.debug({ error, organizationId }, "Telegram availability check failed");
		return false;
	}
}

/**
 * Send a notification via Telegram
 */
export async function sendTelegramNotification(
	params: TelegramNotificationParams,
	options: { durable?: boolean; dispatchTarget?: ChatDispatchTargetHint } = {},
): Promise<undefined | "unavailable"> {
	let providerCallStarted = false;
	try {
		const {
			getChatIdForUser,
			sendMessage,
			sendApprovalMessageToManager,
			getBotConfigByOrganization,
		} = await import("@/lib/telegram");
		const { escapeMarkdownV2 } = await import("@/lib/telegram/formatters");

		const hasTarget = Boolean(
			options.dispatchTarget?.installationId || options.dispatchTarget?.credentialRevisionId,
		);
		const botConfig = hasTarget
			? await getBotConfigByOrganization(params.organizationId, options.dispatchTarget)
			: await getBotConfigByOrganization(params.organizationId);
		if (!botConfig) return options.durable ? "unavailable" : undefined;
		const display = await resolveRecipientDisplayContext({
			userId: params.userId,
			organizationId: params.organizationId,
		});
		if (!display) {
			logger.warn(
				{ userId: params.userId, organizationId: params.organizationId },
				"Telegram notification recipient has no scoped display context",
			);
			return options.durable ? "unavailable" : undefined;
		}

		// One owner per delivery effect (#291): where the approval delivery owner
		// has the absence card, this path sends neither the card nor a plain
		// message about the same request.
		if (
			params.type === "approval_request_submitted" &&
			(await isApprovalNotificationDeliveredByOwner({ ...params, provider: "telegram" }))
		) {
			return options.durable ? "unavailable" : undefined;
		}

		// Handle approval-related notifications specially
		if (params.type === "approval_request_submitted" && params.entityType === "approval_request") {
			const approval = await db.query.approvalRequest.findFirst({
				where: and(
					eq(approvalRequest.id, params.entityId || ""),
					eq(approvalRequest.organizationId, params.organizationId),
				),
			});

			if (approval) {
				const emp = await db.query.employee.findFirst({
					where: and(
						eq(employee.userId, params.userId),
						eq(employee.organizationId, params.organizationId),
						eq(employee.isActive, true),
					),
				});

				if (emp) {
					providerCallStarted = true;
					await sendApprovalMessageToManager(
						approval.id,
						emp.id,
						params.organizationId,
						botConfig.botToken,
					);
					return options.durable ? "unavailable" : undefined;
				}
			}
			// Missing approval/recipient evidence must not fall through to raw details.
			return options.durable ? "unavailable" : undefined;
		}

		// For other notifications, send a simple message
		const recipient = await db.query.employee.findFirst({
			where: and(
				eq(employee.userId, params.userId),
				eq(employee.organizationId, params.organizationId),
			),
			columns: { id: true, userId: true },
		});
		if (!recipient?.userId) {
			logger.warn(
				{ userId: params.userId, organizationId: params.organizationId },
				"Rejecting Telegram notification for a recipient outside the organization",
			);
			return options.durable ? "unavailable" : undefined;
		}

		const temporal = await resolveBotTemporalContext({
			userId: recipient.userId,
			employeeId: recipient.id,
			organizationId: params.organizationId,
		});
		if (!temporal) {
			logger.warn(
				{ userId: params.userId, organizationId: params.organizationId },
				"Rejecting Telegram notification without recipient display context",
			);
			return options.durable ? "unavailable" : undefined;
		}

		const chatId = hasTarget
			? await getChatIdForUser(params.userId, params.organizationId, options.dispatchTarget)
			: await getChatIdForUser(params.userId, params.organizationId);
		if (!chatId) {
			logger.debug(
				{ userId: params.userId, organizationId: params.organizationId },
				"No Telegram chat found for user",
			);
			return options.durable ? "unavailable" : undefined;
		}

		const localized = await localizeOutboundNotification({
			userId: params.userId,
			organizationId: params.organizationId,
			title: params.title,
			message: params.message,
			metadata: params.metadata,
			locale: display.locale,
			timeFormat: display.timeFormat,
			withActionLabel: true,
		});
		let text = `*${escapeMarkdownV2(localized.title)}*\n\n${escapeMarkdownV2(localized.message)}`;
		if (params.actionUrl) {
			text += `\n\n[${escapeMarkdownV2(localized.actionLabel)}](${escapeMarkdownV2(params.actionUrl)})`;
		}

		providerCallStarted = true;
		const acknowledgement = await sendMessage(botConfig.botToken, {
			chat_id: chatId,
			text,
			parse_mode: "MarkdownV2",
		});
		if (options.durable && !acknowledgement) {
			throw new DurableDispatchUncertainError("telegram_delivery_unacknowledged", {
				reason: "provider_unacknowledged",
			});
		}

		logger.debug({ userId: params.userId, type: params.type }, "Telegram notification sent");
	} catch (error) {
		if (options.durable) {
			if (isConfirmedUnsentError(error) || isUncertainDispatchError(error)) {
				throw error;
			}
			const message = error instanceof Error ? error.message : "telegram_delivery_failed";
			if (!providerCallStarted) {
				throw new DurableDispatchConfirmedUnsentError(
					message,
					extractRedactedErrorDiagnostics(error, "telegram_preflight_failed"),
					error,
				);
			}
			throw new DurableDispatchUncertainError(
				message,
				extractRedactedErrorDiagnostics(error, "telegram_provider_call_uncertain"),
				{ classification: "provider_error", causeError: error },
			);
		}
		logger.error({ error, params: loggableParams(params) }, "Failed to send Telegram notification");
		throw error;
	}
}
