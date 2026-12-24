import { type Instant, systemClock } from "@/lib/datetime/temporal-core";
import {
	clearFairUseHistory,
	getFairUseNotice,
	pruneFairUseHistory,
	recordDailyActiveUsers,
} from "@/lib/fair-use/notice";
import { sendFairUseNoticeEmails } from "@/lib/fair-use/notice-emails";
import { isFairUseLimitApplicable } from "@/lib/installation";

export interface FairUseCheckResult {
	applicable: boolean;
	noticeActive: boolean;
	emailsSent: number;
	emailsFailed: number;
}

/**
 * Checks the free limit of the Fair Usage Policy for this installation (#2383).
 * Everything stays local, so it does not depend on TELEMETRY_ENABLED. It runs
 * hourly, but counts once per UTC day: later runs only make up for a count or an
 * email that is still missing.
 */
export async function runFairUseCheck(
	now: Instant = systemClock.nowInstant(),
): Promise<FairUseCheckResult> {
	if (!isFairUseLimitApplicable()) {
		await clearFairUseHistory();
		return { applicable: false, noticeActive: false, emailsSent: 0, emailsFailed: 0 };
	}

	await recordDailyActiveUsers(now);
	const notice = await getFairUseNotice(now);
	await pruneFairUseHistory(notice);
	const emails = notice ? await sendFairUseNoticeEmails(notice, now) : { sent: 0, failed: 0 };
	return {
		applicable: true,
		noticeActive: notice !== null,
		emailsSent: emails.sent,
		emailsFailed: emails.failed,
	};
}
