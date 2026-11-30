/**
 * How much of a planned call lies outside the employer-defined on-call frame (§ 12 Abs. 3 Satz 2
 * TzBfG). The frame's wall-clock slots are read in the organization timezone by the rule the
 * on-call monitor reads a shift's times by (`resolveScheduledWallClock`: a time in a DST gap moves
 * forward, a repeated one is its first occurrence), so a call planned at exactly a slot's times is
 * inside it: a slot wholly inside a gap moves forward with both its ends. A slot that starts in a gap
 * and ends after it also covers the minutes right after the gap, which its wall clock includes. The
 * result is elapsed minutes, not a wall-clock difference.
 */
import { resolveScheduledWallClock } from "@/lib/datetime/temporal-boundaries";
import {
	compareInstants,
	earlierInstant,
	type Instant,
	laterInstant,
	type PlainDate,
} from "@/lib/datetime/temporal-core";
import { type ShiftWallTimes, shiftInterval } from "@/lib/scheduling/shift-occasion";
import { formatFrameMinute, MINUTES_PER_DAY, type OnCallFrame } from "./frame";

/** Days around the shift day the frame is laid out on: no shift reaches past them. */
const DAYS_BEFORE = 1;
const DAYS_AFTER = 2;

/** Wall-clock minutes after midnight of the first laid-out day. */
interface WallSpan {
	readonly start: number;
	end: number;
}

/** The frame on consecutive days from `first`, touching slots joined (across midnight as well). */
function wallSpans(frame: OnCallFrame, first: PlainDate, dayCount: number): readonly WallSpan[] {
	const spans: WallSpan[] = [];
	for (let index = 0; index < dayCount; index++) {
		const { dayOfWeek } = first.add({ days: index });
		const midnight = index * MINUTES_PER_DAY;
		const slots = frame
			.filter((slot) => slot.weekday === dayOfWeek)
			.toSorted((a, b) => a.startMinute - b.startMinute);
		for (const slot of slots) {
			const start = midnight + slot.startMinute;
			const end = midnight + slot.endMinute;
			const last = spans.at(-1);
			if (last?.end === start) last.end = end;
			else spans.push({ start, end });
		}
	}
	return spans;
}

/** Elapsed minutes of the shift outside `frame`; 0 when it lies wholly inside. */
export function minutesOutsideOnCallFrame(
	shift: ShiftWallTimes,
	frame: OnCallFrame,
	timezone: string,
): number {
	const interval = shiftInterval(shift, timezone);
	const first = shift.date.subtract({ days: DAYS_BEFORE });
	// 24:00 is the next day's 00:00.
	const resolve = (wallMinute: number) => {
		const time = formatFrameMinute(wallMinute % MINUTES_PER_DAY);
		const date = first.add({ days: Math.floor(wallMinute / MINUTES_PER_DAY) }).toString();
		const zoned = resolveScheduledWallClock({ date, time, timezone });
		return { zoned, inGap: zoned.toPlainTime().toString({ smallestUnit: "minute" }) !== time };
	};
	/** The instant the clocks resume after the gap a wall time lies in; null outside a gap. */
	const gapEnd = ({ zoned, inGap }: ReturnType<typeof resolve>): Instant | null =>
		inGap
			? // The transition at or before the moved-forward time ("previous" is strict).
				(zoned.add({ nanoseconds: 1 }).getTimeZoneTransition("previous") ?? zoned).toInstant()
			: null;
	const covered = wallSpans(frame, first, DAYS_BEFORE + 1 + DAYS_AFTER)
		.map((span) => {
			const start = resolve(span.start);
			const end = resolve(span.end);
			const startGap = gapEnd(start);
			const endGap = gapEnd(end);
			const insideOneGap = startGap && endGap && compareInstants(startGap, endGap) === 0;
			return {
				start: startGap && !insideOneGap ? startGap : start.zoned.toInstant(),
				end: end.zoned.toInstant(),
			};
		})
		.toSorted((a, b) => compareInstants(a.start, b.start));

	let outside = 0;
	let judgedUntil: Instant = interval.start;
	const addUncoveredUntil = (instant: Instant) => {
		const until = earlierInstant(instant, interval.end);
		if (compareInstants(judgedUntil, until) < 0) {
			outside += judgedUntil.until(until).total("minutes");
		}
	};
	// Spans may overlap once resolved (a slot moved out of a DST gap): shared time counts once.
	for (const span of covered) {
		addUncoveredUntil(span.start);
		judgedUntil = laterInstant(judgedUntil, span.end);
	}
	addUncoveredUntil(interval.end);
	return Math.round(outside);
}
