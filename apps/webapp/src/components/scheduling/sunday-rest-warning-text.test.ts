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

	it("cites § 12 where a collective arrangement sets the minimum (#2125)", () => {
		expect(
			statutoryWarningText(
				finding({
					severity: "critical",
					legalReference: "§ 11 Abs. 1 ArbZG i. V. m. § 12 Satz 1 Nr. 1 ArbZG",
					summary: {
						tier: "exceeded",
						used: { unit: "days", value: 43 },
						limit: { unit: "days", value: 42 },
					},
				}),
				t as never,
			),
		).toBe(
			"Free Sundays 2026: 43 Sundays worked or planned, at most 42 allow the annual minimum of free Sundays (§ 11 Abs. 1 ArbZG i. V. m. § 12 Satz 1 Nr. 1 ArbZG)",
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

describe("ArbZG § 11 replacement rest day warning text (#2124)", () => {
	const replacement = (overrides: Partial<StatutoryComplianceFinding>) =>
		finding({
			statutoryKind: "arbzg_sunday_replacement_missing",
			severity: "critical",
			subjectKey: "2026-11-15",
			legalReference: "§ 11 Abs. 3 Satz 1 ArbZG",
			summary: { tier: "exceeded" },
			evidence: { start: "2026-11-02", endExclusive: "2026-11-29" },
			...overrides,
		});

	it("names the worked Sunday without a replacement day", () => {
		expect(statutoryWarningText(replacement({}), t as never, "en")).toBe(
			"Sunday Nov 15, 2026 worked: no free Monday–Saturday is left as its replacement rest day (§ 11 Abs. 3 Satz 1 ArbZG)",
		);
	});

	it("names the worked public holiday without a replacement day", () => {
		expect(
			statutoryWarningText(
				replacement({
					statutoryKind: "arbzg_holiday_replacement_missing",
					subjectKey: "2026-10-03",
					legalReference: "§ 11 Abs. 3 Satz 2 ArbZG",
				}),
				t as never,
				"en",
			),
		).toBe(
			"Public holiday Oct 3, 2026 worked: no free Monday–Saturday is left as its replacement rest day (§ 11 Abs. 3 Satz 2 ArbZG)",
		);
	});

	it("names the worked day whose replacement day has no rest beside it (#2126)", () => {
		const restless = (overrides: Partial<StatutoryComplianceFinding>) =>
			statutoryWarningText(
				replacement({
					statutoryKind: "arbzg_replacement_rest_adjacency",
					severity: "warning",
					legalReference: "§ 11 Abs. 4 ArbZG",
					summary: { tier: "exceeded", limit: { unit: "minutes", value: 660 } },
					...overrides,
				}),
				t as never,
				"en",
			);
		expect(restless({})).toBe(
			"Sunday Nov 15, 2026 worked: no replacement rest day with 11 hours of uninterrupted rest directly before or after it is left (§ 11 Abs. 4 ArbZG)",
		);
		expect(
			restless({
				subjectKey: "2026-10-03",
				provisional: true,
				summary: { tier: "warning", limit: { unit: "minutes", value: 630 } },
				evidence: { start: "2026-08-09", endExclusive: "2026-11-18" },
			}),
		).toBe(
			"Public holiday Oct 3, 2026 worked: no replacement rest day with 10.5 hours of uninterrupted rest directly before or after it is planned yet (provisional: rests on days without a roster, the first on Nov 18, 2026)",
		);
	});

	it("says a provisional one has no replacement day planned yet", () => {
		expect(
			statutoryWarningText(
				replacement({
					severity: "warning",
					summary: { tier: "warning" },
					provisional: true,
					evidence: { start: "2026-11-02", endExclusive: "2026-11-18" },
				}),
				t as never,
				"en",
			),
		).toBe(
			"Sunday Nov 15, 2026 worked: no replacement rest day planned yet (provisional: rests on days without a roster, the first on Nov 18, 2026)",
		);
	});
});
