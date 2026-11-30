/**
 * Maternity Sunday and public-holiday work (§ 6 Abs. 1 MuSchG, #2120, spec #2058): no work on Sundays
 * and on the public holidays of the employee's calendar on the days of a limits period. Pure: judges
 * one employee's planned and recorded work.
 *
 * A restricted day is the whole local day of the organization's calendar zone, the zone shifts are
 * planned in, as for the other maternity limits; time is real elapsed time. Of work across midnight
 * only the hours on a restricted day count. Any time of the work counts, its breaks too: where a break
 * lies is not known.
 *
 * A finding is about a shift, with the work recorded for it, or about work without a shift. The
 * exception (`sunday-holiday-exception.ts`) needs a **substitute day** in each week with restricted
 * hours of the work (CONTEXT.md): in the compliance week (Monday to Sunday), a day other than a Sunday
 * or public holiday without any work, which with the work-free time around it lasts the uninterrupted
 * rest of 11 hours longer. Where it is missing no acknowledgement covers the work, so a finding may
 * depend on work of other days: it then reports where a judged day takes part in its week too.
 */
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import {
	compareInstants,
	comparePlainDates,
	earlierInstant,
	type Instant,
	laterInstant,
	type PlainDate,
	parseInstant,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { workMatchesShift } from "@/lib/scheduling/shift-occasion";
import type { StatutoryAcknowledgementRecord } from "../acknowledgements";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import {
	coveredMinutes,
	exceptionInputsOf,
	localDaysOf,
	overlap,
	shiftOfWork,
	type WorkSpan,
	workBySubject,
	isDayWithin,
	shiftRefOf,
	stillScheduledOf,
} from "./work-spans";
import type { LimitsPeriod } from "./working-time-limits";

export const MATERNITY_SUNDAY_HOLIDAY_KIND = "muschg_sunday_holiday_work";
export const MATERNITY_SUNDAY_HOLIDAY_REFERENCE = "§ 6 Abs. 1 MuSchG";

type SundayHolidayFinding = StatutoryFinding<typeof MATERNITY_SUNDAY_HOLIDAY_KIND>;

export interface SundayHolidayWork {
	readonly finding: SundayHolidayFinding;
	/** No part of the work lies on a judged day: only the missing substitute day of its week does. */
	readonly onlyThroughItsWeek: boolean;
	/**
	 * The work still scheduled in the week that lacks a substitute day, in start order. A publication may
	 * then be what takes it, also when the restricted work itself is done.
	 */
	readonly substituteDayTakenBy: NonNullable<StatutoryFinding["substituteDayTakenBy"]>;
	/** The refs of its restricted work when all of it is recorded; else null. */
	readonly recordedWork: readonly string[] | null;
	/**
	 * The refs of its recorded work an acknowledgement was given for, whatever shift the work belongs to
	 * now: with the shift acknowledged, or without one, the fingerprint is the acknowledged one.
	 */
	readonly documentedBy: (record: StatutoryAcknowledgementRecord) => readonly string[];
}

type ExceptionRecord = Parameters<SundayHolidayWork["documentedBy"]>[0];

interface SundayHolidayInput {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly timezone: string;
	readonly periods: readonly LimitsPeriod[];
	/** The public holidays of the employee's calendar, `YYYY-MM-DD`. */
	readonly holidays: ReadonlySet<string>;
	readonly intervals: readonly YouthWorkInterval[];
	/** The work of the week, when the findings judge other work; default: the same. */
	readonly weekWork?: readonly YouthWorkInterval[];
	/** The uninterrupted rest (§ 4 Abs. 2) in minutes; null when the baseline is missing: no day is known to follow it. */
	readonly minRestOn: (day: PlainDate) => number | null;
	/** Organization-local days judged, `[start, endExclusive)`: report work touching them. */
	readonly judged: { readonly start: string; readonly endExclusive: string };
}

const DAYS_PER_WEEK = 7;
const SUNDAY = 7;

const isRestrictedDay = (day: PlainDate, holidays: ReadonlySet<string>) =>
	day.dayOfWeek === SUNDAY || holidays.has(day.toString());

const spanOf = (day: PlainDate, timezone: string): WorkSpan => {
	const { start, endExclusive } = localDayRange(day.toString(), timezone);
	return { start, end: endExclusive };
};

/** The part of `span` on restricted days of a limits period. */
function restrictedSpans(input: SundayHolidayInput, span: WorkSpan): WorkSpan[] {
	return localDaysOf(span, input.timezone).flatMap((day) => {
		const date = day.toString();
		const limited = input.periods.some((period) =>
			isDayWithin(date, period.startsOn, period.endsOn),
		);
		return limited && isRestrictedDay(day, input.holidays)
			? overlap(spanOf(day, input.timezone), span)
			: [];
	});
}

/** The Monday of a day's compliance week. */
const weekOf = (day: PlainDate) => day.subtract({ days: day.dayOfWeek - 1 });

const daysOfWeek = (monday: PlainDate) =>
	Array.from({ length: DAYS_PER_WEEK }, (_, days) => monday.add({ days }));

/** Whether a day without work follows the uninterrupted rest: the time around it is as much longer. */
function isSubstituteDay(
	input: SundayHolidayInput,
	day: PlainDate,
	work: readonly YouthWorkInterval[],
): boolean {
	const minRest = input.minRestOn(day);
	if (minRest === null || isRestrictedDay(day, input.holidays)) return false;
	const free = spanOf(day, input.timezone);
	if (work.some((piece) => overlap(piece, free).length > 0)) return false;
	const before = work
		.filter((piece) => compareInstants(piece.end, free.start) <= 0)
		.reduce((latest, piece) => Math.max(latest, piece.end.epochMilliseconds), -Infinity);
	const after = work
		.filter((piece) => compareInstants(piece.start, free.end) >= 0)
		.reduce((first, piece) => Math.min(first, piece.start.epochMilliseconds), Infinity);
	const restOutsideDay =
		free.start.epochMilliseconds - before + (after - free.end.epochMilliseconds);
	return restOutsideDay >= minRest * 60_000;
}

/** The work still scheduled on any of `days`, once per shift, with the local days of its own. */
function scheduledOn(
	days: readonly PlainDate[],
	work: readonly YouthWorkInterval[],
	timezone: string,
): SundayHolidayWork["substituteDayTakenBy"] {
	const taking = new Map<string, SundayHolidayWork["substituteDayTakenBy"][number]>();
	for (const piece of work.toSorted((a, b) => compareInstants(a.start, b.start))) {
		const ahead = stillScheduledOf(piece);
		if (!ahead || !days.some((day) => overlap(spanOf(day, timezone), ahead).length > 0)) continue;
		const own = localDaysOf(piece.plannedShift ?? piece, timezone);
		const subjectKey = shiftRefOf(piece);
		taking.set(subjectKey, {
			subjectKey,
			workDays: {
				start: own[0].toString(),
				endExclusive: own[own.length - 1].add({ days: 1 }).toString(),
			},
		});
	}
	return [...taking.values()];
}

const fingerprintOf = (
	input: SundayHolidayInput,
	subjectKey: string,
	pieces: Parameters<typeof exceptionInputsOf>[0],
) =>
	// The week is not in it: a substitute day lost, and one found again, are judged each time.
	statutoryInputFingerprint({
		kind: MATERNITY_SUNDAY_HOLIDAY_KIND,
		employeeId: input.employeeId,
		subjectKey,
		...exceptionInputsOf(
			pieces,
			pieces.flatMap((piece) => restrictedSpans(input, piece)),
			(span) => restrictedSpans(input, span),
		),
	});

/** The times of the shift an acknowledgement was given for; null: for work without one. */
function acknowledgedShiftOf(
	record: ExceptionRecord,
): { readonly start: Instant; readonly end: Instant } | null {
	const { shift } = record.metadata;
	if (typeof shift !== "object" || shift === null) return null;
	const { start, end } = shift as { start?: unknown; end?: unknown };
	return typeof start === "string" && typeof end === "string"
		? { start: parseInstant(start), end: parseInstant(end) }
		: null;
}

/**
 * The recorded restricted work an acknowledgement was given for: that of its work, or that of the time of
 * its shift, while the acknowledged fingerprint is still that of exactly this work in that shift.
 */
function recordedWorkDocumentedBy(
	input: SundayHolidayInput,
	recorded: readonly YouthWorkInterval[],
	record: ExceptionRecord,
): ReadonlySet<string> {
	if (
		record.employeeId !== input.employeeId ||
		record.findingKind !== MATERNITY_SUNDAY_HOLIDAY_KIND
	) {
		return new Set();
	}
	const shift = acknowledgedShiftOf(record);
	const distance = (piece: YouthWorkInterval, from: Instant) =>
		Math.abs(piece.start.epochMilliseconds - from.epochMilliseconds);
	const inItsTime = recorded.filter((piece) =>
		shift ? workMatchesShift(shift, piece) : piece.ref === record.subjectKey,
	);
	// Less, where that fits, the work of another shift that starts nearer to it.
	const nearest = inItsTime.filter(
		(piece) =>
			!shift ||
			!piece.plannedShift ||
			distance(piece, shift.start) <= distance(piece, piece.plannedShift.start),
	);
	for (const candidates of [inItsTime, nearest]) {
		const [first, ...others] = candidates.map((piece) => ({
			...piece,
			plannedShift: shift ? { ref: record.subjectKey, ...shift } : undefined,
		}));
		if (
			first &&
			fingerprintOf(input, record.subjectKey, [first, ...others]) === record.inputFingerprint
		) {
			return new Set(candidates.map((piece) => piece.ref));
		}
	}
	return new Set();
}

export function sundayHolidayWorkOf(input: SundayHolidayInput): SundayHolidayWork[] {
	if (input.periods.length === 0) return [];
	const { timezone } = input;
	const weekWork = (input.weekWork ?? input.intervals).filter(
		(piece) => compareInstants(piece.end, piece.start) > 0,
	);
	const isJudged = (day: PlainDate) =>
		day.toString() >= input.judged.start && day.toString() < input.judged.endExclusive;

	const recorded = input.intervals
		.filter(
			(piece) =>
				piece.recorded &&
				compareInstants(piece.end, piece.start) > 0 &&
				restrictedSpans(input, piece).length > 0,
		)
		.toSorted((a, b) => compareInstants(a.start, b.start));

	return [...workBySubject(input.intervals)].flatMap(
		([subjectKey, pieces]): SundayHolidayWork[] => {
			const restricted = pieces.filter((piece) => restrictedSpans(input, piece).length > 0);
			const spans = restricted.flatMap((piece) => restrictedSpans(input, piece));
			if (spans.length === 0) return [];
			const start = spans.map((span) => span.start).reduce(earlierInstant);
			const end = spans.map((span) => span.end).reduce(laterInstant);

			const weeks = new Map(
				spans
					.flatMap((span) => localDaysOf(span, timezone))
					.map((day) => [weekOf(day).toString(), weekOf(day)]),
			);
			const weeksWithout = [...weeks.values()].filter(
				(monday) => !daysOfWeek(monday).some((day) => isSubstituteDay(input, day, weekWork)),
			);
			// The day before too, where its work is what leaves a free Monday without the rest before it.
			const daysTaken = weeksWithout.flatMap((monday) => {
				const sunday = monday.subtract({ days: 1 });
				const onSunday = spanOf(sunday, timezone);
				const withoutSunday = weekWork.filter((piece) => overlap(piece, onSunday).length === 0);
				return [
					...(isSubstituteDay(input, monday, withoutSunday) ? [sunday] : []),
					...daysOfWeek(monday),
				];
			});
			const ownDaysJudged = pieces.some((piece) => localDaysOf(piece, timezone).some(isJudged));
			if (!ownDaysJudged && !daysTaken.some(isJudged)) return [];

			const workEnd = pieces.map((piece) => piece.end).reduce(laterInstant);
			const ownDays = localDaysOf({ start: pieces[0].start, end: workEnd }, timezone);
			const periodStart = plainDateAt(start, timezone).toString();
			const periodEnd = plainDateAt(end.subtract({ nanoseconds: 1 }), timezone)
				.add({ days: 1 })
				.toString();
			const recordIds = input.periods
				.filter((period) => period.startsOn < periodEnd && periodStart <= period.endsOn)
				.map((period) => period.id);
			const minutes = Math.ceil(coveredMinutes(spans));
			const shift = shiftOfWork(pieces[0]);
			const finding: SundayHolidayFinding = {
				id: statutoryFindingId(MATERNITY_SUNDAY_HOLIDAY_KIND, input.employeeId, subjectKey),
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				domain: "maternity_protection",
				kind: MATERNITY_SUNDAY_HOLIDAY_KIND,
				severity: "critical",
				subjectKey,
				// The days of the forbidden work: within the period's, so for org admins only.
				periodStart,
				periodEnd,
				workDays: {
					start: ownDays[0].toString(),
					endExclusive: ownDays[ownDays.length - 1].add({ days: 1 }).toString(),
				},
				legalReference: MATERNITY_SUNDAY_HOLIDAY_REFERENCE,
				summary: {
					tier: "exceeded",
					used: { unit: "minutes", value: minutes },
					limit: { unit: "minutes", value: 0 },
				},
				adminDetail: {
					facts: {
						protectionRecordIds: recordIds.sort().join(","),
						workStart: start.toString(),
						workEnd: end.toString(),
						// What an acknowledgement is given for, beside the subject's id.
						shiftStart: shift ? shift.start.toString() : null,
						shiftEnd: shift ? shift.end.toString() : null,
						weeksWithoutSubstituteDay: weeksWithout
							.toSorted(comparePlainDates)
							.map(String)
							.join(","),
					},
				},
				inputFingerprint: fingerprintOf(input, subjectKey, pieces),
				acknowledgementKind: "maternity_sunday_holiday_exception",
				blocksPublication: pieces.some((piece) => {
					const ahead = stillScheduledOf(piece);
					return ahead !== null && restrictedSpans(input, ahead).length > 0;
				}),
				coveredMinutes: minutes,
				exceptionUnavailable: weeksWithout.length > 0,
			};
			return [
				{
					finding,
					onlyThroughItsWeek: !ownDaysJudged,
					substituteDayTakenBy: scheduledOn(daysTaken, weekWork, timezone),
					recordedWork: restricted.every((piece) => piece.recorded)
						? restricted.map((piece) => piece.ref)
						: null,
					documentedBy: (record) => {
						const documented = recordedWorkDocumentedBy(input, recorded, record);
						return restricted.flatMap(({ ref }) => (documented.has(ref) ? [ref] : []));
					},
				},
			];
		},
	);
}

/** What an acknowledgement of a finding keeps of its shift, for `documentedBy`; null: work without one. */
export function shiftToAcknowledge(
	finding: Pick<StatutoryFinding, "adminDetail">,
): { readonly start: string; readonly end: string } | null {
	const { shiftStart, shiftEnd } = finding.adminDetail?.facts ?? {};
	return typeof shiftStart === "string" && typeof shiftEnd === "string"
		? { start: shiftStart, end: shiftEnd }
		: null;
}
