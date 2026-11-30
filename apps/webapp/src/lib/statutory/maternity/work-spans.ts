/**
 * Spans of work, for the maternity rules that judge work by the hours or days it lies in (night work,
 * Sundays and public holidays): pure, in real elapsed time, on local days of the organization's zone.
 */
import {
	compareInstants,
	earlierInstant,
	type Instant,
	laterInstant,
	type PlainDate,
	parseInstant,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import type { StatutoryFinding } from "../finding";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";

export interface WorkSpan {
	readonly start: Instant;
	readonly end: Instant;
}

/** Whether a day (`YYYY-MM-DD`) lies from `first` to `last`, both inclusive. */
export const isDayWithin = (day: string, first: string, last: string) =>
	first <= day && day <= last;

/** The shift a piece of work belongs to, else the work itself. */
export const shiftRefOf = (piece: YouthWorkInterval) => piece.plannedShift?.ref ?? piece.ref;

/**
 * The part of a piece of work that is still planned, and so what a publication can let go live: all of
 * a shift, the time still ahead of one she is clocked in on, nothing of other work.
 */
export function stillScheduledOf(piece: YouthWorkInterval): WorkSpan | null {
	if (piece.recorded) return null;
	return piece.inProgress ? (piece.stillScheduled ?? null) : piece;
}

/** The step of minutes outside a shift, or without one, an acknowledgement is given in. */
const EXCEPTION_STEP_MINUTES = 15;
const toStep = (minutes: number) =>
	Math.ceil(minutes / EXCEPTION_STEP_MINUTES) * EXCEPTION_STEP_MINUTES;

/** The common part of two spans: one span, or none. */
export function overlap(a: WorkSpan, b: WorkSpan): WorkSpan[] {
	const span = { start: laterInstant(a.start, b.start), end: earlierInstant(a.end, b.end) };
	return compareInstants(span.start, span.end) < 0 ? [span] : [];
}

export function localDaysOf(span: WorkSpan, timezone: string): PlainDate[] {
	const last = plainDateAt(span.end.subtract({ nanoseconds: 1 }), timezone);
	const days: PlainDate[] = [];
	for (
		let day = plainDateAt(span.start, timezone);
		last.since(day).sign >= 0;
		day = day.add({ days: 1 })
	) {
		days.push(day);
	}
	return days;
}

/** The exact minutes covered by `spans`, time covered twice counted once. */
export function coveredMinutes(spans: readonly WorkSpan[]): number {
	let total = 0;
	let reach = Number.NEGATIVE_INFINITY;
	for (const span of spans.toSorted((a, b) => compareInstants(a.start, b.start))) {
		const end = span.end.epochMilliseconds;
		total += Math.max(0, end - Math.max(span.start.epochMilliseconds, reach));
		reach = Math.max(reach, end);
	}
	return total / 60_000;
}

/**
 * `work` without what is only planned in shifts that do not count (drafts not going live): their time
 * ahead. What was recorded in their time still belongs to them, as everywhere, so that it keeps its
 * subject and what was acknowledged for it. Work she is clocked in on counts until `now`.
 */
export function withoutUncountedPlans(
	work: readonly YouthWorkInterval[],
	input: {
		/** `shift:<id>` of the shifts that count. */
		readonly counted: ReadonlySet<string>;
		readonly now: Instant;
		/** The working minutes of time she is clocked in for. */
		readonly workMinutes: (grossMinutes: number, start: Instant) => number;
	},
): YouthWorkInterval[] {
	return work.flatMap((piece): YouthWorkInterval[] => {
		if (piece.recorded || input.counted.has(shiftRefOf(piece))) return [piece];
		if (!piece.inProgress) return [];
		if (!piece.plannedShift) return [piece];
		const end = laterInstant(input.now, piece.start);
		const gross = piece.start.until(end).total({ unit: "minutes" });
		return [
			{
				...piece,
				end,
				workMinutes: input.workMinutes(gross, piece.start),
				stillScheduled: undefined,
			},
		];
	});
}

/** The pieces of each shift, with the work recorded for it, or of work without a shift; in start order. */
export function workBySubject(
	intervals: readonly YouthWorkInterval[],
): Map<string, readonly [YouthWorkInterval, ...YouthWorkInterval[]]> {
	const subjects = new Map<string, [YouthWorkInterval, ...YouthWorkInterval[]]>();
	for (const piece of intervals
		.filter((interval) => compareInstants(interval.end, interval.start) > 0)
		.toSorted((a, b) => compareInstants(a.start, b.start))) {
		const subjectKey = shiftRefOf(piece);
		const pieces = subjects.get(subjectKey);
		if (pieces) pieces.push(piece);
		else subjects.set(subjectKey, [piece]);
	}
	return subjects;
}

/** The shift work belongs to, or that is the work; null: work without one. */
export const shiftOfWork = (first: YouthWorkInterval): WorkSpan | null =>
	first.plannedShift ?? (first.recorded || first.inProgress ? null : first);

/**
 * What an acknowledgement of forbidden work depends on (as for a youth sector exception). Of a shift:
 * its exact times, its forbidden time, and how much forbidden work lies outside it, in started quarters
 * of an hour, so it stays current while the shift is worked as planned. Of work without a shift: its
 * start and its forbidden work in started quarters of an hour.
 */
export function exceptionInputsOf(
	[first]: readonly [YouthWorkInterval, ...YouthWorkInterval[]],
	spans: readonly WorkSpan[],
	forbiddenSpans: (span: WorkSpan) => readonly WorkSpan[],
) {
	const shift = shiftOfWork(first);
	if (!shift) return { start: first.start, covered: toStep(coveredMinutes(spans)) };
	const inside = spans.flatMap((span) => overlap(span, shift));
	return {
		start: shift.start,
		end: shift.end,
		inShift: forbiddenSpans(shift).map((span) => [span.start, span.end]),
		outside: toStep(coveredMinutes(spans) - coveredMinutes(inside)),
	};
}

/** When the work of a finding lies in its forbidden hours: from the first to the last minute. */
export function forbiddenWorkOf(finding: Pick<StatutoryFinding, "adminDetail">): WorkSpan {
	const { workStart, workEnd } = finding.adminDetail?.facts ?? {};
	return { start: parseInstant(String(workStart)), end: parseInstant(String(workEnd)) };
}
