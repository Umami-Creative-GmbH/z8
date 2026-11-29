import { describe, expect, it } from "vitest";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";
import { statutoryDomainLabel, statutoryWarningText } from "./statutory-warning-text";

const t = (_key: string, fallback: string, params?: Record<string, unknown>) =>
	Object.entries(params ?? {}).reduce(
		(text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
		fallback,
	);

function finding(overrides: Partial<StatutoryComplianceFinding>): StatutoryComplianceFinding {
	return {
		type: "statutory",
		employeeId: "e1",
		findingId: "f1",
		statutoryKind: "arbzg_free_sundays_annual",
		domain: "sunday_holiday_rest",
		severity: "warning",
		subjectKey: "2026",
		legalReference: "§ 11 Abs. 1 ArbZG",
		summary: {
			tier: "warning",
			usedPercent: 81,
			used: { unit: "days", value: 30 },
			limit: { unit: "days", value: 37 },
		},
		acknowledgementStatus: "none",
		blocksPublication: false,
		provisional: false,
		...overrides,
	};
}

describe("ArbZG § 11 free-Sunday warning text (#2123)", () => {
	it("names the area", () => {
		expect(statutoryDomainLabel("sunday_holiday_rest", t as never)).toBe(
			"Sunday and holiday rest (§ 11 ArbZG)",
		);
	});

	it("counts the worked Sundays against those that may be worked", () => {
		expect(statutoryWarningText(finding({}), t as never)).toBe(
			"Free Sundays 2026: 30 of 37 Sundays that can be worked are worked or planned",
		);
	});

	it("says when the annual minimum can no longer be reached", () => {
		expect(
			statutoryWarningText(
				finding({
					severity: "critical",
					summary: {
						tier: "exceeded",
						used: { unit: "days", value: 38 },
						limit: { unit: "days", value: 37 },
					},
				}),
				t as never,
			),
		).toBe(
			"Free Sundays 2026: 38 Sundays worked or planned, at most 37 allow the annual minimum of free Sundays (§ 11 Abs. 1 ArbZG)",
		);
	});

	it("marks a provisional finding with the day its roster ends", () => {
		expect(
			statutoryWarningText(
				finding({
					provisional: true,
					evidence: { start: "2026-01-01", endExclusive: "2026-12-06" },
				}),
				t as never,
				"en",
			),
		).toBe(
			"Free Sundays 2026: 30 of 37 Sundays that can be worked are worked or planned (provisional: no roster from Dec 6, 2026)",
		);
	});
});
