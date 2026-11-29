import type { useTranslate } from "@tolgee/react";
import { Temporal } from "temporal-polyfill";
import type { OnCallFrame } from "@/db/schema/contract-types";
import type { StatutoryAcknowledgementKind } from "@/lib/statutory/acknowledgement-kinds";
import type { StatutoryFindingSummary } from "@/lib/statutory/finding";
import { canonicalOnCallFrame, formatFrameMinute } from "@/lib/statutory/on-call/frame";
import type { OnCallReferenceExclusionReason } from "@/lib/statutory/on-call/reference-period";

type Translate = ReturnType<typeof useTranslate>["t"];

/** Short weekday name of an ISO weekday (1 = Monday) in `locale`; 2024-01-01 was a Monday. */
export function isoWeekdayShortName(weekday: number, locale: string): string {
	return Temporal.PlainDate.from({ year: 2024, month: 1, day: weekday }).toLocaleString(locale, {
		weekday: "short",
	});
}

/**
 * The on-call frame as text, e.g. `Mon 08:00–12:00, 13:00–17:00 · Sun 22:00–24:00`; null when no
 * frame is recorded. Times are organization wall-clock times; the caller shows the timezone.
 */
export function formatOnCallFrame(frame: OnCallFrame, locale: string): string | null {
	const slots = canonicalOnCallFrame(frame);
	if (slots.length === 0) return null;
	const byWeekday = Map.groupBy(slots, (slot) => slot.weekday);
	return [...byWeekday]
		.map(
			([weekday, daySlots]) =>
				`${isoWeekdayShortName(weekday, locale)} ${daySlots
					.map(
						(slot) => `${formatFrameMinute(slot.startMinute)}–${formatFrameMinute(slot.endMinute)}`,
					)
					.join(", ")}`,
		)
		.join(" · ");
}

/** Minutes as hours and minutes, e.g. `3:30 h`. */
export function formatOnCallMinutes(minutes: number): string {
	const sign = minutes < 0 ? "-" : "";
	const absolute = Math.abs(Math.round(minutes));
	return `${sign}${Math.floor(absolute / 60)}:${String(absolute % 60).padStart(2, "0")} h`;
}

function value(summary: StatutoryFindingSummary, part: "used" | "limit"): number {
	return summary[part]?.value ?? 0;
}

/** Wage-free text of an on-call finding (§ 12 TzBfG) for Employee Detail, Reviews and profiles. */
export function onCallFindingText(
	finding: {
		readonly kind: string;
		readonly summary: StatutoryFindingSummary;
		/** Null while the call is a draft, which announces nothing the employee could agree to. */
		readonly acknowledgementKind: StatutoryAcknowledgementKind | null;
	},
	t: Translate,
): string {
	const { summary } = finding;
	switch (finding.kind) {
		case "on_call_short_notice":
			return t(
				"common.onCall.finding.shortNotice",
				"Called in with {days, plural, one {# full day} other {# full days}} notice; {required} are required",
				{ days: value(summary, "used"), required: value(summary, "limit") },
			);
		case "on_call_short_call":
			return t(
				"common.onCall.finding.shortCall",
				"Shift of {duration} is shorter than the minimum call of {minimum}",
				{
					duration: formatOnCallMinutes(value(summary, "used")),
					minimum: formatOnCallMinutes(value(summary, "limit")),
				},
			);
		case "on_call_short_work_call":
			return t(
				"common.onCall.finding.shortWorkCall",
				"Worked a call of {duration}, less than the minimum call of {minimum}",
				{
					duration: formatOnCallMinutes(value(summary, "used")),
					minimum: formatOnCallMinutes(value(summary, "limit")),
				},
			);
		case "on_call_weekly_over_band":
			// Below the ceiling the week is lawful and only approaching the band's limit.
			if (summary.tier && summary.tier !== "exceeded") {
				return t(
					"common.onCall.finding.nearBand",
					"Week called for {used}, approaching the call-off band's limit of {limit}",
					{
						used: formatOnCallMinutes(value(summary, "used")),
						limit: formatOnCallMinutes(value(summary, "limit")),
					},
				);
			}
			return t(
				"common.onCall.finding.overBand",
				"Week called for {used}, above the call-off band of {limit}",
				{
					used: formatOnCallMinutes(value(summary, "used")),
					limit: formatOnCallMinutes(value(summary, "limit")),
				},
			);
		case "on_call_weekly_under_band":
			return t(
				"common.onCall.finding.underBand",
				"Week called for {used}, below the call-off band of {limit}",
				{
					used: formatOnCallMinutes(value(summary, "used")),
					limit: formatOnCallMinutes(value(summary, "limit")),
				},
			);
		case "on_call_outside_frame": {
			// Voluntary, never unlawful; a draft calls nobody in yet.
			const duration = formatOnCallMinutes(value(summary, "used"));
			return finding.acknowledgementKind === null
				? t(
						"common.onCall.finding.outsideFrameDraft",
						"If called as planned, the employee may decline this shift: {duration} is outside the on-call time frame. Working it would require their voluntary agreement.",
						{ duration },
					)
				: t(
						"common.onCall.finding.outsideFrame",
						"{duration} of this call is outside the on-call time frame. The employee may decline it; working it requires their voluntary agreement.",
						{ duration },
					);
		}
		case "on_call_frame_unrecorded":
			// Z8 only knows that no frame is recorded, not whether the employer set one.
			return t(
				"common.onCall.finding.frameUnrecorded",
				"Z8 has no time frame (reference days and hours) recorded for these on-call terms, so it cannot check calls against it. Record the frame the employer has set.",
			);
		default:
			return t("common.onCall.finding.other", "On-call rule at risk");
	}
}

/**
 * The note above an employee's findings: an all-clear only when every check could run. With no
 * frame recorded for part of the period Z8 cannot check calls against it, and cannot tell whether
 * the employer set one. Null when the listed findings speak for themselves.
 */
export function onCallFindingsNote(
	findings: readonly { readonly kind: string; readonly severity: string }[],
	t: Translate,
): string | null {
	if (findings.some((finding) => finding.kind === "on_call_frame_unrecorded")) {
		return t(
			"common.onCall.frameNotChecked",
			"No time frame (reference days and hours) is recorded in Z8 for all or part of this period, so Z8 cannot check calls against it there.",
		);
	}
	return findings.some((finding) => finding.severity !== "info")
		? null
		: t("common.onCall.noFindings", "No on-call rule is at risk.");
}

export function onCallExclusionText(reason: OnCallReferenceExclusionReason, t: Translate): string {
	switch (reason) {
		case "not_employed":
			return t("common.onCall.reference.excluded.notEmployed", "Not employed");
		case "unpaid_absence":
			return t("common.onCall.reference.excluded.unpaidAbsence", "Unpaid absence");
		case "paid_absence":
			return t("common.onCall.reference.excluded.paidAbsence", "Leave or sickness");
		case "public_holiday":
			return t("common.onCall.reference.excluded.publicHoliday", "Public holiday");
	}
}

export function onCallHoursKindText(
	kind: "exact" | "minimum" | "maximum" | "unspecified",
	t: Translate,
): string {
	switch (kind) {
		case "exact":
			return t("common.onCall.hoursKind.exact", "Exactly agreed weekly hours");
		case "minimum":
			return t("common.onCall.hoursKind.minimum", "Minimum weekly hours (up to +25 %)");
		case "maximum":
			return t("common.onCall.hoursKind.maximum", "Maximum weekly hours (down to −20 %)");
		case "unspecified":
			return t("common.onCall.hoursKind.unspecified", "No weekly hours agreed (20 h apply)");
	}
}
