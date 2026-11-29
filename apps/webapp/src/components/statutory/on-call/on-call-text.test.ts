import { describe, expect, it } from "vitest";
import { onCallWarningText } from "@/components/scheduling/on-call-warning-text";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";
import type { StatutoryFindingSummary } from "@/lib/statutory/finding";
import deCommon from "../../../../messages/common/de.json";
import enCommon from "../../../../messages/common/en.json";
import { formatOnCallFrame, onCallFindingsNote, onCallFindingText } from "./on-call-text";

/** Returns the key, so the test sees which text was chosen. */
const t = ((key: string) => key) as unknown as Parameters<typeof onCallFindingText>[1];

const summary = (tier: StatutoryFindingSummary["tier"]): StatutoryFindingSummary => ({
	tier,
	used: { unit: "minutes", value: 720 },
	limit: { unit: "minutes", value: 750 },
});

describe("on-call weekly band texts (#1992)", () => {
	it("tells a week approaching the band limit from a week above the band", () => {
		const text = (tier: StatutoryFindingSummary["tier"]) =>
			onCallFindingText({ kind: "on_call_weekly_over_band", summary: summary(tier) }, t);

		expect(text("warning")).toBe("common.onCall.finding.nearBand");
		expect(text("critical")).toBe("common.onCall.finding.nearBand");
		expect(text("exceeded")).toBe("common.onCall.finding.overBand");
	});

	it("does the same for planners in Scheduling and Staffing", () => {
		const text = (tier: StatutoryFindingSummary["tier"]) =>
			onCallWarningText(
				{
					statutoryKind: "on_call_weekly_over_band",
					summary: summary(tier),
				} as unknown as StatutoryComplianceFinding,
				t,
			);

		expect(text("critical")).toBe("scheduling:scheduling.statutory.onCall.nearBand");
		expect(text("exceeded")).toBe("scheduling:scheduling.statutory.onCall.overBand");
	});
});

describe("on-call frame text (#2132)", () => {
	it("lists each weekday's slots with the weekday in the viewer's language", () => {
		expect(
			formatOnCallFrame(
				[
					{ weekday: 1, startMinute: 480, endMinute: 720 },
					{ weekday: 7, startMinute: 1320, endMinute: 1440 },
					{ weekday: 1, startMinute: 780, endMinute: 1020 },
				],
				"en",
			),
		).toBe("Mon 08:00–12:00, 13:00–17:00 · Sun 22:00–24:00");
		expect(formatOnCallFrame([{ weekday: 2, startMinute: 0, endMinute: 360 }], "de")).toBe(
			"Di 00:00–06:00",
		);
	});

	it("has no text for a frame that is not recorded", () => {
		expect(formatOnCallFrame([], "en")).toBeNull();
	});
});

describe("on-call frame not recorded notice (#2133)", () => {
	it("has its own text, not the generic rule-at-risk fallback", () => {
		expect(onCallFindingText({ kind: "on_call_frame_unrecorded", summary: {} }, t)).toBe(
			"common.onCall.finding.frameUnrecorded",
		);
	});

	it("says in English and German that Z8 has no frame recorded, never that the employer set none", () => {
		expect(enCommon.common.onCall.finding.frameUnrecorded).toBe(
			"Z8 has no time frame (reference days and hours) recorded for these on-call terms, so it cannot check calls against it. Record the frame the employer has set.",
		);
		expect(deCommon.common.onCall.finding.frameUnrecorded).toBe(
			"In Z8 ist für diese Abrufbedingungen kein Zeitrahmen (Referenztage und -stunden) erfasst, daher kann Z8 Abrufe nicht daran prüfen. Erfassen Sie den Zeitrahmen, den der Arbeitgeber festgelegt hat.",
		);
	});
});

describe("note above the status card's findings (#2133)", () => {
	const unrecorded = { kind: "on_call_frame_unrecorded", severity: "info" };
	const warning = { kind: "on_call_short_notice", severity: "warning" };
	const runningWeek = { kind: "on_call_weekly_under_band", severity: "info" };

	it("gives an all-clear only when every check could run", () => {
		expect(onCallFindingsNote([], t)).toBe("common.onCall.noFindings");
		expect(onCallFindingsNote([runningWeek], t)).toBe("common.onCall.noFindings");
		expect(onCallFindingsNote([warning], t)).toBeNull();
	});

	it("says calls cannot be checked when a frame is not recorded, with or without warnings", () => {
		expect(onCallFindingsNote([unrecorded], t)).toBe("common.onCall.frameNotChecked");
		expect(onCallFindingsNote([unrecorded, warning], t)).toBe("common.onCall.frameNotChecked");
	});
});
