/**
 * Slack Daily Digest Job
 *
 * Sends daily summary messages to managers via Slack at their configured time.
 * Reuses the shared buildDigestDataForManager from the Teams implementation.
 */

import { DateTime } from "luxon";
import { db } from "@/db";
import { env } from "@/env";
import { currentRosterDigestManager } from "@/lib/bot-platform/current-roster-team";
import { getBotTranslate } from "@/lib/bot-platform/i18n";
import { resolveBotTemporalContext } from "@/lib/bot-platform/temporal-context";
import type { DailyDigestData } from "@/lib/bot-platform/types";
import { HOSTED_APP_URL } from "@/lib/hosted-domain";
import { createLogger } from "@/lib/logger";
import { shouldSkipDigestForManager } from "@/lib/teams/jobs/daily-digest";
import { postMessage } from "../api";
import { getAllActiveBotConfigs } from "../bot-config";
import { getOrganizationPrivateConversations } from "../conversation-manager";
import { buildDailyDigestBlocks } from "../formatters";

const logger = createLogger("SlackDailyDigest");

export interface SlackDailyDigestResult {
	success: boolean;
	botsProcessed: number;
	digestsSent: number;
	errors: string[];
}

/**
 * Run the Slack daily digest job
 */
export async function runSlackDailyDigestJob(): Promise<SlackDailyDigestResult> {
	const errors: string[] = [];
	let digestsSent = 0;

	try {
		const bots = await getAllActiveBotConfigs();
		const digestEnabledBots = bots.filter((b) => b.enableDailyDigest);

		logger.info({ botCount: digestEnabledBots.length }, "Starting Slack daily digest job");

		const botResults = await Promise.all(
			digestEnabledBots.map(async (bot) => {
				try {
					return { sent: await processBotDigest(bot), error: undefined };
				} catch (error) {
					const errorMsg = `Failed to process digest for org ${bot.organizationId}: ${error instanceof Error ? error.message : String(error)}`;
					logger.error({ error, organizationId: bot.organizationId }, errorMsg);
					return { sent: 0, error: errorMsg };
				}
			}),
		);
		digestsSent = botResults.reduce((total, result) => total + result.sent, 0);
		errors.push(...botResults.flatMap((result) => (result.error ? [result.error] : [])));

		logger.info(
			{
				botsProcessed: digestEnabledBots.length,
				digestsSent,
				errors: errors.length,
			},
			"Slack daily digest job completed",
		);

		return {
			success: errors.length === 0,
			botsProcessed: digestEnabledBots.length,
			digestsSent,
			errors,
		};
	} catch (error) {
		logger.error({ error }, "Slack daily digest job failed");
		throw error;
	}
}

type DigestBot = {
	organizationId: string;
	botAccessToken: string;
	digestTime: string;
	digestTimezone: string;
};

async function processBotDigest(bot: DigestBot): Promise<number> {
	// Check if it's time to send
	const now = DateTime.now().setZone(bot.digestTimezone);
	const [digestHour, digestMinute] = bot.digestTime.split(":").map(Number);
	const digestTime = now.set({
		hour: digestHour,
		minute: digestMinute,
		second: 0,
	});
	const minutesSinceDigestTime = now.diff(digestTime, "minutes").minutes;

	if (minutesSinceDigestTime < 0 || minutesSinceDigestTime >= 15) {
		return 0;
	}

	const conversations = await getOrganizationPrivateConversations(bot.organizationId);
	if (conversations.length === 0) return 0;

	const appUrl = env.APP_URL || HOSTED_APP_URL;
	const [{ buildDigestDataForManager }, { complianceExceptionInboxScopesFor }] = await Promise.all([
		import("@/lib/teams/jobs/daily-digest"),
		import("@/lib/approvals/inbox/compliance-exception-inbox"),
	]);
	const complianceScopes = complianceExceptionInboxScopesFor({
		organizationId: bot.organizationId,
		userIds: conversations.map((conv) => conv.userId),
	});

	const results = await Promise.allSettled(
		conversations.map(async (conv) => {
			try {
				// A current manager of at least one current report (#1438).
				const emp = await currentRosterDigestManager(db, {
					organizationId: bot.organizationId,
					userId: conv.userId,
				});

				if (!emp) return false;
				if (await shouldSkipDigestForManager(emp.id, bot.organizationId, bot.digestTimezone)) {
					return false;
				}

				const temporal = await resolveBotTemporalContext({
					userId: conv.userId,
					employeeId: emp.id,
					organizationId: bot.organizationId,
				});
				if (!temporal) return false;

				// Digest delivery is scheduled in the bot timezone, but content uses the recipient's context.
				const digestData: DailyDigestData = await buildDigestDataForManager(
					emp.id,
					bot.organizationId,
					temporal.effectiveTimezone,
					temporal.locale,
					await complianceScopes.of({ userId: conv.userId, employeeId: emp.id }),
				);

				// Build Block Kit message
				const t = await getBotTranslate(temporal.locale);
				const { blocks, text } = buildDailyDigestBlocks(digestData, appUrl, temporal.locale, t);

				await postMessage(bot.botAccessToken, {
					channel: conv.channelId,
					text,
					blocks,
				});

				return true;
			} catch (error) {
				logger.warn({ error, userId: conv.userId }, "Failed to send digest");
				return false;
			}
		}),
	);

	const sent = results.filter((r) => r.status === "fulfilled" && r.value === true).length;

	logger.info(
		{ organizationId: bot.organizationId, digestsSent: sent },
		"Sent Slack daily digests",
	);

	return sent;
}
