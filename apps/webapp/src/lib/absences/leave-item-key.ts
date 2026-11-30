/**
 * The keys of the leave items a vacation balance is built from (spec #2057). Every module that
 * builds or reads a key goes through here, so a key's kind is never guessed from a bare prefix.
 *
 * - `row`: a stored `vacation_earning_year_leave` row, keyed by its id.
 * - `notice`: the days a leave notice dates on a row (#2084).
 * - `review`: the days of a row under HR review (#2081).
 * - `undated`: the days of a row that never take its configured deadline, such as restored leave
 *   a later year-end carried into it (#2087).
 * - `never_expiring`: the restored § 208 days of a row, which never expire automatically (#2141).
 * - `manual`: a manual carryover amount that replaced a transfer's rows (ADR 0006).
 * - `own`: the vacation year's own leave.
 * - `restored`: leave HR restored into a year without a stored row (#2086, #2087).
 *
 * This module is pure.
 */
import type { EarningYearLeavePortion } from "@/db/schema/vacation";

export type NoticeSource = "external" | "z8";

export type LeaveItemKey =
	| { kind: "row"; rowId: string }
	| { kind: "notice"; source: NoticeSource; noticeId: string; rowId: string }
	| { kind: "review"; rowId: string }
	| { kind: "undated"; rowId: string }
	| { kind: "never_expiring"; rowId: string }
	| { kind: "manual"; transferId: string }
	| { kind: "own"; year: number; portion: EarningYearLeavePortion }
	| { kind: "restored"; id: string };

const NOTICE = "notice:";
const REVIEW = "review:";
const UNDATED = "undated:";
const NEVER_EXPIRING = "never-expiring:";
const MANUAL = "manual:";
const OWN = "own:";
const RESTORED = "restored:";

export function leaveItemKey(key: LeaveItemKey): string {
	switch (key.kind) {
		case "row":
			return key.rowId;
		case "notice":
			return `${NOTICE}${key.source}:${key.noticeId}:${key.rowId}`;
		case "review":
			return `${REVIEW}${key.rowId}`;
		case "undated":
			return `${UNDATED}${key.rowId}`;
		case "never_expiring":
			return `${NEVER_EXPIRING}${key.rowId}`;
		case "manual":
			return `${MANUAL}${key.transferId}`;
		case "own":
			return `${OWN}${key.year}:${key.portion}`;
		case "restored":
			return `${RESTORED}${key.id}`;
	}
}

export function parseLeaveItemKey(key: string): LeaveItemKey {
	if (key.startsWith(NOTICE)) {
		const [source, noticeId, rowId] = key.slice(NOTICE.length).split(":");
		return { kind: "notice", source: source as NoticeSource, noticeId, rowId };
	}
	if (key.startsWith(REVIEW)) return { kind: "review", rowId: key.slice(REVIEW.length) };
	if (key.startsWith(UNDATED)) return { kind: "undated", rowId: key.slice(UNDATED.length) };
	if (key.startsWith(NEVER_EXPIRING))
		return { kind: "never_expiring", rowId: key.slice(NEVER_EXPIRING.length) };
	if (key.startsWith(MANUAL)) return { kind: "manual", transferId: key.slice(MANUAL.length) };
	if (key.startsWith(OWN)) {
		const [year, portion] = key.slice(OWN.length).split(":");
		return { kind: "own", year: Number(year), portion: portion as EarningYearLeavePortion };
	}
	if (key.startsWith(RESTORED)) return { kind: "restored", id: key.slice(RESTORED.length) };
	return { kind: "row", rowId: key };
}

/**
 * The stored earning-year row a leave item belongs to: the row itself, or the notice, review or
 * undated part of it. Null for a manual amount, the year's own leave and restored leave, which
 * have no row.
 */
export function storedLeaveRowId(key: string): string | null {
	const parsed = parseLeaveItemKey(key);
	return "rowId" in parsed ? parsed.rowId : null;
}

export function isManualLeave(key: string): boolean {
	return parseLeaveItemKey(key).kind === "manual";
}

/** Restored leave without a stored row (#2086, #2087). */
export function isRestoredLeave(key: string): boolean {
	return parseLeaveItemKey(key).kind === "restored";
}

/** Leave days are kept to the hundredth everywhere in the vacation balance. */
export function roundLeaveDays(value: number): number {
	return Math.round(value * 100) / 100;
}
