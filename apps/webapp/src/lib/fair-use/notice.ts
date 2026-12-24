/**
 * The fair use notice of a self-hosted installation (#2383): when its active
 * users exceeded the limit of the Fair Usage Policy, and in which phase of the
 * policy that puts it. It only informs. Nothing is blocked in any phase.
 */
import { asc, desc, eq, lt, lte, ne } from "drizzle-orm";
import { db } from "@/db";
import { fairUseDailyCount, fairUseNoticeEmail } from "@/db/schema";
import {
	type Instant,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { countActiveUsers, isFairUseLimitApplicable } from "@/lib/installation";
import { createLogger } from "@/lib/logger";
import {
	FAIR_USE_LIMIT,
	GRACE_PERIOD_DAYS,
	NOTIFICATION_PHASE_DAYS,
	TOLERATED_DAYS,
} from "./policy";

const logger = createLogger("FairUseNotice");

export type FairUsePhase = "notification" | "grace" | "graceEnded";

export interface FairUseNotice {
	/** The latest daily count. */
	activeUsers: number;
	countedOn: PlainDate;
	limit: number;
	startedOn: PlainDate;
	phase: FairUsePhase;
	/** The last day of the grace period. */
	gracePeriodEndsOn: PlainDate;
}

/** Days are UTC days, like in the policy and the usage report. */
function dayOf(now: Instant): PlainDate {
	return plainDateAt(now, "UTC");
}

/**
 * The day's active users, for the usage report and the limit alike. The first
 * count of a day is stored and stands, so both always name the same number. An
 * installation without a limit is only counted, not stored.
 */
export async function getDailyActiveUsers(now: Instant): Promise<number> {
	if (!isFairUseLimitApplicable()) return countActiveUsers(now);

	const day = dayOf(now).toString();
	const readStored = async () => {
		const [row] = await db
			.select({ activeUsers: fairUseDailyCount.activeUsers })
			.from(fairUseDailyCount)
			.where(eq(fairUseDailyCount.day, day));
		return row?.activeUsers;
	};
	const stored = await readStored();
	if (stored !== undefined) return stored;

	const activeUsers = await countActiveUsers(now);
	const inserted = await db
		.insert(fairUseDailyCount)
		.values({ day, activeUsers })
		.onConflictDoNothing()
		.returning({ day: fairUseDailyCount.day });
	// Another job stored its count in the meantime.
	if (inserted.length === 0) return (await readStored()) ?? activeUsers;

	const notice = await getFairUseNotice(now);
	if (notice) {
		logger.warn(
			{ activeUsers, limit: notice.limit, phase: notice.phase },
			"Fair use limit exceeded",
		);
	}
	return activeUsers;
}

/**
 * The current notice, or null when there is none. It starts only on evidence for
 * every day: a day without a count (the worker was off) interrupts the run of
 * days. Once started, only a count within the limit ends it.
 */
export async function getFairUseNotice(now: Instant): Promise<FairUseNotice | null> {
	if (!isFairUseLimitApplicable()) return null;

	const counts = await db
		.select()
		.from(fairUseDailyCount)
		.where(lte(fairUseDailyCount.day, dayOf(now).toString()))
		.orderBy(asc(fairUseDailyCount.day));

	let startedOn: PlainDate | null = null;
	let consecutiveDays = 0;
	let latest: { day: PlainDate; activeUsers: number } | null = null;
	for (const row of counts) {
		const day = parsePlainDate(row.day);
		if (row.activeUsers <= FAIR_USE_LIMIT) {
			startedOn = null;
			consecutiveDays = 0;
		} else {
			const followsLatest = latest?.day.add({ days: 1 }).equals(day) ?? false;
			consecutiveDays = followsLatest ? consecutiveDays + 1 : 1;
			if (consecutiveDays > TOLERATED_DAYS) startedOn ??= day;
		}
		latest = { day, activeUsers: row.activeUsers };
	}
	if (!startedOn || !latest) return null;

	const daysSinceStart = startedOn.until(dayOf(now)).days;
	const gracePeriodEndsOn = startedOn.add({
		days: NOTIFICATION_PHASE_DAYS + GRACE_PERIOD_DAYS - 1,
	});
	let phase: FairUsePhase = "graceEnded";
	if (daysSinceStart < NOTIFICATION_PHASE_DAYS) phase = "notification";
	else if (daysSinceStart < NOTIFICATION_PHASE_DAYS + GRACE_PERIOD_DAYS) phase = "grace";

	return {
		activeUsers: latest.activeUsers,
		countedOn: latest.day,
		limit: FAIR_USE_LIMIT,
		startedOn,
		phase,
		gracePeriodEndsOn,
	};
}

/** Deletes the days before the last count within the limit, and emails of an ended notice. */
export async function pruneFairUseHistory(notice: FairUseNotice | null): Promise<void> {
	const [withinLimit] = await db
		.select({ day: fairUseDailyCount.day })
		.from(fairUseDailyCount)
		.where(lte(fairUseDailyCount.activeUsers, FAIR_USE_LIMIT))
		.orderBy(desc(fairUseDailyCount.day))
		.limit(1);
	if (withinLimit) {
		await db.delete(fairUseDailyCount).where(lt(fairUseDailyCount.day, withinLimit.day));
	}
	await db
		.delete(fairUseNoticeEmail)
		.where(
			notice ? ne(fairUseNoticeEmail.noticeStartedOn, notice.startedOn.toString()) : undefined,
		);
}

/** Forgets everything, for an installation the limit does not apply to. */
export async function clearFairUseHistory(): Promise<void> {
	await db.delete(fairUseDailyCount);
	await db.delete(fairUseNoticeEmail);
}
