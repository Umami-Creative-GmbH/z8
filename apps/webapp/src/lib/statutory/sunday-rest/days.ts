/**
 * Which local calendar days an adult worked, kept free or left unknown, for the ArbZG § 11
 * Sunday and holiday rest monitor (#2059). Pure.
 *
 * A day is **worked** when any work overlaps it by a positive amount of time (00:00–24:00):
 * - recorded work by its event-local offsets: the day opens at local midnight of the clock-in's
 *   offset and closes at local midnight of the clock-out's offset (Timekeeping Reference), so the
 *   Sunday part of overnight work and work across a DST change count on the event-local Sunday;
 * - planned shifts and proposals in the shift's own calendar (the organization zone).
 *
 * Recorded work and plans count nothing twice: a shift counts only while it has not ended, and
 * once work belongs to it (`workMatchesShift`) only its part after now. A running clock-in counts
 * up to now, or to the end of the shift it belongs to when that is later.
 *
 * A day before today (organization calendar) without recorded work is **free**: a plan nobody
 * worked was not worked. From today on, a day without work is free only where a roster covers it
 * (`coveredFuture`), else **unknown**: a day without a plan is not a day off.
 */
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import {
	compareInstants,
	comparePlainDates,
	type Instant,
	laterInstant,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { offsetMinutesToTimeZoneId } from "@/lib/datetime/temporal-format";
import { workMatchesShift } from "@/lib/scheduling/shift-occasion";

/** A not deleted work period with the offsets captured on its clock-in and clock-out. */
export interface SundayRestWork {
	readonly start: Instant;
	/** Null while the clock-in is open. */
	readonly end: Instant | null;
	readonly clockInOffsetMinutes: number;
	/** Null while the clock-in is open: the clock-in's offset closes its days. */
	readonly clockOutOffsetMinutes: number | null;
}

/** A planned shift or a Staffing proposal, as instants of its organization-local wall times. */
export interface SundayRestPlannedShift {
	/** Null for a proposal. */
	readonly id: string | null;
	readonly start: Instant;
	readonly end: Instant;
}

export type SundayRestDayStatus = "worked" | "free" | "unknown";

export interface SundayRestDays {
	readonly statusOn: (day: PlainDate) => SundayRestDayStatus;
}

interface OffsetInterval {
	readonly start: Instant;
	readonly end: Instant;
	readonly openingOffsetMinutes: number;
	readonly closingOffsetMinutes: number;
}

function localMidnight(day: PlainDate, offsetMinutes: number): Instant {
	return day.toZonedDateTime({ timeZone: offsetMinutesToTimeZoneId(offsetMinutes) }).toInstant();
}

function overlapsRecordedDay(interval: OffsetInterval, day: PlainDate): boolean {
	const opens = localMidnight(day, interval.openingOffsetMinutes);
	const closes = localMidnight(day.add({ days: 1 }), interval.closingOffsetMinutes);
	return compareInstants(interval.start, closes) < 0 && compareInstants(interval.end, opens) > 0;
}

function overlapsRange(
	interval: { readonly start: Instant; readonly end: Instant },
	range: { readonly start: Instant; readonly endExclusive: Instant },
): boolean {
	return (
		compareInstants(interval.start, range.endExclusive) < 0 &&
		compareInstants(interval.end, range.start) > 0
	);
}

export function sundayRestDays(input: {
	readonly work: readonly SundayRestWork[];
	readonly shifts: readonly SundayRestPlannedShift[];
	readonly now: Instant;
	/** Organization calendar timezone: shifts' calendar and "today". */
	readonly timezone: string;
	/** Organization-local days from today on that a roster covers, `[start, endExclusive)`. */
	readonly coveredFuture: { readonly start: string; readonly endExclusive: string };
}): SundayRestDays {
	const { now, timezone } = input;
	const today = plainDateAt(now, timezone);
	const coveredStart = parsePlainDate(input.coveredFuture.start);
	const coveredEnd = parsePlainDate(input.coveredFuture.endExclusive);

	const recorded: OffsetInterval[] = [];
	const shiftWork = new Map<SundayRestPlannedShift, { open: boolean }>();
	for (const record of input.work) {
		const shift = input.shifts.find((candidate) => workMatchesShift(candidate, record));
		if (shift) {
			const state = shiftWork.get(shift) ?? { open: false };
			state.open ||= record.end === null;
			shiftWork.set(shift, state);
		}
		if (record.end !== null) {
			recorded.push({
				start: record.start,
				end: record.end,
				openingOffsetMinutes: record.clockInOffsetMinutes,
				closingOffsetMinutes: record.clockOutOffsetMinutes ?? record.clockInOffsetMinutes,
			});
			continue;
		}
		// A running clock-in: up to now, or to the end of its shift while that is still ahead.
		const runsUntil = shift ? laterInstant(now, shift.end) : now;
		recorded.push({
			start: record.start,
			end: laterInstant(runsUntil, record.start),
			openingOffsetMinutes: record.clockInOffsetMinutes,
			closingOffsetMinutes: record.clockInOffsetMinutes,
		});
	}

	const planned: { start: Instant; end: Instant }[] = [];
	for (const shift of input.shifts) {
		if (compareInstants(shift.end, now) <= 0) continue;
		const worked = shiftWork.get(shift);
		if (worked?.open) continue;
		// Work already belongs to it: only what is still ahead remains planned.
		planned.push(worked ? { start: laterInstant(shift.start, now), end: shift.end } : shift);
	}

	return {
		statusOn(day) {
			if (recorded.some((interval) => overlapsRecordedDay(interval, day))) return "worked";
			if (comparePlainDates(day, today) < 0) return "free";
			const range = localDayRange(day.toString(), timezone);
			if (planned.some((interval) => overlapsRange(interval, range))) return "worked";
			const covered =
				comparePlainDates(day, coveredStart) >= 0 && comparePlainDates(day, coveredEnd) < 0;
			return covered ? "free" : "unknown";
		},
	};
}
