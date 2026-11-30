/**
 * The employer-defined on-call frame (§ 12 Abs. 3 Satz 1 TzBfG, "Zeitrahmen": reference days and
 * reference hours). Pure validation and normalization shared by the terms writer, the template
 * writer, the editors and the on-call monitor.
 *
 * A frame is a set of weekly slots. Each slot has an ISO weekday (1 = Monday … 7 = Sunday) and a
 * half-open local wall-clock interval [startMinute, endMinute) in the organization timezone, at
 * minute precision, with 0 ≤ startMinute < endMinute ≤ 1440 (1440 = 24:00, the end of the day).
 * Slots on the same weekday must not overlap; touching slots (including Sunday 24:00 and Monday
 * 00:00) form one continuous frame, so an overnight frame is stored as two slots split at midnight.
 *
 * The empty slot set means "not recorded": Z8 never infers a frame. The database enforces the same
 * rules with `z8_on_call_frame_is_valid` (migration 0365).
 */
import type { OnCallFrame, OnCallFrameSlot } from "@/db/schema/contract-types";
import { ValidationError } from "@/lib/effect/errors";

export type { OnCallFrame, OnCallFrameSlot };

export const MINUTES_PER_DAY = 1440;

/** Most slots one frame may hold (ten per weekday); the editors, the server and the database share it. */
export const MAX_ON_CALL_FRAME_SLOTS = 70;

export type OnCallFrameIssue =
	| "invalid_on_call_frame_slot"
	| "on_call_frame_slots_overlap"
	| "too_many_on_call_frame_slots";

function isSlot(value: unknown): value is OnCallFrameSlot {
	if (typeof value !== "object" || value === null) return false;
	const { weekday, startMinute, endMinute } = value as Record<string, unknown>;
	return (
		Number.isInteger(weekday) &&
		Number.isInteger(startMinute) &&
		Number.isInteger(endMinute) &&
		(weekday as number) >= 1 &&
		(weekday as number) <= 7 &&
		(startMinute as number) >= 0 &&
		(startMinute as number) < (endMinute as number) &&
		(endMinute as number) <= MINUTES_PER_DAY
	);
}

function compareSlots(a: OnCallFrameSlot, b: OnCallFrameSlot): number {
	return a.weekday - b.weekday || a.startMinute - b.startMinute || a.endMinute - b.endMinute;
}

/**
 * The first rule a candidate frame breaks, with the positions of the slots that break it (none when
 * it concerns the frame as a whole), or null when it is a valid frame.
 */
export function locateOnCallFrameIssue(
	value: unknown,
): { readonly issue: OnCallFrameIssue; readonly slots: readonly number[] } | null {
	if (!Array.isArray(value)) return { issue: "invalid_on_call_frame_slot", slots: [] };
	const malformed = value.flatMap((slot, position) => (isSlot(slot) ? [] : [position]));
	if (malformed.length > 0) return { issue: "invalid_on_call_frame_slot", slots: malformed };
	if (value.length > MAX_ON_CALL_FRAME_SLOTS) {
		return { issue: "too_many_on_call_frame_slots", slots: [] };
	}
	const sorted = (value as OnCallFrameSlot[])
		.map((slot, position) => ({ slot, position }))
		.sort((a, b) => compareSlots(a.slot, b.slot));
	for (let i = 1; i < sorted.length; i++) {
		const prev = sorted[i - 1];
		const cur = sorted[i];
		if (prev.slot.weekday === cur.slot.weekday && cur.slot.startMinute < prev.slot.endMinute) {
			return {
				issue: "on_call_frame_slots_overlap",
				slots: [prev.position, cur.position].sort((a, b) => a - b),
			};
		}
	}
	return null;
}

/** The first rule a candidate frame breaks, or null when it is a valid frame. */
export function findOnCallFrameIssue(value: unknown): OnCallFrameIssue | null {
	return locateOnCallFrameIssue(value)?.issue ?? null;
}

const issueMessages: Record<OnCallFrameIssue, string> = {
	invalid_on_call_frame_slot:
		"Each on-call frame slot needs an ISO weekday from 1 to 7 and whole-minute times with 00:00 ≤ start < end ≤ 24:00.",
	on_call_frame_slots_overlap: "On-call frame slots on the same weekday must not overlap.",
	too_many_on_call_frame_slots: `An on-call frame may have at most ${MAX_ON_CALL_FRAME_SLOTS} slots.`,
};

/**
 * Validates a frame and returns it in canonical order (weekday, start, end) with only the slot
 * fields. A missing frame (null/undefined) is the empty frame, "not recorded".
 */
export function normalizeOnCallFrame(value: unknown): OnCallFrame {
	if (value === null || value === undefined) return [];
	const issue = findOnCallFrameIssue(value);
	if (issue) {
		throw new ValidationError({
			message: issueMessages[issue],
			field: "onCallFrame",
			refusal: issue,
		});
	}
	return canonicalOnCallFrame(value as OnCallFrame);
}

/**
 * Canonical slot order (weekday, start, end), with only the slot fields, of a frame that is already
 * valid (a stored one); readers use it so consumers and fingerprints see one order.
 */
export function canonicalOnCallFrame(frame: OnCallFrame | null | undefined): OnCallFrame {
	return (frame ?? [])
		.map(({ weekday, startMinute, endMinute }) => ({ weekday, startMinute, endMinute }))
		.sort(compareSlots);
}

/** A frame is recorded only when it has at least one slot. */
export function isOnCallFrameRecorded(frame: OnCallFrame | null | undefined): boolean {
	return (frame?.length ?? 0) > 0;
}

/** Order-insensitive equality of two valid frames. */
export function onCallFramesEqual(a: OnCallFrame, b: OnCallFrame): boolean {
	if (a.length !== b.length) return false;
	const sa = [...a].sort(compareSlots);
	const sb = [...b].sort(compareSlots);
	return sa.every((s, i) => compareSlots(s, sb[i]) === 0);
}

/** Parses an "HH:MM" wall-clock time to minutes after midnight; "24:00" is the end of the day. */
export function parseFrameTime(value: string): number | null {
	const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
	if (!match) return null;
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (minutes > 59) return null;
	const total = hours * 60 + minutes;
	return total <= MINUTES_PER_DAY ? total : null;
}

/** Formats minutes after midnight as "HH:MM"; 1440 is "24:00". */
export function formatFrameMinute(minute: number): string {
	const hours = Math.floor(minute / 60);
	const minutes = minute % 60;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
