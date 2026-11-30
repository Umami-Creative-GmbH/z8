/**
 * Maternity night work (§ 5 MuSchG, #2119, spec #2058): no work from 20:00 to 06:00 on the days of a
 * limits period. Pure: judges one employee's planned and recorded work.
 *
 * Two kinds, so that an exception covers exactly its hours: **evening work** from 20:00 to 22:00, which
 * the exception of § 28 may allow (`evening-exception.ts`), and **night work** from 22:00 to 06:00,
 * which no acknowledgement covers (a § 29 authorization will, #2121). A shift in both is two findings.
 *
 * The hours are wall times of the organization's calendar zone, the zone shifts are planned in, as for
 * the other maternity limits; time is real elapsed time, so a DST change counts the hours really
 * worked. Only hours on a limits period's days count: of a night shift into its first day, or out of
 * its last, the hours inside. Any time of the work counts, its breaks too: where a break lies is not
 * known, and a guess must not hide work at night.
 *
 * A finding is about a shift, with the work recorded for it, or about work without a shift. Time still
 * scheduled in these hours blocks publication, also the rest of a shift being worked; work done never does.
 */
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import {
	compareInstants,
	earlierInstant,
	type Instant,
	laterInstant,
	type PlainDate,
	parseInstant,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import { type LimitsPeriod, shiftRefOf, stillScheduledOf } from "./working-time-limits";

export const MATERNITY_EVENING_WORK_KIND = "muschg_evening_work";
export const MATERNITY_NIGHT_WORK_KIND = "muschg_night_work";
export type MaternityNightWorkKind =
	| typeof MATERNITY_EVENING_WORK_KIND
	| typeof MATERNITY_NIGHT_WORK_KIND;

export const MATERNITY_NIGHT_WORK_REFERENCE = "§ 5 Abs. 1 MuSchG";

/** The `maternity_protection` baselines of § 5 in force on a day, as minutes after local midnight. */
export interface NightHours {
	/** 20:00. */
	readonly startMinute: number;
	/** 22:00: the end of what § 28 may allow. */
	readonly eveningEndMinute: number;
	/** 06:00. */
	readonly endMinute: number;
}

interface Span {
	readonly start: Instant;
	readonly end: Instant;
}

/** The step of minutes outside a shift, or without one, an acknowledgement is given in. */
const EXCEPTION_STEP_MINUTES = 15;
const toStep = (minutes: number) =>
	Math.ceil(minutes / EXCEPTION_STEP_MINUTES) * EXCEPTION_STEP_MINUTES;

/** The instant of a local day's minute. */
const localMinute = (day: PlainDate, minute: number, timezone: string): Instant =>
	day.toZonedDateTime({ timeZone: timezone, plainTime: plainTimeOf(minute) }).toInstant();

const plainTimeOf = (minute: number) => ({ hour: Math.floor(minute / 60), minute: minute % 60 });

function overlap(a: Span, b: Span): Span[] {
	const span = { start: laterInstant(a.start, b.start), end: earlierInstant(a.end, b.end) };
	return compareInstants(span.start, span.end) < 0 ? [span] : [];
}

function localDaysOf(span: Span, timezone: string): PlainDate[] {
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
function coveredMinutes(spans: readonly Span[]): number {
	let total = 0;
	let reach = Number.NEGATIVE_INFINITY;
	for (const span of spans.toSorted((a, b) => compareInstants(a.start, b.start))) {
		const end = span.end.epochMilliseconds;
		total += Math.max(0, end - Math.max(span.start.epochMilliseconds, reach));
		reach = Math.max(reach, end);
	}
	return total / 60_000;
}

interface NightWorkInput {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly timezone: string;
	readonly periods: readonly LimitsPeriod[];
	readonly intervals: readonly YouthWorkInterval[];
	/** Null on a day a baseline is missing: it is not judged. */
	readonly hoursOn: (day: PlainDate) => NightHours | null;
	/** Organization-local days judged, `[start, endExclusive)`: report work touching them. */
	readonly judged: { readonly start: string; readonly endExclusive: string };
}

/** The hours of a kind inside `span`, on the days of a limits period. */
function forbiddenSpans(input: NightWorkInput, kind: MaternityNightWorkKind, span: Span): Span[] {
	const { timezone } = input;
	return localDaysOf(span, timezone).flatMap((day) => {
		const date = day.toString();
		const hours = input.periods.some((period) => period.startsOn <= date && date <= period.endsOn)
			? input.hoursOn(day)
			: null;
		if (!hours) return [];
		const bounds = localDayRange(date, timezone);
		const minute = (value: number) => localMinute(day, value, timezone);
		const forbidden: Span[] =
			kind === MATERNITY_EVENING_WORK_KIND
				? [{ start: minute(hours.startMinute), end: minute(hours.eveningEndMinute) }]
				: [
						{ start: bounds.start, end: minute(hours.endMinute) },
						{ start: minute(hours.eveningEndMinute), end: bounds.endExclusive },
					];
		return forbidden.flatMap((part) => overlap(part, span));
	});
}

/**
 * What an acknowledgement of evening work depends on (as for a youth sector exception). Of a shift: its
 * exact times, its hours in the evening, and how much evening work lies outside it, in started
 * quarters of an hour, so it stays current while the shift is worked as planned. Of work without a
 * shift: its start and its evening work in started quarters of an hour.
 */
function eveningFingerprint(
	input: NightWorkInput,
	subjectKey: string,
	pieces: readonly YouthWorkInterval[],
	spans: readonly Span[],
): string {
	const [first] = pieces;
	const shift = first.plannedShift ?? (first.recorded || first.inProgress ? null : first);
	const common = {
		kind: MATERNITY_EVENING_WORK_KIND,
		employeeId: input.employeeId,
		subjectKey,
	};
	if (!shift) {
		return statutoryInputFingerprint({
			...common,
			start: first.start,
			covered: toStep(coveredMinutes(spans)),
		});
	}
	const inside = spans.flatMap((span) => overlap(span, shift));
	return statutoryInputFingerprint({
		...common,
		start: shift.start,
		end: shift.end,
		evening: forbiddenSpans(input, MATERNITY_EVENING_WORK_KIND, shift).map((span) => [
			span.start,
			span.end,
		]),
		outside: toStep(coveredMinutes(spans) - coveredMinutes(inside)),
	});
}

export function nightWorkFindingsOf(
	input: NightWorkInput,
): StatutoryFinding<MaternityNightWorkKind>[] {
	if (input.periods.length === 0) return [];
	const subjects = new Map<string, YouthWorkInterval[]>();
	for (const piece of input.intervals
		.filter((interval) => compareInstants(interval.end, interval.start) > 0)
		.toSorted((a, b) => compareInstants(a.start, b.start))) {
		const subjectKey = shiftRefOf(piece);
		subjects.set(subjectKey, [...(subjects.get(subjectKey) ?? []), piece]);
	}
	const isJudged = (day: PlainDate) =>
		day.toString() >= input.judged.start && day.toString() < input.judged.endExclusive;

	return [...subjects].flatMap(([subjectKey, pieces]) => {
		if (!pieces.some((piece) => localDaysOf(piece, input.timezone).some(isJudged))) return [];
		const workEnd = pieces.map((piece) => piece.end).reduce(laterInstant);
		const ownDays = localDaysOf({ start: pieces[0].start, end: workEnd }, input.timezone);
		// Whatever part of the work lies in a period.
		const workDays = {
			start: ownDays[0].toString(),
			endExclusive: ownDays[ownDays.length - 1].add({ days: 1 }).toString(),
		};
		return ([MATERNITY_EVENING_WORK_KIND, MATERNITY_NIGHT_WORK_KIND] as const).flatMap(
			(kind): StatutoryFinding<MaternityNightWorkKind>[] => {
				const spans = pieces.flatMap((piece) => forbiddenSpans(input, kind, piece));
				if (spans.length === 0) return [];
				const evening = kind === MATERNITY_EVENING_WORK_KIND;
				const start = spans.map((span) => span.start).reduce(earlierInstant);
				const end = spans.map((span) => span.end).reduce(laterInstant);
				const periodStart = plainDateAt(start, input.timezone);
				const periodEnd = plainDateAt(end.subtract({ nanoseconds: 1 }), input.timezone).add({
					days: 1,
				});
				const minutes = Math.ceil(coveredMinutes(spans));
				const recordIds = input.periods
					.filter(
						(period) =>
							period.startsOn < periodEnd.toString() && periodStart.toString() <= period.endsOn,
					)
					.map((period) => period.id);
				return [
					{
						id: statutoryFindingId(kind, input.employeeId, subjectKey),
						organizationId: input.organizationId,
						employeeId: input.employeeId,
						domain: "maternity_protection",
						kind,
						severity: "critical",
						subjectKey,
						// The days of the forbidden work: within the period's, so for org admins only.
						periodStart: periodStart.toString(),
						periodEnd: periodEnd.toString(),
						workDays,
						legalReference: MATERNITY_NIGHT_WORK_REFERENCE,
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
							},
						},
						inputFingerprint: evening
							? eveningFingerprint(input, subjectKey, pieces, spans)
							: statutoryInputFingerprint({
									kind,
									employeeId: input.employeeId,
									subjectKey,
									night: spans.map((span) => [span.start, span.end]),
								}),
						acknowledgementKind: evening ? "maternity_evening_exception" : null,
						blocksPublication: pieces.some((piece) => {
							const ahead = stillScheduledOf(piece);
							return ahead !== null && forbiddenSpans(input, kind, ahead).length > 0;
						}),
						coveredMinutes: minutes,
					},
				];
			},
		);
	});
}

/** When the work of a finding lies in its forbidden hours: from the first to the last minute. */
export function forbiddenWorkOf(finding: Pick<StatutoryFinding, "adminDetail">): Span {
	const { workStart, workEnd } = finding.adminDetail?.facts ?? {};
	return { start: parseInstant(String(workStart)), end: parseInstant(String(workEnd)) };
}
