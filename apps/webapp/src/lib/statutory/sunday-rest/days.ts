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
 * up to now; the rest of its shift stays planned work in the shift's calendar.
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
import {
	SHIFT_WORK_ASSOCIATION_LEAD_MINUTES,
	workMatchesShift,
} from "@/lib/scheduling/shift-occasion";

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

/** The time without work directly before or after a day (§ 11 Abs. 4 ArbZG, #2126). */
export interface RestSide {
	/**
	 * Milliseconds from the day's boundary to the nearest work on that side; null when there is none
	 * within two days.
	 */
	readonly milliseconds: number | null;
	/** Whether a clock-in still running ends it: its end moves with now. */
	readonly open: boolean;
	/**
	 * Milliseconds from the day's boundary to the first time no roster covers yet; null when there is
	 * none within two days. Work may still be planned from there on.
	 */
	readonly knownMilliseconds: number | null;
}

export interface SundayRestDays {
	readonly statusOn: (day: PlainDate) => SundayRestDayStatus;
	/** The rest directly before and after a day without work. */
	readonly restBeside: (day: PlainDate) => { readonly before: RestSide; readonly after: RestSide };
	/**
	 * The first day without a roster (from today on) of `day` itself and those that a rest of `before`
	 * minutes directly before it or of `after` minutes directly after it would overlap; null when a
	 * roster covers all of them.
	 */
	readonly firstWithoutRoster: (
		day: PlainDate,
		rest: { readonly before: number; readonly after: number },
	) => PlainDate | null;
}

/** The instant an organization-local day starts, in epoch milliseconds, by days since 1970-01-01. */
export type OrganizationDayStarts = (epochDay: number) => number;

/** `OrganizationDayStarts` that works every day out once; share it between employees. */
export function organizationDayStarts(timezone: string): OrganizationDayStarts {
	const epoch = parsePlainDate("1970-01-01");
	const starts = new Map<number, number>();
	return (epochDay) => {
		let start = starts.get(epochDay);
		if (start === undefined) {
			start = localDayRange(epoch.add({ days: epochDay }).toString(), timezone).start
				.epochMilliseconds;
			starts.set(epochDay, start);
		}
		return start;
	};
}

/** Days either side of a day looked at for the rest beside it: a § 5 rest is at most a day long. */
export const REST_REACHES_DAYS = 2;

/** Work that ends or begins the rest beside the days around it. */
interface RestingInterval {
	/** Epoch milliseconds. */
	readonly start: number;
	readonly end: number;
	/** The first and last day it overlaps, in days since 1970-01-01. */
	readonly firstDay: number;
	readonly lastDay: number;
	/** The offsets captured on recorded work; null for planned work in the organization zone. */
	readonly openingOffsetMinutes: number | null;
	readonly closingOffsetMinutes: number | null;
	/** Whether it is a clock-in still running. */
	readonly open: boolean;
}

interface NearestWork {
	readonly milliseconds: number;
	readonly open: boolean;
}

/**
 * The nearest work before and after each day beside work, from the actual ends and starts.
 *
 * A day starts and ends at the organization's local midnight, so a DST change between the work and
 * the day counts as the hours that really passed. Work recorded with an offset the organization does
 * not have on the day it ended or began was done elsewhere: the day then starts and ends at midnight of
 * that offset.
 */
function nearestWorkByDay(
	intervals: readonly RestingInterval[],
	dayStart: OrganizationDayStarts,
): {
	readonly before: ReadonlyMap<number, NearestWork>;
	readonly after: ReadonlyMap<number, NearestWork>;
} {
	const organizationOffset = (day: number) => day * 1440 - dayStart(day) / MILLISECONDS_PER_MINUTE;
	/** Start of `day` as seen from work on `workDay` with `offsetMinutes`. */
	const startOf = (day: number, workDay: number, offsetMinutes: number | null) =>
		offsetMinutes === null ||
		offsetMinutes === organizationOffset(workDay) ||
		offsetMinutes === organizationOffset(workDay + 1)
			? dayStart(day)
			: day * MILLISECONDS_PER_DAY - offsetMinutes * MILLISECONDS_PER_MINUTE;
	const before = new Map<number, NearestWork>();
	const after = new Map<number, NearestWork>();
	const keep = (into: Map<number, NearestWork>, day: number, rest: number, open: boolean) => {
		const nearest = into.get(day);
		const milliseconds = Math.max(0, rest);
		if (!nearest || milliseconds < nearest.milliseconds) into.set(day, { milliseconds, open });
	};
	for (const interval of intervals) {
		const { firstDay, lastDay } = interval;
		for (let distance = 1; distance <= REST_REACHES_DAYS; distance += 1) {
			const dayAfter = lastDay + distance;
			keep(
				before,
				dayAfter,
				startOf(dayAfter, lastDay, interval.closingOffsetMinutes) - interval.end,
				interval.open,
			);
			const dayBefore = firstDay - distance;
			keep(
				after,
				dayBefore,
				interval.start - startOf(dayBefore + 1, firstDay, interval.openingOffsetMinutes),
				false,
			);
		}
	}
	return { before, after };
}

interface OffsetInterval {
	readonly start: Instant;
	readonly end: Instant;
	readonly openingOffsetMinutes: number;
	readonly closingOffsetMinutes: number;
}

// Event-local days are counted in plain arithmetic, exact to the nanosecond: a fixed offset needs
// no time zone rules, and the monitor judges a whole year of work per employee.
const MILLISECONDS_PER_MINUTE = 60_000;
const MILLISECONDS_PER_DAY = 1440 * MILLISECONDS_PER_MINUTE;
const NANOSECONDS_PER_MINUTE = BigInt(60_000_000_000);
const NANOSECONDS_PER_DAY = BigInt(1440) * NANOSECONDS_PER_MINUTE;

/** Days since 1970-01-01 of the local date of `instant` at `offsetMinutes`. */
function localEpochDay(instant: Instant, offsetMinutes: number): number {
	// `epochMilliseconds` rounds down, so the day it floors to is the instant's own.
	return Math.floor(
		(instant.epochMilliseconds + offsetMinutes * MILLISECONDS_PER_MINUTE) / MILLISECONDS_PER_DAY,
	);
}

/** Local midnight opening epoch day `day` at `offsetMinutes`, in epoch nanoseconds. */
function localMidnight(day: number, offsetMinutes: number): bigint {
	return BigInt(day) * NANOSECONDS_PER_DAY - BigInt(offsetMinutes) * NANOSECONDS_PER_MINUTE;
}

/**
 * Days since 1970-01-01 of a calendar date: what `until` counts, in plain arithmetic on the
 * proleptic Gregorian calendar (years counted from March, so the leap day is their last).
 */
export function epochDayOf(day: PlainDate): number {
	const { month } = day;
	const year = month > 2 ? day.year : day.year - 1;
	const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day.day - 1;
	const leapDays = Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400);
	// 0000-03-01 lies 719468 days before 1970-01-01.
	return 365 * year + leapDays + dayOfYear - 719_468;
}

/**
 * The event-local days a recorded interval overlaps by a positive amount: day D opens at local
 * midnight of the clock-in's offset and closes at local midnight of D + 1 by the clock-out's.
 */
function addRecordedDays(
	interval: OffsetInterval,
	into: Set<number>,
): { readonly firstDay: number; readonly lastDay: number } | null {
	if (compareInstants(interval.start, interval.end) >= 0) return null;
	const start = interval.start.epochNanoseconds;
	const end = interval.end.epochNanoseconds;
	// Two days either side: the two offsets may lie up to 28 hours apart.
	const first = localEpochDay(interval.start, interval.openingOffsetMinutes) - 2;
	const last = localEpochDay(interval.end, interval.closingOffsetMinutes) + 2;
	let firstDay: number | null = null;
	let lastDay = first;
	for (let day = first; day <= last; day += 1) {
		const opens = localMidnight(day, interval.openingOffsetMinutes);
		const closes = localMidnight(day + 1, interval.closingOffsetMinutes);
		if (start >= closes || end <= opens) continue;
		into.add(day);
		firstDay ??= day;
		lastDay = day;
	}
	return firstDay === null ? null : { firstDay, lastDay };
}

/** An organization-local day's `[start, endExclusive)` in epoch nanoseconds. */
interface DayRange {
	readonly start: bigint;
	readonly endExclusive: bigint;
}

/** The organization-local days (the shift's calendar) a planned interval overlaps. */
function addPlannedDays(
	interval: { readonly start: Instant; readonly end: Instant },
	timezone: string,
	dayRanges: Map<string, DayRange>,
	into: Set<string>,
): { readonly firstDay: number; readonly lastDay: number } | null {
	const start = interval.start.epochNanoseconds;
	const end = interval.end.epochNanoseconds;
	const last = plainDateAt(interval.end, timezone).add({ days: 1 });
	let firstDay: PlainDate | null = null;
	let lastDay = last;
	for (
		let day = plainDateAt(interval.start, timezone).subtract({ days: 1 });
		comparePlainDates(day, last) <= 0;
		day = day.add({ days: 1 })
	) {
		const iso = day.toString();
		let range = dayRanges.get(iso);
		if (!range) {
			const local = localDayRange(iso, timezone);
			range = {
				start: local.start.epochNanoseconds,
				endExclusive: local.endExclusive.epochNanoseconds,
			};
			dayRanges.set(iso, range);
		}
		if (start >= range.endExclusive || end <= range.start) continue;
		into.add(iso);
		firstDay ??= day;
		lastDay = day;
	}
	return firstDay && { firstDay: epochDayOf(firstDay), lastDay: epochDayOf(lastDay) };
}

/**
 * The first shift (in the given order) the work belongs to (`workMatchesShift`), if any. A cheap
 * millisecond bound on the rule (clock-in from the association lead before the shift's start until
 * its end) narrows the candidates: shifts sorted by that bound's start, searched from the first that
 * could still reach the clock-in (no shift spans longer than the longest), so matching a year of
 * work against a year of shifts stays near linear. The rule decides.
 */
function shiftLookup(
	shifts: readonly SundayRestPlannedShift[],
): (work: SundayRestWork) => SundayRestPlannedShift | undefined {
	const leadMilliseconds = SHIFT_WORK_ASSOCIATION_LEAD_MINUTES * 60_000;
	const bounds = shifts
		.map((shift, index) => ({
			shift,
			index,
			from: shift.start.epochMilliseconds - leadMilliseconds - 1,
			until: shift.end.epochMilliseconds + 1,
		}))
		.sort((a, b) => a.from - b.from);
	const longest = bounds.reduce((span, b) => Math.max(span, b.until - b.from), 0);
	return (work) => {
		const clockIn = work.start.epochMilliseconds;
		// The first candidate: `until > clockIn` needs `from > clockIn - longest`.
		let low = 0;
		let high = bounds.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if ((bounds[middle] as (typeof bounds)[number]).from > clockIn - longest) high = middle;
			else low = middle + 1;
		}
		let found: (typeof bounds)[number] | undefined;
		for (let i = low; i < bounds.length; i += 1) {
			const candidate = bounds[i] as (typeof bounds)[number];
			if (candidate.from > clockIn) break;
			if (
				clockIn < candidate.until &&
				(!found || candidate.index < found.index) &&
				workMatchesShift(candidate.shift, work)
			) {
				found = candidate;
			}
		}
		return found?.shift;
	};
}

export function sundayRestDays(input: {
	readonly work: readonly SundayRestWork[];
	readonly shifts: readonly SundayRestPlannedShift[];
	readonly now: Instant;
	/** Organization calendar timezone: shifts' calendar and "today". */
	readonly timezone: string;
	/** Organization-local days from today on that a roster covers, `[start, endExclusive)`. */
	readonly coveredFuture: { readonly start: string; readonly endExclusive: string };
	/** Shared between the employees judged together. */
	readonly dayStarts?: OrganizationDayStarts;
}): SundayRestDays {
	const { now, timezone } = input;
	const today = epochDayOf(plainDateAt(now, timezone));
	const coveredStart = epochDayOf(parsePlainDate(input.coveredFuture.start));
	const coveredEnd = epochDayOf(parsePlainDate(input.coveredFuture.endExclusive));

	// Each interval's days are worked out once; judging a day is then a lookup.
	const recordedDays = new Set<number>();
	const workedShifts = new Set<SundayRestPlannedShift>();
	const intervals: RestingInterval[] = [];
	const shiftOf = shiftLookup(input.shifts);
	for (const record of input.work) {
		const shift = shiftOf(record);
		if (shift) workedShifts.add(shift);
		const interval = {
			start: record.start,
			// A running clock-in counts up to now; the rest of its shift stays planned below.
			end: record.end ?? now,
			openingOffsetMinutes: record.clockInOffsetMinutes,
			closingOffsetMinutes: record.clockOutOffsetMinutes ?? record.clockInOffsetMinutes,
		};
		const overlapped = addRecordedDays(interval, recordedDays);
		if (!overlapped) continue;
		intervals.push({
			...interval,
			...overlapped,
			start: interval.start.epochMilliseconds,
			end: interval.end.epochMilliseconds,
			open: record.end === null,
		});
	}

	const plannedDays = new Set<string>();
	const dayRanges = new Map<string, DayRange>();
	for (const shift of input.shifts) {
		if (compareInstants(shift.end, now) <= 0) continue;
		// Work already belongs to it: only what is still ahead remains planned.
		const interval = workedShifts.has(shift)
			? { start: laterInstant(shift.start, now), end: shift.end }
			: shift;
		const overlapped = addPlannedDays(interval, timezone, dayRanges, plannedDays);
		if (!overlapped) continue;
		intervals.push({
			...overlapped,
			start: interval.start.epochMilliseconds,
			end: interval.end.epochMilliseconds,
			openingOffsetMinutes: null,
			closingOffsetMinutes: null,
			open: false,
		});
	}

	const dayStart = input.dayStarts ?? organizationDayStarts(timezone);
	const withoutRoster = (epochDay: number) =>
		epochDay >= today && (epochDay < coveredStart || epochDay >= coveredEnd);
	const nowMilliseconds = now.epochMilliseconds;
	/** The rest before `day` is known back to the end of the nearest day without a roster. */
	const knownBefore = (day: number): number | null => {
		for (let distance = 1; distance <= REST_REACHES_DAYS; distance += 1) {
			if (withoutRoster(day - distance)) return betweenBefore(day, distance);
		}
		return null;
	};
	/** The rest after `day` is known up to the nearest day without a roster, or on today up to now. */
	const knownAfter = (day: number): number | null => {
		for (let distance = 1; distance <= REST_REACHES_DAYS; distance += 1) {
			if (withoutRoster(day + distance)) return betweenAfter(day, distance);
		}
		return null;
	};
	/** Milliseconds from the end of the day `distance` days before `day` to its start. */
	const betweenBefore = (day: number, distance: number) =>
		dayStart(day) - dayStart(day - distance + 1);
	/** Milliseconds from the end of `day` to what is left of the day `distance` days after it. */
	const betweenAfter = (day: number, distance: number) =>
		Math.max(dayStart(day + distance), nowMilliseconds) - dayStart(day + 1);
	// Worked out on first use: only an employee with a replacement day needs the rest beside it.
	let nearestWork: ReturnType<typeof nearestWorkByDay> | undefined;

	return {
		firstWithoutRoster(day, rest) {
			const epochDay = epochDayOf(day);
			for (let distance = REST_REACHES_DAYS; distance >= 1; distance -= 1) {
				if (!withoutRoster(epochDay - distance)) continue;
				if (betweenBefore(epochDay, distance) < rest.before * MILLISECONDS_PER_MINUTE) {
					return day.subtract({ days: distance });
				}
			}
			if (withoutRoster(epochDay)) return day;
			for (let distance = 1; distance <= REST_REACHES_DAYS; distance += 1) {
				if (!withoutRoster(epochDay + distance)) continue;
				if (betweenAfter(epochDay, distance) < rest.after * MILLISECONDS_PER_MINUTE) {
					return day.add({ days: distance });
				}
			}
			return null;
		},
		restBeside(day) {
			nearestWork ??= nearestWorkByDay(intervals, dayStart);
			const epochDay = epochDayOf(day);
			const before = nearestWork.before.get(epochDay);
			const after = nearestWork.after.get(epochDay);
			return {
				before: {
					milliseconds: before?.milliseconds ?? null,
					open: before?.open ?? false,
					knownMilliseconds: knownBefore(epochDay),
				},
				after: {
					milliseconds: after?.milliseconds ?? null,
					open: after?.open ?? false,
					knownMilliseconds: knownAfter(epochDay),
				},
			};
		},
		statusOn(day) {
			const epochDay = epochDayOf(day);
			if (recordedDays.has(epochDay)) return "worked";
			if (epochDay < today) return "free";
			if (plannedDays.has(day.toString())) return "worked";
			return epochDay >= coveredStart && epochDay < coveredEnd ? "free" : "unknown";
		},
	};
}
