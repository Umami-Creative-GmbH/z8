/**
 * #2137: a custom allowance stays the contractual amount, but the balance reads it floored at the
 * youth minimum (§ 19 Abs. 2 JArbSchG), and HR learns when the youth minimum could not be assessed.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { createTestTolgee } from "@/test/render-with-translations";
import {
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

function customAllowanceOf(input: {
	custom: string;
	birthday: string | null;
	rates?: AllowanceRate[];
	employments?: EmploymentStint[];
	year?: number;
	accrual?: boolean;
	assessed?: boolean;
}) {
	const year = input.year ?? 2026;
	return resolveVacationAllowance({
		policy: {
			defaultAnnualDays: "20",
			accrualType: input.accrual ? "monthly" : "annual",
			prorateInStartAndExitYear: true,
			statutoryMinimumDays: "20",
			allowanceRates: input.rates ?? [germanRate(`${year}-01-01`, `${year}-12-31`)],
			statutoryMinimumAssessed: input.assessed ?? true,
		},
		customAnnualDays: input.custom,
		employments: input.employments ?? [stint("2020-01-01")],
		birthday: input.birthday ? parsePlainDate(input.birthday) : null,
		year,
	});
}

const statutoryOf = (allowance: ReturnType<typeof customAllowanceOf>) =>
	ownYearStatutoryDays({
		policy: { defaultAnnualDays: "20", statutoryMinimumDays: "20" },
		allowance,
		earnedDays: allowance.days,
	});

describe("custom allowance floored by the youth minimum (#2137)", () => {
	it("raises a custom allowance below the youth minimum to it", () => {
		// A 15-year-old on 1 January: 30 Werktage on a five-day week = 25 days.
		const allowance = customAllowanceOf({ custom: "18", birthday: "2010-06-01" });
		expect(allowance.days).toBe(25);
		expect(allowance.fullAllowance).toBe(25);
		expect(allowance.customAllowanceDays).toBe(18);
		expect(allowance.statutoryMinimum?.youth?.raisedAllowance).toBe(true);
		expect(allowance.reason).toEqual({ kind: "none", cause: "custom_allowance" });
	});

	it("keeps a custom allowance above the youth minimum", () => {
		const allowance = customAllowanceOf({ custom: "28", birthday: "2010-06-01" });
		expect(allowance.days).toBe(28);
		expect(allowance.customAllowanceDays).toBeUndefined();
		expect(allowance.statutoryMinimum?.youth?.raisedAllowance).toBe(false);
	});

	it("leaves an adult's custom allowance as it is", () => {
		expect(customAllowanceOf({ custom: "15", birthday: "1990-06-01" }).days).toBe(15);
	});

	it("does not floor under a policy period without the German designation", () => {
		const allowance = customAllowanceOf({
			custom: "18",
			birthday: "2010-06-01",
			rates: [germanRate("2026-01-01", "2026-12-31", { germanStatutoryEntitlement: false })],
		});
		expect(allowance.days).toBe(18);
	});

	it("does not floor leave years before 2026", () => {
		expect(customAllowanceOf({ custom: "18", birthday: "2010-06-01", year: 2025 }).days).toBe(18);
	});

	it("floors a part year at the prorated youth minimum, not the full one", () => {
		// Hired 1 October, still in the waiting period: 25 × 3/12 = 6.25 days are statutory.
		const allowance = customAllowanceOf({
			custom: "5",
			birthday: "2010-06-01",
			employments: [stint("2026-10-01")],
		});
		expect(allowance.days).toBe(6.25);
		expect(allowance.customAllowanceDays).toBe(5);
		expect(statutoryOf(allowance)).toBe(6.25);
	});

	it("keeps a part-year custom allowance above the prorated youth minimum", () => {
		const allowance = customAllowanceOf({
			custom: "10",
			birthday: "2010-06-01",
			employments: [stint("2026-10-01")],
		});
		expect(allowance.days).toBe(10);
		// Only the prorated youth minimum is statutory; the rest is contractual.
		expect(statutoryOf(allowance)).toBe(6.25);
	});

	it("floors a part year after the waiting period at the full youth minimum", () => {
		// Hired 1 March: the waiting period ends in August, so the full 25 days are due.
		const allowance = customAllowanceOf({
			custom: "12",
			birthday: "2010-06-01",
			employments: [stint("2026-03-01")],
		});
		expect(allowance.days).toBe(25);
	});

	it("does not floor a custom allowance on an accrual policy (#2136 floors accrual)", () => {
		expect(customAllowanceOf({ custom: "18", birthday: "2010-06-01", accrual: true }).days).toBe(
			18,
		);
	});

	it("classifies the floored part as statutory", () => {
		const raised = customAllowanceOf({ custom: "18", birthday: "2010-06-01" });
		expect(statutoryOf(raised)).toBe(25);
		const above = customAllowanceOf({ custom: "28", birthday: "2010-06-01" });
		expect(statutoryOf(above)).toBe(25);
	});

	it("reports the youth floor of the year next to any allowance, for the save warning", () => {
		expect(customAllowanceOf({ custom: "28", birthday: "2010-06-01" }).youthFloorDays).toBe(25);
		const policyOnly = resolveVacationAllowance({
			policy: {
				defaultAnnualDays: "20",
				accrualType: "annual",
				prorateInStartAndExitYear: true,
				statutoryMinimumDays: "20",
				allowanceRates: [germanRate("2026-01-01", "2026-12-31")],
			},
			employments: [stint("2020-01-01")],
			birthday: parsePlainDate("2008-06-01"),
			year: 2026,
		});
		expect(policyOnly.youthFloorDays).toBe(20.84);
		expect(customAllowanceOf({ custom: "15", birthday: "1990-06-01" }).youthFloorDays).toBe(
			undefined,
		);
	});

	describe("missing birthday", () => {
		it("keeps the allowance and marks the youth minimum as not assessed", () => {
			const allowance = customAllowanceOf({ custom: "18", birthday: null });
			expect(allowance.days).toBe(18);
			expect(allowance.statutoryMinimum).toEqual({
				policyDays: 20,
				youth: null,
				days: 20,
				youthNotAssessed: true,
			});
		});

		it("marks a policy allowance without a birthday as not assessed", () => {
			const allowance = resolveVacationAllowance({
				policy: {
					defaultAnnualDays: "20",
					accrualType: "annual",
					prorateInStartAndExitYear: true,
					statutoryMinimumDays: "20",
					allowanceRates: [germanRate("2026-01-01", "2026-12-31")],
					statutoryMinimumAssessed: true,
				},
				employments: [stint("2020-01-01")],
				birthday: null,
				year: 2026,
			});
			expect(allowance.days).toBe(20);
			expect(allowance.statutoryMinimum?.youthNotAssessed).toBe(true);
		});

		it("is not flagged without a German-designated date", () => {
			const allowance = customAllowanceOf({
				custom: "18",
				birthday: null,
				rates: [germanRate("2026-01-01", "2026-12-31", { germanStatutoryEntitlement: false })],
			});
			expect(allowance.statutoryMinimum?.youthNotAssessed).toBeUndefined();
		});

		it("is not flagged before 2026 or outside the rollout gate", () => {
			expect(
				customAllowanceOf({ custom: "18", birthday: null, year: 2025 }).statutoryMinimum,
			).toBeUndefined();
			expect(
				customAllowanceOf({ custom: "18", birthday: null, assessed: false }).statutoryMinimum,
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

		it("names § 19 Abs. 2 JArbSchG when the youth minimum raises a custom allowance", () => {
			const text = explainVacationAllowance({
				allowance: customAllowanceOf({ custom: "18", birthday: "2010-06-01" }),
				year: 2026,
				locale: "en-GB",
				t,
			});
			expect(text).toBe(
				"25 days: custom allowance of 18 days raised to the youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week = 25 days",
			);
			expect(text).not.toMatch(/2010/);
		});

		it("says nothing for a custom allowance the youth minimum does not raise", () => {
			expect(
				explainVacationAllowance({
					allowance: customAllowanceOf({ custom: "28", birthday: "2010-06-01" }),
					year: 2026,
					locale: "en-GB",
					t,
				}),
			).toBeNull();
		});

		it("gives HR a note when the youth minimum could not be assessed", () => {
			expect(
				explainYouthMinimumAssessment({
					allowance: customAllowanceOf({ custom: "18", birthday: null }),
					t,
				}),
			).toBe(
				"Youth minimum (§ 19 Abs. 2 JArbSchG) not assessed: no birthday is recorded. Add it if the employee may be under 18.",
			);
		});

		it("has no note when the youth minimum was assessed", () => {
			expect(
				explainYouthMinimumAssessment({
					allowance: customAllowanceOf({ custom: "18", birthday: "1990-06-01" }),
					t,
				}),
			).toBeNull();
		});
	});
});
