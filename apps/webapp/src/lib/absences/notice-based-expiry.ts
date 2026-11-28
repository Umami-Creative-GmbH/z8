/**
 * Notice-based expiry (#2084, spec #2057): German-protected leave lapses only where a leave notice
 * asked the employee to take it and warned of the lapse, and HR documented the employee's
 * opportunity to take the covered days by the notice's deadline.
 *
 * This module is pure. It carves the days such a notice covers out of an earning-year row as their
 * own leave item carrying the notice's deadline, so the balance reader, the charge order, timely
 * pending requests (#2081) and the expiry job treat them like any leave with an established
 * deadline. Days no notice covers stay undated and outstanding.
 */
import { Temporal } from "temporal-polyfill";
import type { EarningYearLeave, NoticeDeadline } from "./earning-year-leave";
import { leaveNoticeCoverage } from "./leave-notice-coverage";
import { LEAVE_REVIEW_KEY_PREFIX } from "./vacation-calculator";

/** A leave notice with a documented opportunity to take the days it covers. */
export interface NoticeExpiryEvidence {
	source: NoticeDeadline["source"];
	noticeId: string;
	leaveYear: number;
	/** The days the notice asked the employee to take: the most it can ever cover. */
	days: number;
	/** Organization-local delivery date (`YYYY-MM-DD`). */
	deliveredOn: string;
	/** The notice's deadline: its last valid instant. */
	deadline: Temporal.Instant;
}

/** A recorded notice-based expiry of one earning-year row. */
export interface NoticeExpiryDebit {
	leaveId: string;
	source: NoticeDeadline["source"];
	noticeId: string;
	coveredDays: number;
	expiredDays: number;
	deadline: Temporal.Instant;
}

/** The key prefix of the days a leave notice covers on an earning-year row; never a row id. */
export const NOTICE_LEAVE_KEY_PREFIX = "notice:";

export function noticeLeaveKey(
	notice: { source: NoticeDeadline["source"]; noticeId: string },
	rowId: string,
): string {
	return `${NOTICE_LEAVE_KEY_PREFIX}${notice.source}:${notice.noticeId}:${rowId}`;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Splits German-protected earning-year rows by the leave notices that cover them. A notice applies
 * to the row of its leave year whose receiving year holds the notice's organization-local
 * deadline, so its days are never carried past that year-end. Per row, in order:
 * 1. each recorded expiry keeps the covered days the employee used (covered − expired) under its
 *    notice's deadline, already debited;
 * 2. notices without a recorded expiry cover the remaining days (`leaveNoticeCoverage`: at most
 *    their own days, earliest deadline first, never a day twice);
 * 3. the rest stays undated under the row's own key.
 * A notice with a recorded expiry on any row is spent. Rows of any other protection, and keys that
 * are not row ids, pass through unchanged.
 */
export function applyNoticeDeadlines<T extends EarningYearLeave>(
	rows: readonly T[],
	input: {
		receivingYear: number;
		timezone: string;
		notices: readonly NoticeExpiryEvidence[];
		debits: readonly NoticeExpiryDebit[];
	},
): T[] {
	const noticeRef = (notice: { source: string; noticeId: string }) =>
		`${notice.source}:${notice.noticeId}`;
	const spent = new Set(input.debits.map(noticeRef));
	const openDays = new Map(
		input.notices
			.filter(
				(notice) =>
					!spent.has(noticeRef(notice)) &&
					notice.deadline.toZonedDateTimeISO(input.timezone).year === input.receivingYear,
			)
			.map((notice) => [noticeRef(notice), notice]),
	);
	const remaining = new Map([...openDays].map(([ref, notice]) => [ref, notice.days]));
	return rows.flatMap((row): T[] => {
		// A confirmed continuous incapacity (#2085) already dates the whole row.
		if (row.protection !== "german_protection" || row.notice || row.incapacityExpiry) return [row];
		const items: T[] = [];
		let base = row.capacity;
		const dated = (
			notice: { source: NoticeDeadline["source"]; noticeId: string; deadline: Temporal.Instant },
			capacity: number,
			debited: boolean,
		): T => ({
			...row,
			key: noticeLeaveKey(notice, row.key),
			capacity,
			notice: {
				source: notice.source,
				noticeId: notice.noticeId,
				deadline: notice.deadline,
				debited,
			},
		});
		for (const debit of input.debits
			.filter((entry) => entry.leaveId === row.key)
			.toSorted((a, b) => Temporal.Instant.compare(a.deadline, b.deadline))) {
			const take = round2(Math.min(Math.max(0, debit.coveredDays - debit.expiredDays), base));
			base = round2(base - take);
			if (take > 0) items.push(dated(debit, take, true));
		}
		const ofYear = [...openDays.values()].filter(
			(notice) =>
				notice.leaveYear === row.earningYear && (remaining.get(noticeRef(notice)) ?? 0) > 0,
		);
		const [coverage] = leaveNoticeCoverage(
			new Map([[row.earningYear, base]]),
			ofYear.map((notice) => ({
				id: noticeRef(notice),
				leaveYear: notice.leaveYear,
				days: remaining.get(noticeRef(notice)) ?? 0,
				deliveredOn: notice.deliveredOn,
				deadline: notice.deadline,
				opportunityDocumented: true,
			})),
		);
		for (const covered of coverage?.notices ?? []) {
			if (covered.coveredDays <= 0) continue;
			const notice = openDays.get(covered.id) as NoticeExpiryEvidence;
			remaining.set(covered.id, round2((remaining.get(covered.id) ?? 0) - covered.coveredDays));
			base = round2(base - covered.coveredDays);
			items.push(dated(notice, covered.coveredDays, false));
		}
		if (base > 0 || !items.length) items.push({ ...row, capacity: base });
		return items;
	});
}

/** The earning-year row id behind a leave item key: a row id, or a review or notice item of it. */
export function earningYearRowId(key: string): string {
	if (key.startsWith(NOTICE_LEAVE_KEY_PREFIX)) return key.slice(key.lastIndexOf(":") + 1);
	if (key.startsWith(LEAVE_REVIEW_KEY_PREFIX)) return key.slice(LEAVE_REVIEW_KEY_PREFIX.length);
	return key;
}
