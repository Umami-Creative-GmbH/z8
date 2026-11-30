import { describe, expect, it } from "vitest";
import { workRestrictionMessage } from "@/lib/statutory/maternity/clock-out";
import { statutoryWarningText } from "@/components/scheduling/statutory-warning-text";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";
import { createTestTolgee } from "@/test/render-with-translations";
import { workRestrictionWarningMessage } from "./work-restriction-warning";

const t = createTestTolgee().t as unknown as Parameters<typeof workRestrictionWarningMessage>[1];

const planned = (restriction?: StatutoryComplianceFinding["restriction"], minutes?: number) =>
	statutoryWarningText(
		{
			type: "statutory",
			employeeId: "e",
			findingId: "f",
			statutoryKind: "work_restriction",
			domain: "work_restriction",
			severity: "critical",
			subjectKey: "shift:a",
			legalReference: "",
			summary: minutes === undefined ? {} : { limit: { unit: "minutes", value: minutes } },
			restriction,
			acknowledgementStatus: null,
			blocksPublication: true,
		},
		t,
	);

describe("the wording of a work restriction", () => {
	it.each([
		["no_work", 0, "no work may be planned in this period"],
		["max_daily_hours", 510, "at most 8.5 hours on a day"],
		["max_14_day_hours", 5400, "at most 90 hours in 14 consecutive days"],
		["min_rest", 660, "at least 11 hours of uninterrupted rest"],
		["no_evening_work", 0, "no work after 20:00"],
		["no_night_work", 0, "no work between 22:00 and 06:00"],
		["no_sunday_holiday_work", 0, "no work on Sundays and public holidays"],
		["monthly_average", 0, "no more than the contractual weekly hours on monthly average"],
	] as const)("is the same for planners and at clock-out (%s)", (restriction, minutes, limit) => {
		expect(planned(restriction, minutes)).toBe(`Conflicts with a work restriction: ${limit}`);
		const clockOut = `This work conflicts with a work restriction: ${limit}.`;
		expect(workRestrictionWarningMessage({ restriction, limitValue: minutes }, t, "en")).toBe(
			clockOut,
		);
		expect(workRestrictionMessage(restriction, minutes)).toBe(clockOut);
	});

	it("names no limit to planners when the finding names none", () => {
		expect(planned()).toBe("Conflicts with a work restriction");
	});

	it("writes hours in the reader's language", () => {
		expect(
			workRestrictionWarningMessage({ restriction: "max_daily_hours", limitValue: 510 }, t, "de"),
		).toContain("8,5 hours");
	});
});
