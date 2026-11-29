import type { OnCallFrame } from "@/db/schema/contract-types";
import {
	canonicalOnCallFrame,
	findOnCallFrameIssue,
	formatFrameMinute,
	type OnCallFrameIssue,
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

/** Converts editor rows to a frame in canonical order, or names the first rule they break. */
export function draftRowsToOnCallFrame(rows: readonly OnCallFrameDraftRow[]): {
	frame: OnCallFrame;
	issue: OnCallFrameIssue | null;
} {
	const slots = rows.map((row) => ({
		weekday: Number(row.weekday),
		startMinute: parseFrameTime(row.start),
		endMinute: parseFrameTime(row.end),
	}));
	const issue = findOnCallFrameIssue(slots);
	if (issue) return { frame: [], issue };
	return { frame: canonicalOnCallFrame(slots as OnCallFrame), issue: null };
}
