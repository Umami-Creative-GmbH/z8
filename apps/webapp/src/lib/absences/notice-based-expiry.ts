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
import { leaveItemKey, roundLeaveDays as round2 } from "./leave-item-key";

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
	/**
	 * Days of the leave year used from the delivery date until the start of the receiving year
	 * that holds the deadline: the notice no longer covers them.
	 */
	usedBeforeYear?: number;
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

/**
 * Splits German-protected earning-year rows by the leave notices that cover them. A notice applies
 * to the row of its leave year whose receiving year holds the notice's organization-local
 * deadline, so its days are never carried past that year-end; a notice whose deadline falls in its
 * own leave year therefore dates nothing (ADR 0010). Per row, in order:
 * 1. each recorded expiry keeps the covered days the employee used (covered − expired) under its
 *    notice's deadline, already debited;
 * 2. notices without a recorded expiry, earliest deadline first, cover days still outstanding when
 *    they were delivered: at most their own days less the days of their leave year used since
 *    delivery in earlier years (`usedBeforeYear`), and never the row's days already used before
 *    delivery (`usedBeforeDelivery`). Days added after delivery are not covered. A notice item takes
 *    only charges from its delivery date on (`availableFrom`);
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
		/**
		 * Each row's days charged before an organization-local date of the receiving year, in the
		 * charge order without notices. Without it, no usage before delivery is known.
		 */
		usedBeforeDelivery?: (deliveredOn: string) => ReadonlyMap<string, number>;
	},
): T[] {
	const noticeRef = (notice: { source: string; noticeId: string }) =>
		`${notice.source}:${notice.noticeId}`;
	const spent = new Set(input.debits.map(noticeRef));
	const yearStart = `${input.receivingYear}-01-01`;
	const open = input.notices
		.filter(
			(notice) =>
				!spent.has(noticeRef(notice)) &&
				notice.deadline.toZonedDateTimeISO(input.timezone).year === input.receivingYear &&
				input.receivingYear > notice.leaveYear,
		)
		.toSorted(
			(a, b) =>
				Temporal.Instant.compare(a.deadline, b.deadline) ||
				a.deliveredOn.localeCompare(b.deliveredOn) ||
				noticeRef(a).localeCompare(noticeRef(b)),
		);
	const remaining = new Map(
		open.map((notice) => [
			noticeRef(notice),
			round2(Math.max(0, notice.days - (notice.usedBeforeYear ?? 0))),
		]),
	);
	return rows.flatMap((row): T[] => {
		// A confirmed continuous incapacity (#2085) already dates the whole row.
		if (row.protection !== "german_protection" || row.notice || row.incapacityExpiry) return [row];
		const items: T[] = [];
		let base = row.capacity;
		const dated = (
			notice: { source: NoticeDeadline["source"]; noticeId: string; deadline: Temporal.Instant },
			capacity: number,
			debited: boolean,
			availableFrom?: string,
		): T => ({
			...row,
			key: leaveItemKey({
				kind: "notice",
				source: notice.source,
				noticeId: notice.noticeId,
				rowId: row.key,
			}),
			capacity,
			notice: {
				source: notice.source,
				noticeId: notice.noticeId,
				deadline: notice.deadline,
				debited,
			},
			...(availableFrom ? { availableFrom } : {}),
		});
		for (const debit of input.debits
			.filter((entry) => entry.leaveId === row.key)
			.toSorted((a, b) => Temporal.Instant.compare(a.deadline, b.deadline))) {
			const take = round2(Math.min(Math.max(0, debit.coveredDays - debit.expiredDays), base));
			base = round2(base - take);
			if (take > 0) items.push(dated(debit, take, true));
		}
		let covered = 0;
		for (const notice of open) {
			if (notice.leaveYear !== row.earningYear) continue;
			const ref = noticeRef(notice);
			const inYear = notice.deliveredOn >= yearStart;
			const usedBefore = inYear
				? (input.usedBeforeDelivery?.(notice.deliveredOn).get(row.key) ?? 0)
				: 0;
			const take = round2(
				Math.min(remaining.get(ref) ?? 0, Math.max(0, base - usedBefore - covered)),
			);
			if (take <= 0) continue;
			remaining.set(ref, round2((remaining.get(ref) ?? 0) - take));
			covered = round2(covered + take);
			items.push(dated(notice, take, false, inYear ? notice.deliveredOn : undefined));
		}
		base = round2(base - covered);
		if (base > 0 || !items.length) items.push({ ...row, capacity: base });
		return items;
	});
}
