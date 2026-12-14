import { Temporal } from "temporal-polyfill";
import { type AbsenceDurationInput, findAbsenceDurationIssue } from "./duration";
import type { DayPeriod } from "./types";

/**
 * Coworkers' stored leave as staffing evidence (#2275): which of it takes them off duty, and when.
 * It stays on the server; only headcounts and evidence gaps reach a response.
 */

/** One stored absence of a coworker, whatever its status or category. */
export interface StoredCoworkerLeave {
	employeeId: string;
	status: string;
	startDate: string;
	endDate: string;
	startPeriod: string;
	endPeriod: string;
	/** Absences such as home office keep the employee at work. */
	requiresWorkTime: boolean;
	/**
	 * The bounds of the absence's live canonical record, ISO instants whose UTC wall clock is the
	 * wall clock entered. Absent or null when no record confirms the stored periods.
	 */
	recorded?: { startAt: string; endAt: string } | null;
}

/** Leave that takes, or may take, a coworker off duty. */
export interface CoverageLeaveEvidence {
	employeeId: string;
	/** Pending leave never subtracts staff; it only makes the evidence uncertain. */
	status: "approved" | "pending";
	startDate: string;
	endDate: string;
	/** When the leave takes the coworker off duty; null when its times are not verified. */
	duration: AbsenceDurationInput | null;
}

const HALF_DAY_END = "11:59:59.999";

/**
 * Whether the stored periods leave open when the absence is: explicit hours are stored as a morning
 * on their start day, so that marker alone proves neither a half day nor any hours.
 */
export function hasAmbiguousLeaveTimes(
	leave: Pick<StoredCoworkerLeave, "startDate" | "endDate" | "startPeriod" | "endPeriod">,
): boolean {
	return (
		leave.startDate === leave.endDate && leave.startPeriod === "am" && leave.endPeriod === "am"
	);
}

/** The leave among stored absences; rejected and work-time-required ones affect no staffing. */
export function toCoverageLeave(stored: readonly StoredCoworkerLeave[]): CoverageLeaveEvidence[] {
	return stored.flatMap((leave) =>
		!leave.requiresWorkTime && (leave.status === "approved" || leave.status === "pending")
			? [
					{
						employeeId: leave.employeeId,
						status: leave.status,
						startDate: leave.startDate,
						endDate: leave.endDate,
						duration: verifiedDuration(leave),
					},
				]
			: [],
	);
}

function verifiedDuration(leave: StoredCoworkerLeave): AbsenceDurationInput | null {
	const duration = hasAmbiguousLeaveTimes(leave) ? recordedDuration(leave) : storedPeriods(leave);
	return duration && findAbsenceDurationIssue(duration) === null ? duration : null;
}

function storedPeriods(leave: StoredCoworkerLeave): AbsenceDurationInput | null {
	if (!isDayPeriod(leave.startPeriod) || !isDayPeriod(leave.endPeriod)) return null;
	return {
		startDate: leave.startDate,
		endDate: leave.endDate,
		startPeriod: leave.startPeriod,
		endPeriod: leave.endPeriod,
	};
}

/** A same-day morning marker read through its record: a true half day, explicit hours, or neither. */
function recordedDuration(leave: StoredCoworkerLeave): AbsenceDurationInput | null {
	if (!leave.recorded) return null;
	let start: Temporal.PlainDateTime;
	let end: Temporal.PlainDateTime;
	try {
		start = utcWallClock(leave.recorded.startAt);
		end = utcWallClock(leave.recorded.endAt);
	} catch {
		return null;
	}
	const startDate = start.toPlainDate().toString();
	const endDate = end.toPlainDate().toString();
	if (startDate !== leave.startDate) return null;
	if (
		endDate === startDate &&
		start.toPlainTime().equals("00:00") &&
		end.toPlainTime().equals(HALF_DAY_END)
	) {
		return storedPeriods(leave);
	}
	// Entered hours are whole minutes; anything else was not entered as hours.
	if (!isWholeMinute(start) || !isWholeMinute(end)) return null;
	return {
		startDate,
		endDate,
		durationKind: "partial_day",
		startTime: start.toPlainTime().toString({ smallestUnit: "minute" }),
		endTime: end.toPlainTime().toString({ smallestUnit: "minute" }),
	};
}

function utcWallClock(instant: string): Temporal.PlainDateTime {
	return Temporal.Instant.from(instant).toZonedDateTimeISO("UTC").toPlainDateTime();
}

function isWholeMinute(value: Temporal.PlainDateTime): boolean {
	return value.round({ smallestUnit: "minute", roundingMode: "trunc" }).equals(value);
}

function isDayPeriod(value: string): value is DayPeriod {
	return value === "full_day" || value === "am" || value === "pm";
}
