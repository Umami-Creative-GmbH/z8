import type { useTranslate } from "@tolgee/react";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";

type Translate = ReturnType<typeof useTranslate>["t"];

function hours(minutes: number | undefined): string {
	const absolute = Math.max(0, Math.round(minutes ?? 0));
	return `${Math.floor(absolute / 60)}:${String(absolute % 60).padStart(2, "0")} h`;
}

/**
 * Planner text for § 12 TzBfG on-call findings (#1992) in Scheduling and Staffing; null for any
 * other finding. Minutes and days only.
 */
export function onCallWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
): string | null {
	const used = finding.summary.used?.value;
	const limit = finding.summary.limit?.value;
	switch (finding.statutoryKind) {
		case "on_call_short_notice":
			return t(
				"scheduling:scheduling.statutory.onCall.shortNotice",
				"On-call: {days, plural, one {# full day} other {# full days}} notice, {required} required (§ 12 Abs. 3 TzBfG)",
				{ days: used ?? 0, required: limit ?? 0 },
			);
		case "on_call_short_call":
			return t(
				"scheduling:scheduling.statutory.onCall.shortCall",
				"On-call: call of {duration} is below the minimum of {minimum}",
				{ duration: hours(used), minimum: hours(limit) },
			);
		case "on_call_short_work_call":
			return t(
				"scheduling:scheduling.statutory.onCall.shortWorkCall",
				"On-call: worked a call of {duration}, below the minimum call of {minimum}",
				{ duration: hours(used), minimum: hours(limit) },
			);
		case "on_call_weekly_over_band":
			// Below the ceiling the week is lawful and only approaching the band's limit.
			if (finding.summary.tier && finding.summary.tier !== "exceeded") {
				return t(
					"scheduling:scheduling.statutory.onCall.nearBand",
					"On-call: week at {used}, approaching the call-off band's limit of {limit}",
					{ used: hours(used), limit: hours(limit) },
				);
			}
			return t(
				"scheduling:scheduling.statutory.onCall.overBand",
				"On-call: week at {used}, above the call-off band of {limit}",
				{ used: hours(used), limit: hours(limit) },
			);
		case "on_call_weekly_under_band":
			return t(
				"scheduling:scheduling.statutory.onCall.underBand",
				"On-call: week at {used}, below the call-off band of {limit}",
				{ used: hours(used), limit: hours(limit) },
			);
		case "on_call_outside_frame": {
			// Voluntary, never unlawful. A draft calls nobody in yet (no agreement can be recorded).
			const duration = hours(used);
			switch (finding.acknowledgementStatus) {
				case null:
					return t(
						"scheduling:scheduling.statutory.onCall.outsideFrameDraft",
						"On-call: If called as planned, the employee may decline this shift: {duration} outside the time frame. Working it would require their voluntary agreement (§ 12 Abs. 3 TzBfG)",
						{ duration },
					);
				case "current":
					return t(
						"scheduling:scheduling.statutory.onCall.outsideFrameAgreed",
						"On-call: {duration} outside the time frame. The employee's voluntary agreement is recorded (§ 12 Abs. 3 TzBfG)",
						{ duration },
					);
				default:
					return t(
						"scheduling:scheduling.statutory.onCall.outsideFrame",
						"On-call: {duration} outside the time frame. The employee may decline this call; working it requires their voluntary agreement (§ 12 Abs. 3 TzBfG)",
						{ duration },
					);
			}
		}
		default:
			return null;
	}
}
