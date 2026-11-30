import type { OnCallFrame } from "@/db/schema/contract-types";
import {
	canonicalOnCallFrame,
	formatFrameMinute,
	locateOnCallFrameIssue,
	type OnCallFrameIssue,
	onCallFramesEqual,
	parseFrameTime,
} from "@/lib/statutory/on-call/frame";

/** One editable frame slot: an ISO weekday ("1"–"7") and "HH:MM" wall-clock times. */
export interface OnCallFrameDraftRow {
	weekday: string;
	start: string;
	end: string;
}

export function onCallFrameToDraftRows(
	frame: OnCallFrame | null | undefined,
): OnCallFrameDraftRow[] {
	return canonicalOnCallFrame(frame).map((slot) => ({
		weekday: String(slot.weekday),
		start: formatFrameMinute(slot.startMinute),
		end: formatFrameMinute(slot.endMinute),
	}));
}

/**
 * Converts editor rows to a frame in canonical order, or names the first rule they break and the
 * rows that break it (none when it concerns the frame as a whole).
 */
export function draftRowsToOnCallFrame(rows: readonly OnCallFrameDraftRow[]): {
	frame: OnCallFrame;
	issue: OnCallFrameIssue | null;
	issueRows: readonly number[];
} {
	const slots = rows.map((row) => ({
		weekday: Number(row.weekday),
		startMinute: parseFrameTime(row.start),
		endMinute: parseFrameTime(row.end),
	}));
	const located = locateOnCallFrameIssue(slots);
	if (located) return { frame: [], issue: located.issue, issueRows: located.slots };
	return { frame: canonicalOnCallFrame(slots as OnCallFrame), issue: null, issueRows: [] };
}

/**
 * The frame to submit with a dated contract change: undefined when the rows still describe the
 * prefilled frame, so the writer keeps the frame of the terms in force at the change's valid-from
 * date instead of copying the frame shown for the as-of date over a newer one.
 */
export function changedOnCallFrame(
	rows: readonly OnCallFrameDraftRow[],
	initialRows: readonly OnCallFrameDraftRow[],
): OnCallFrame | undefined {
	const current = draftRowsToOnCallFrame(rows);
	const initial = draftRowsToOnCallFrame(initialRows);
	if (!current.issue && !initial.issue && onCallFramesEqual(current.frame, initial.frame)) {
		return undefined;
	}
	return current.frame;
}

/**
 * The frame fields of a dated contract change. An edited frame is sent as `onCallFrame`. An
 * untouched one is sent only as `onCallFrameDisplayed`: the writer keeps the frame of the on-call
 * terms in force at valid-from, and records the displayed frame when those terms are not on-call.
 */
export function onCallFrameSubmission(
	rows: readonly OnCallFrameDraftRow[],
	initialRows: readonly OnCallFrameDraftRow[],
): { onCallFrame: OnCallFrame } | { onCallFrameDisplayed: OnCallFrame } {
	const changed = changedOnCallFrame(rows, initialRows);
	if (changed !== undefined) return { onCallFrame: changed };
	return { onCallFrameDisplayed: draftRowsToOnCallFrame(initialRows).frame };
}
