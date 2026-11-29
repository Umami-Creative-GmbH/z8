/**
 * Which outstanding days a leave notice covers (#2082, spec #2057).
 *
 * A notice covers at most the days it stated, and only days of its own leave year that are still
 * outstanding. Days covered by a notice whose opportunity to take leave HR has documented have the
 * evidence that notice-based expiry (#2084) needs; days covered by a notice without that
 * assessment, and days no notice covers, stay outstanding. Days added after a notice therefore need
 * a new notice and opportunity assessment before any evidence covers them.
 *
 * This module is pure; `leave-notice-store.ts` supplies the notices and the outstanding days.
 */
import { Temporal } from "temporal-polyfill";
import type { VacationBalance } from "./types";
import { roundLeaveDays as round2 } from "./leave-item-key";

/** A leave notice as coverage sees it, whether given outside Z8 or (later) through Z8. */
export interface CoverableLeaveNotice {
	id: string;
	leaveYear: number;
	/** The days the notice asked the employee to take. */
	days: number;
	/** Organization-local delivery date (`YYYY-MM-DD`). */
	deliveredOn: string;
	/** The deadline the notice stated: its last valid instant. */
	deadline: Temporal.Instant;
	/** HR documented the employee's opportunity to take the covered days by the deadline. */
	opportunityDocumented: boolean;
}

export interface NoticeCoverage {
	id: string;
	/** Outstanding days the notice covers with a documented opportunity to take them. */
	coveredDays: number;
	/** Outstanding days the notice covers whose opportunity HR has not documented yet. */
	awaitingOpportunityDays: number;
}

export interface LeaveYearNoticeCoverage {
	leaveYear: number;
	outstandingDays: number;
	coveredDays: number;
	awaitingOpportunityDays: number;
	/** Outstanding days no notice covers: they need a new notice and opportunity assessment. */
	uncoveredDays: number;
	/** Each notice of the leave year, earliest deadline first. */
	notices: NoticeCoverage[];
}

/**
 * The days still outstanding per leave year in a vacation balance: each carried earning year's
 * unexpired remainder, and the vacation year's own remainder.
 */
export function outstandingDaysByLeaveYear(balance: VacationBalance): Map<number, number> {
	const outstanding = new Map<number, number>();
	let carried = 0;
	for (const row of balance.earningYears ?? []) {
		const days = row.expired ? 0 : row.remainingDays;
		carried += days;
		outstanding.set(row.earningYear, round2((outstanding.get(row.earningYear) ?? 0) + days));
	}
	outstanding.set(
		balance.year,
		round2((outstanding.get(balance.year) ?? 0) + Math.max(0, balance.remainingDays - carried)),
	);
	return outstanding;
}

function compareNotices(left: CoverableLeaveNotice, right: CoverableLeaveNotice): number {
	return (
		Temporal.Instant.compare(left.deadline, right.deadline) ||
		left.deliveredOn.localeCompare(right.deliveredOn) ||
		left.id.localeCompare(right.id)
	);
}

/**
 * The coverage of each leave year that has outstanding days or notices, oldest year first.
 * Notices with a documented opportunity cover first, earliest deadline first; notices awaiting an
 * assessment take what is left. Notices never cover the same day twice.
 */
export function leaveNoticeCoverage(
	outstanding: ReadonlyMap<number, number>,
	notices: readonly CoverableLeaveNotice[],
): LeaveYearNoticeCoverage[] {
	const years = new Set<number>(notices.map((notice) => notice.leaveYear));
	for (const [year, days] of outstanding) if (days > 0) years.add(year);
	return [...years]
		.toSorted((a, b) => a - b)
		.map((leaveYear) => {
			const outstandingDays = round2(Math.max(0, outstanding.get(leaveYear) ?? 0));
			const ofYear = notices
				.filter((notice) => notice.leaveYear === leaveYear)
				.toSorted(compareNotices);
			const coverage = new Map(
				ofYear.map((notice) => [
					notice.id,
					{ id: notice.id, coveredDays: 0, awaitingOpportunityDays: 0 },
				]),
			);
			let open = outstandingDays;
			for (const documented of [true, false]) {
				for (const notice of ofYear) {
					if (notice.opportunityDocumented !== documented) continue;
					const take = round2(Math.min(open, Math.max(0, notice.days)));
					open = round2(open - take);
					const entry = coverage.get(notice.id) as NoticeCoverage;
					if (documented) entry.coveredDays = take;
					else entry.awaitingOpportunityDays = take;
				}
			}
			const rows = [...coverage.values()];
			const coveredDays = round2(rows.reduce((sum, row) => sum + row.coveredDays, 0));
			const awaitingOpportunityDays = round2(
				rows.reduce((sum, row) => sum + row.awaitingOpportunityDays, 0),
			);
			return {
				leaveYear,
				outstandingDays,
				coveredDays,
				awaitingOpportunityDays,
				uncoveredDays: open,
				notices: rows,
			};
		});
}

/** A notice as the HR coverage view weighs it against the expiry engine. */
export interface WeighedLeaveNotice extends CoverableLeaveNotice {
	/** Days of its leave year used since its delivery: the notice no longer covers them. */
	usedSinceDelivery: number;
	/** The notice already expired days (#2084): it covers nothing more. */
	spent: boolean;
}

/**
 * The coverage HR sees, aligned with the expiry engine (`applyNoticeDeadlines`). In the vacation
 * year `year`, a documented notice whose deadline falls in that year covers exactly the days the
 * balance dates under it (`dated`). Other usable notices (deadline in a later year, or awaiting
 * an opportunity assessment) are projected onto what is left, each at most its days less those used
 * since delivery. A spent notice, one whose deadline is not after its leave year (ADR 0010) and
 * one whose deadline year has passed cover nothing.
 */
export function engineAlignedLeaveNoticeCoverage(input: {
	year: number;
	timezone: string;
	outstanding: ReadonlyMap<number, number>;
	/** Remaining days the balance dates under each notice. */
	dated: ReadonlyMap<string, number>;
	notices: readonly WeighedLeaveNotice[];
}): LeaveYearNoticeCoverage[] {
	const deadlineYear = (notice: CoverableLeaveNotice) =>
		notice.deadline.toZonedDateTimeISO(input.timezone).year;
	const engineDates = (notice: WeighedLeaveNotice) =>
		notice.opportunityDocumented &&
		deadlineYear(notice) === input.year &&
		notice.leaveYear < input.year;
	const usable = input.notices.filter(
		(notice) =>
			!notice.spent &&
			deadlineYear(notice) > notice.leaveYear &&
			deadlineYear(notice) >= input.year,
	);
	const projected = leaveNoticeCoverage(
		new Map(
			[...new Set([...input.outstanding.keys(), ...usable.map((notice) => notice.leaveYear)])].map(
				(leaveYear) => {
					const dated = usable
						.filter((notice) => notice.leaveYear === leaveYear && engineDates(notice))
						.reduce((sum, notice) => sum + (input.dated.get(notice.id) ?? 0), 0);
					return [leaveYear, round2((input.outstanding.get(leaveYear) ?? 0) - dated)];
				},
			),
		),
		usable
			.filter((notice) => !engineDates(notice))
			.map((notice) => ({
				...notice,
				days: round2(Math.max(0, notice.days - notice.usedSinceDelivery)),
			})),
	);
	const years = new Set([
		...projected.map((row) => row.leaveYear),
		...input.notices.map((notice) => notice.leaveYear),
	]);
	return [...years]
		.toSorted((a, b) => a - b)
		.map((leaveYear) => {
			const row = projected.find((entry) => entry.leaveYear === leaveYear);
			const notices = input.notices
				.filter((notice) => notice.leaveYear === leaveYear)
				.toSorted(compareNotices)
				.map((notice): NoticeCoverage =>
					usable.includes(notice) && engineDates(notice)
						? {
								id: notice.id,
								coveredDays: round2(input.dated.get(notice.id) ?? 0),
								awaitingOpportunityDays: 0,
							}
						: (row?.notices.find((entry) => entry.id === notice.id) ?? {
								id: notice.id,
								coveredDays: 0,
								awaitingOpportunityDays: 0,
							}),
				);
			const coveredDays = round2(notices.reduce((sum, entry) => sum + entry.coveredDays, 0));
			const awaitingOpportunityDays = round2(
				notices.reduce((sum, entry) => sum + entry.awaitingOpportunityDays, 0),
			);
			const outstandingDays = round2(Math.max(0, input.outstanding.get(leaveYear) ?? 0));
			return {
				leaveYear,
				outstandingDays,
				coveredDays,
				awaitingOpportunityDays,
				uncoveredDays: round2(Math.max(0, outstandingDays - coveredDays - awaitingOpportunityDays)),
				notices,
			};
		})
		.filter((row) => row.outstandingDays > 0 || row.notices.length > 0);
}
