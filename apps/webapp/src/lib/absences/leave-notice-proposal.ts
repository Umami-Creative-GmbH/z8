/**
 * What Z8 proposes for a Z8 leave notice (#2083, spec #2057): for each leave year with outstanding
 * days, those days and a deadline HR then confirms (or changes) with its basis before sending.
 *
 * The proposed deadline is the first of these organization-local dates that is still ahead:
 * the deadline the earning-year leave's policy configured, the end of the statutory carryover
 * period (31 March) for last year's leave, the end of the current year, and the end of the next
 * carryover period, each only after the leave year (ADR 0010): this year's own leave is proposed
 * the end of next year's carryover period. Pure.
 */
import { Temporal } from "temporal-polyfill";

export interface LeaveNoticeProposal {
	leaveYear: number;
	outstandingDays: number;
	/** Organization-local date (`YYYY-MM-DD`); the notice's deadline is valid through its end. */
	proposedDeadline: string;
}

export function proposeLeaveNotices(input: {
	/** Outstanding days per leave year. */
	outstanding: ReadonlyMap<number, number>;
	/** The deadline the policy configured for carried leave of a leave year, as a local date. */
	configuredDeadlines: ReadonlyMap<number, Temporal.PlainDate>;
	/** Organization-local today. */
	today: Temporal.PlainDate;
}): LeaveNoticeProposal[] {
	const year = input.today.year;
	return [...input.outstanding]
		.filter(([, days]) => days > 0)
		.toSorted(([a], [b]) => a - b)
		.map(([leaveYear, outstandingDays]) => {
			const candidates = [
				input.configuredDeadlines.get(leaveYear),
				leaveYear === year - 1 ? Temporal.PlainDate.from({ year, month: 3, day: 31 }) : undefined,
				Temporal.PlainDate.from({ year, month: 12, day: 31 }),
				Temporal.PlainDate.from({ year: year + 1, month: 3, day: 31 }),
			];
			// Only a deadline after the leave year can date its days (ADR 0010).
			const proposed = candidates.find(
				(candidate): candidate is Temporal.PlainDate =>
					candidate !== undefined &&
					candidate.year > leaveYear &&
					Temporal.PlainDate.compare(candidate, input.today) > 0,
			) as Temporal.PlainDate;
			return { leaveYear, outstandingDays, proposedDeadline: proposed.toString() };
		});
}
