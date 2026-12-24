import { and, eq, notExists } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import { fairUseNoticeEmail } from "@/db/schema";
import { getDefaultAppBaseUrl } from "@/lib/app-url";
import { isAccountBanned } from "@/lib/auth/account-ban";
import { dateFromInstant, type Instant } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { loadEmailTranslator } from "@/lib/email/email-i18n";
import { sendEmail } from "@/lib/email/email-service";
import { renderFairUseNotice } from "@/lib/email/render";
import { fairUseNoticeSubject } from "@/lib/email/templates/fair-use-notice";
import { createLogger } from "@/lib/logger";
import { resolveRecipientNotificationLocale } from "@/lib/notifications/recipient-locale";
import type { FairUseNotice } from "./notice";

const logger = createLogger("FairUseNotice");

type EmailedPhase = "notification" | "grace";
type Administrator = { id: string; name: string; email: string };

/**
 * Emails the notice to every platform administrator who has not got the email
 * of its phase yet, with the installation's own mail settings. An email that
 * could not be sent is tried again at the next check.
 */
export async function sendFairUseNoticeEmails(
	notice: FairUseNotice,
	now: Instant,
): Promise<{ sent: number; failed: number }> {
	const { phase } = notice;
	const result = { sent: 0, failed: 0 };
	// The notice keeps standing after the grace period, but no further email goes out.
	if (phase === "graceEnded") return result;

	const accounts = await db
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
		})
		.from(user)
		.where(
			and(
				eq(user.role, "admin"),
				notExists(
					db
						.select({ userId: fairUseNoticeEmail.userId })
						.from(fairUseNoticeEmail)
						.where(
							and(
								eq(fairUseNoticeEmail.noticeStartedOn, notice.startedOn.toString()),
								eq(fairUseNoticeEmail.phase, phase),
								eq(fairUseNoticeEmail.userId, user.id),
							),
						),
				),
			),
		);

	for (const administrator of accounts) {
		try {
			const outcome = await sendOnce(administrator, notice, phase, now);
			if (outcome === "sent") result.sent += 1;
			if (outcome === "failed") result.failed += 1;
		} catch (error) {
			result.failed += 1;
			logger.warn({ error, userId: administrator.id, phase }, "Failed to send fair use email");
		}
	}
	return result;
}

async function sendOnce(
	administrator: Administrator,
	notice: FairUseNotice,
	phase: EmailedPhase,
	now: Instant,
): Promise<"sent" | "skipped" | "failed"> {
	const startedOn = notice.startedOn.toString();
	const translator = await loadEmailTranslator(
		await resolveRecipientNotificationLocale({ userId: administrator.id }),
	);
	const html = await renderFairUseNotice(
		{
			userName: administrator.name || administrator.email,
			phase,
			activeUsers: notice.activeUsers,
			limit: notice.limit,
			gracePeriodEndsOn: formatPlainDate(notice.gracePeriodEndsOn, translator.locale, "dateMedium"),
			platformAdminUrl: `${getDefaultAppBaseUrl()}/platform-admin`,
		},
		translator,
	);

	// The row reserves the email while it is sent: a check running at the same time
	// waits here and then finds it. After a failure or a crash the row is gone
	// and the email is tried again: a rare repeat is better than an email that never comes.
	return db.transaction(async (tx) => {
		// Emails to others can take a while: the account may have changed since it was listed.
		const [current] = await tx
			.select({
				role: user.role,
				email: user.email,
				banned: user.banned,
				banExpires: user.banExpires,
			})
			.from(user)
			.where(eq(user.id, administrator.id));
		if (current?.role !== "admin" || isAccountBanned(current)) return "skipped";

		const [reserved] = await tx
			.insert(fairUseNoticeEmail)
			.values({
				noticeStartedOn: startedOn,
				phase,
				userId: administrator.id,
				sentAt: dateFromInstant(now),
			})
			.onConflictDoNothing()
			.returning({ userId: fairUseNoticeEmail.userId });
		if (!reserved) return "skipped";

		const { success } = await sendEmail(
			{
				to: current.email,
				subject: fairUseNoticeSubject(translator.t, phase),
				html,
				idempotencyKey: `fair-use-${startedOn}-${phase}-${administrator.id}`,
			},
			{ durable: true },
		);
		if (success) return "sent";
		// sendEmail has logged why, or no mail settings are configured yet.
		await tx
			.delete(fairUseNoticeEmail)
			.where(
				and(
					eq(fairUseNoticeEmail.noticeStartedOn, startedOn),
					eq(fairUseNoticeEmail.phase, phase),
					eq(fairUseNoticeEmail.userId, administrator.id),
				),
			);
		return "failed";
	});
}
