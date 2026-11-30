/**
 * #2137: a custom allowance stays the contractual amount, but the balance reads it floored at the
 * statutory floor: the effective statutory minimum (the policy's, or the youth minimum under
 * § 19 Abs. 2 JArbSchG) over German-designated dates, prorated by itself in a part year. HR learns
 * when the youth minimum could not be assessed.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { createTestTolgee } from "@/test/render-with-translations";
import {
	explainCustomAllowanceBelowStatutoryFloor,
	explainVacationAllowance,
	explainYouthMinimumAssessment,
} from "./prorated-allowance-explanation";
import {
	type AllowanceRate,
	type EmploymentStint,
	resolveVacationAllowance,
} from "./prorated-allowance";
import { ownYearStatutoryDays } from "./vacation-calculator";

function germanRate(
	startDate: string,
	endDate: string,
	overrides: Partial<AllowanceRate> = {},
): AllowanceRate {
	return {
		startDate,
		endDate,
		referenceAnnualDays: 20,
		referenceStatutoryMinimumDays: 20,
		workingDaysPerWeek: 5,
		germanStatutoryEntitlement: true,
		...overrides,
	};
}

function stint(startDate: string | null, lastWorkingDay: string | null = null): EmploymentStint {
	return {
		startDate: startDate ? parsePlainDate(startDate) : null,
		lastWorkingDay: lastWorkingDay ? parsePlainDate(lastWorkingDay) : null,
	};
}

function allowanceOf(input: {
	custom?: string;
	birthday: string | null;
	annualDays?: number;
	rates?: AllowanceRate[];
	employments?: EmploymentStint[];
	year?: number;
	accrual?: boolean;
	assessed?: boolean;
}) {
	const year = input.year ?? 2026;
	const annualDays = input.annualDays ?? 20;
	return resolveVacationAllowance({
		policy: {
			defaultAnnualDays: String(annualDays),
			accrualType: input.accrual ? "monthly" : "annual",
			prorateInStartAndExitYear: true,
			statutoryMinimumDays: "20",
			allowanceRates: input.rates ?? [
				germanRate(`${year}-01-01`, `${year}-12-31`, { referenceAnnualDays: annualDays }),
			],
			statutoryMinimumAssessed: input.assessed ?? true,
		},
		customAnnualDays: input.custom ?? null,
		employments: input.employments ?? [stint("2020-01-01")],
		birthday: input.birthday ? parsePlainDate(input.birthday) : null,
		year,
	});
}

const statutoryOf = (allowance: ReturnType<typeof allowanceOf>, annualDays = 20) =>
	ownYearStatutoryDays({
		policy: { defaultAnnualDays: String(annualDays), statutoryMinimumDays: "20" },
		allowance,
		earnedDays: allowance.days,
	});

describe("custom allowance floored at the statutory minimum (#2137)", () => {
	it("raises a minor's custom allowance below the youth minimum to it", () => {
		// A 15-year-old on 1 January: 30 Werktage on a five-day week = 25 days.
		const allowance = allowanceOf({ custom: "18", birthday: "2010-06-01" });
		expect(allowance.days).toBe(25);
		expect(allowance.fullAllowance).toBe(25);
		expect(allowance.customAllowanceDays).toBe(18);
		expect(allowance.statutoryFloor).toEqual({
			days: 25,
			annualDays: 25,
			basis: "youth_minimum",
			proration: null,
		});
		expect(allowance.reason).toEqual({ kind: "none", cause: "custom_allowance" });
	});

	it("keeps a custom allowance above the floor", () => {
		const allowance = allowanceOf({ custom: "28", birthday: "2010-06-01" });
		expect(allowance.days).toBe(28);
		expect(allowance.customAllowanceDays).toBeUndefined();
	});

	it("raises an adult's custom allowance to the policy's statutory minimum on German dates", () => {
		const allowance = allowanceOf({ custom: "15", birthday: "1990-06-01" });
		expect(allowance.days).toBe(20);
		expect(allowance.customAllowanceDays).toBe(15);
		expect(allowance.statutoryFloor?.basis).toBe("policy_minimum");
	});

	it("floors without a birthday at the policy's statutory minimum", () => {
		expect(allowanceOf({ custom: "15", birthday: null }).days).toBe(20);
	});

	it("does not floor an adult under a policy without the German designation", () => {
		const allowance = allowanceOf({
			custom: "15",
			birthday: "1990-06-01",
			rates: [germanRate("2026-01-01", "2026-12-31", { germanStatutoryEntitlement: false })],
		});
		expect(allowance.days).toBe(15);
		expect(allowance.statutoryFloor).toBeUndefined();
	});

	it("does not floor a minor under a policy without the German designation", () => {
		const allowance = allowanceOf({
			custom: "18",
			birthday: "2010-06-01",
			rates: [germanRate("2026-01-01", "2026-12-31", { germanStatutoryEntitlement: false })],
		});
		expect(allowance.days).toBe(18);
	});

	it("does not floor leave years before 2026", () => {
		expect(allowanceOf({ custom: "18", birthday: "2010-06-01", year: 2025 }).days).toBe(18);
	});

	it("floors only the German share of a year partly under a German-designated policy", () => {
		// Jan–Jun German (25 × 6/12 = 12.5), Jul–Dec not: the floor is 12.5 days.
		const allowance = allowanceOf({
			custom: "10",
			birthday: "2010-06-01",
			rates: [
				germanRate("2026-01-01", "2026-06-30"),
				germanRate("2026-07-01", "2026-12-31", { germanStatutoryEntitlement: false }),
			],
		});
		expect(allowance.days).toBe(12.5);
	});

	describe("a part year: the minimum itself prorated, whatever the policy's allowance", () => {
		const partYear = (birthday: string, startDate: string, custom = "1") =>
			allowanceOf({ custom, birthday, annualDays: 30, employments: [stint(startDate)] });

		it("gives a 16-year-old hired 1 September 22.5 × 4/12 = 7.5 → 8 (half-day rule)", () => {
			const allowance = partYear("2009-06-01", "2026-09-01");
			expect(allowance.statutoryFloor).toEqual({
				days: 8,
				annualDays: 22.5,
				basis: "youth_minimum",
				proration: { employmentMonths: 4, employments: 1, exactDays: 7.5 },
			});
			expect(allowance.days).toBe(8);
		});

		it("gives a 17-year-old hired 1 September 20.83 × 4/12 = 6.94 → 7", () => {
			expect(partYear("2008-06-01", "2026-09-01").days).toBe(7);
		});

		it("gives a 15-year-old hired 1 October 25 × 3/12 = 6.25", () => {
			expect(partYear("2010-06-01", "2026-10-01").days).toBe(6.25);
		});

		it("gives an adult hired 1 October 20 × 3/12 = 5", () => {
			expect(partYear("1990-06-01", "2026-10-01").days).toBe(5);
		});

		it("keeps a part-year custom allowance above the prorated floor", () => {
			const allowance = partYear("2010-06-01", "2026-10-01", "10");
			expect(allowance.days).toBe(10);
			expect(statutoryOf(allowance, 30)).toBe(6.25);
		});

		it("reports the whole minimum, not a proration, when a rehire year reaches one minimum", () => {
			// Jan–Jul floor-eligible (25), rehired 1 October (6.25): capped at one minimum, 25.
			const allowance = allowanceOf({
				custom: "1",
				birthday: "2010-06-01",
				annualDays: 30,
				employments: [stint("2020-01-01", "2026-07-31"), stint("2026-10-01")],
			});
			expect(allowance.statutoryFloor).toEqual({
				days: 25,
				annualDays: 25,
				basis: "youth_minimum",
				proration: null,
			});
		});

		it("floors after the waiting period at the full minimum", () => {
			// Hired 1 March: the waiting period ends in August, so the full 25 days are due.
			const allowance = partYear("2010-06-01", "2026-03-01");
			expect(allowance.days).toBe(25);
			expect(allowance.statutoryFloor?.proration).toBeNull();
		});
	});

	it("classifies the floored part as statutory", () => {
		expect(statutoryOf(allowanceOf({ custom: "18", birthday: "2010-06-01" }))).toBe(25);
		expect(statutoryOf(allowanceOf({ custom: "28", birthday: "2010-06-01" }))).toBe(25);
		expect(statutoryOf(allowanceOf({ custom: "15", birthday: "1990-06-01" }))).toBe(20);
	});

	it("classifies a minor's prorated policy allowance by the prorated minimum, not the policy's days", () => {
		// 16-year-old hired 1 September on a 30-day policy: 10 days earned, 8 of them statutory.
		const allowance = allowanceOf({
			birthday: "2009-06-01",
			annualDays: 30,
			employments: [stint("2026-09-01")],
		});
		expect(allowance.days).toBe(10);
		expect(statutoryOf(allowance, 30)).toBe(8);
	});

	describe("on an accrual policy", () => {
		it("leaves the custom allowance to the accrual floor (#2136) but reports the floor", () => {
			const allowance = allowanceOf({ custom: "18", birthday: "2010-06-01", accrual: true });
			expect(allowance.days).toBe(18);
			expect(allowance.statutoryFloor?.days).toBe(25);
		});
	});

	it("reports the floor next to a policy allowance, for the save warning", () => {
		expect(allowanceOf({ birthday: "2008-06-01" }).statutoryFloor?.days).toBe(20.84);
	});

	describe("missing birthday", () => {
		it("keeps the policy allowance and marks the youth minimum as not assessed", () => {
			const allowance = allowanceOf({ birthday: null });
			expect(allowance.days).toBe(20);
			expect(allowance.statutoryMinimum).toEqual({
				policyDays: 20,
				youth: null,
				days: 20,
				youthNotAssessed: true,
			});
		});

		it("is not flagged without a German-designated date", () => {
			const allowance = allowanceOf({
				birthday: null,
				rates: [germanRate("2026-01-01", "2026-12-31", { germanStatutoryEntitlement: false })],
			});
			expect(allowance.statutoryMinimum?.youthNotAssessed).toBeUndefined();
		});

		it("is not flagged in a year without employment", () => {
			const allowance = allowanceOf({
				birthday: null,
				employments: [stint("2020-01-01", "2025-12-31")],
			});
			expect(allowance.statutoryMinimum?.youthNotAssessed).toBeUndefined();
		});

		it("is not flagged before 2026 or outside the rollout gate", () => {
			expect(
				allowanceOf({ custom: "18", birthday: null, year: 2025 }).statutoryMinimum,
			).toBeUndefined();
			expect(
				allowanceOf({
					custom: "18",
					birthday: null,
					assessed: false,
					rates: [germanRate("2026-01-01", "2026-12-31", { germanStatutoryEntitlement: false })],
				}).statutoryMinimum,
			).toBeUndefined();
		});
	});

	describe("explanation", () => {
		let t: Parameters<typeof explainVacationAllowance>[0]["t"];
		beforeAll(async () => {
			const tolgee = createTestTolgee("en");
			await tolgee.run();
			t = (key, fallback, params) => tolgee.t(key, fallback, params);
		});
		const explain = (allowance: ReturnType<typeof allowanceOf>) =>
			explainVacationAllowance({ allowance, year: 2026, locale: "en-GB", t });

		it("names § 19 Abs. 2 JArbSchG when the youth minimum raises a custom allowance", () => {
			const text = explain(allowanceOf({ custom: "18", birthday: "2010-06-01" }));
			expect(text).toBe(
				"25 days: custom allowance of 18 days raised to the youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week = 25 days",
			);
			expect(text).not.toMatch(/2010/);
		});

		it("shows the annual minimum and its proration in a part year", () => {
			expect(
				explain(
					allowanceOf({
						custom: "5",
						birthday: "2010-06-01",
						employments: [stint("2026-10-01")],
					}),
				),
			).toBe(
				"6.25 days: custom allowance of 5 days raised to the youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week = 25 days, prorated 25 × 3/12 = 6.25 days",
			);
		});

		it("shows the half-day rounding of a prorated minimum", () => {
			expect(
				explain(
					allowanceOf({
						custom: "1",
						birthday: "2009-06-01",
						annualDays: 30,
						employments: [stint("2026-09-01")],
					}),
				),
			).toBe(
				"8 days: custom allowance of 1 days raised to the youth minimum (§ 19 Abs. 2 JArbSchG): 27 Werktage on 5 working days per week = 22.5 days, prorated 22.5 × 4/12 = 7.5, rounded up to 8 days (§ 5 Abs. 2 BUrlG)",
			);
		});

		it("names the whole minimum a capped rehire on a reduced schedule keeps", () => {
			// Jan–Jul on 5 days owes the full 20; rehired 1 October on 2 days: 8 × 3/12 = 2. The year
			// keeps one minimum of 20, though its weighted annual minimum is only 16.4.
			const allowance = allowanceOf({
				custom: "3",
				birthday: "1990-06-01",
				rates: [
					germanRate("2026-01-01", "2026-07-31"),
					germanRate("2026-08-01", "2026-12-31", { workingDaysPerWeek: 2 }),
				],
				employments: [stint("2020-01-01", "2026-07-31"), stint("2026-10-01")],
			});
			expect(allowance.days).toBe(20);
			expect(explain(allowance)).toBe(
				"20 days: custom allowance of 3 days raised to the statutory minimum (§ 3 BUrlG, vacation policy) = 20 days",
			);
		});

		it("names the whole youth minimum a capped rehire on a reduced schedule keeps", () => {
			// A 15-year-old: Jan–Jul on 5 days owes the full 25; rehired 1 October on 2 days:
			// 10 × 3/12 = 2.5 → 3. The year keeps 25, though the weighted youth minimum is 20.5.
			const allowance = allowanceOf({
				custom: "3",
				birthday: "2010-06-01",
				rates: [
					germanRate("2026-01-01", "2026-07-31"),
					germanRate("2026-08-01", "2026-12-31", { workingDaysPerWeek: 2 }),
				],
				employments: [stint("2020-01-01", "2026-07-31"), stint("2026-10-01")],
			});
			expect(allowance.days).toBe(25);
			const text = explain(allowance);
			expect(text).toContain("youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on ");
			expect(text).toContain("= 20.5 days, the year keeps the full minimum of 25 days");
		});

		it("rounds the whole year's prorated minimum in the explanation, not one employment", () => {
			// Jan–Jul owes its full 10-day minimum; rehired 5 November at a 30-day minimum: one full
			// month, 2.5 → 3. Together 12.5, rounded up to 13.
			const allowance = allowanceOf({
				custom: "1",
				birthday: "1990-06-01",
				rates: [
					germanRate("2026-01-01", "2026-07-31", { referenceStatutoryMinimumDays: 10 }),
					germanRate("2026-08-01", "2026-12-31", {
						referenceAnnualDays: 30,
						referenceStatutoryMinimumDays: 30,
					}),
				],
				employments: [stint("2020-01-01", "2026-07-31"), stint("2026-11-05")],
			});
			expect(allowance.days).toBe(13);
			expect(explain(allowance)).toContain(
				"prorated over 2 employments = 12.5, rounded up to 13 days (§ 5 Abs. 2 BUrlG)",
			);
		});

		it("names § 3 BUrlG when the policy's statutory minimum binds", () => {
			expect(explain(allowanceOf({ custom: "15", birthday: "1990-06-01" }))).toBe(
				"20 days: custom allowance of 15 days raised to the statutory minimum (§ 3 BUrlG, vacation policy) = 20 days",
			);
			expect(
				explain(
					allowanceOf({
						custom: "3",
						birthday: "1990-06-01",
						employments: [stint("2026-10-01")],
					}),
				),
			).toBe(
				"5 days: custom allowance of 3 days raised to the statutory minimum (§ 3 BUrlG, vacation policy) = 20 days, prorated 20 × 3/12 = 5 days",
			);
		});

		it("says nothing for a custom allowance the floor does not raise", () => {
			expect(explain(allowanceOf({ custom: "28", birthday: "2010-06-01" }))).toBeNull();
		});

		it("gives HR a note when the youth minimum could not be assessed", () => {
			expect(explainYouthMinimumAssessment({ allowance: allowanceOf({ birthday: null }), t })).toBe(
				"Youth minimum (§ 19 Abs. 2 JArbSchG) not assessed: no birthday is recorded. Add it if the employee may be under 18.",
			);
			expect(
				explainYouthMinimumAssessment({ allowance: allowanceOf({ birthday: "1990-06-01" }), t }),
			).toBeNull();
		});

		it("warns about a custom allowance below the floor, citing the binding minimum", () => {
			const warn = (birthday: string, custom: string) =>
				explainCustomAllowanceBelowStatutoryFloor({
					customAnnualDays: custom,
					floor: allowanceOf({ birthday }).statutoryFloor,
					t,
				});
			expect(warn("2010-06-01", "18")).toBe(
				"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the balance uses 25 days.",
			);
			expect(warn("1990-06-01", "15")).toBe(
				"Below the statutory minimum (§ 3 BUrlG) of 20 days. You can save it, but the balance uses 20 days.",
			);
			expect(warn("1990-06-01", "20")).toBeNull();
			expect(warn("1990-06-01", "")).toBeNull();
		});

		it("warns on an accrual policy that the accrual uses the minimum", () => {
			expect(
				explainCustomAllowanceBelowStatutoryFloor({
					customAnnualDays: "18",
					floor: allowanceOf({ birthday: "2010-06-01", accrual: true }).statutoryFloor,
					accrualPolicy: true,
					t,
				}),
			).toBe(
				"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the employee is still entitled to 25 days.",
			);
		});
	});
});
