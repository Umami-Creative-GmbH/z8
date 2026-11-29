/**
 * Night work in a night-worker window (#2129, spec #2060). § 2 Abs. 4 ArbZG: night work is work
 * that covers more than two hours of the night time from 23:00 to 06:00. § 6 Abs. 2 Satz 3: a
 * flagged night worker's window without night work is judged by the standard window instead.
 *
 * Z8 never derives night-worker status from this (Decision 7): the employer confirms it on
 * employment history; this only decides whether the window holds night work. Pure.
 */
import {
	type Instant,
	instantFromDate,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { offsetMinutesToTimeZoneId } from "@/lib/datetime/temporal-format";

/** More than this many night minutes in one night is night work. */
const NIGHT_WORK_MINUTES = 120;
const NIGHT_START = { hour: 23 } as const;
const NIGHT_END = { hour: 6 } as const;

export interface NightWorkPeriod {
	readonly startTime: Date;
	readonly endTime: Date | null;
	/** The UTC offset the clock-in stored: the night is read in that local time. */
	readonly offsetMinutes: number;
}

function startOfDay(day: PlainDate, timeZone: string): Instant {
	return day.toZonedDateTime({ timeZone }).toInstant();
}

function at(day: PlainDate, time: { hour: number }, timeZone: string): Instant {
	return day.toZonedDateTime({ timeZone, plainTime: time }).toInstant();
}

function overlapMinutes(
	a: readonly [Instant, Instant],
	b: readonly [Instant, Instant],
	c: readonly [Instant, Instant],
): number {
	const start = [a[0], b[0], c[0]].reduce((x, y) =>
		x.epochNanoseconds > y.epochNanoseconds ? x : y,
	);
	const end = [a[1], b[1], c[1]].reduce((x, y) =>
		x.epochNanoseconds < y.epochNanoseconds ? x : y,
	);
	return start.epochNanoseconds < end.epochNanoseconds ? start.until(end).total("minutes") : 0;
}

/**
 * True when one night inside the window holds more than two hours of completed work between
 * 23:00 and 06:00 local time. The work of one night adds up across breaks, never across nights;
 * only night time inside the window (its first Monday 00:00 to the day after its Sunday) counts.
 */
export function hasNightWorkInWindow(
	periods: readonly NightWorkPeriod[],
	window: { readonly windowStart: string; readonly windowEnd: string },
): boolean {
	const first = parsePlainDate(window.windowStart);
	const afterLast = parsePlainDate(window.windowEnd).add({ days: 1 });
	// Night minutes by the date the night starts on (its 23:00).
	const byNight = new Map<string, number>();
	for (const period of periods) {
		if (!period.endTime) continue;
		const timeZone = offsetMinutesToTimeZoneId(period.offsetMinutes);
		const work = [instantFromDate(period.startTime), instantFromDate(period.endTime)] as const;
		const inWindow = [startOfDay(first, timeZone), startOfDay(afterLast, timeZone)] as const;
		const lastNight = plainDateAt(work[1], timeZone);
		for (
			let night = plainDateAt(work[0], timeZone).subtract({ days: 1 });
			night.until(lastNight).sign >= 0;
			night = night.add({ days: 1 })
		) {
			const minutes = overlapMinutes(work, inWindow, [
				at(night, NIGHT_START, timeZone),
				at(night.add({ days: 1 }), NIGHT_END, timeZone),
			]);
			if (minutes > 0)
				byNight.set(night.toString(), (byNight.get(night.toString()) ?? 0) + minutes);
		}
	}
	return [...byNight.values()].some((minutes) => minutes > NIGHT_WORK_MINUTES);
}
