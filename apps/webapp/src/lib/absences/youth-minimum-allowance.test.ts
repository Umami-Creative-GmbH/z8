import { beforeAll, describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { createTestTolgee } from "@/test/render-with-translations";
import { explainVacationAllowance } from "./prorated-allowance-explanation";
import {
	type AllowanceRate,
	type EmploymentStint,
	resolveVacationAllowance,
} from "./prorated-allowance";

/** A German-designated rate (#2057) over the dates, with a 20-day policy. */
function germanRate(
	startDate: string,
	endDate: string,
	workingDaysPerWeek = 5,
	overrides: Partial<AllowanceRate> = {},
): AllowanceRate {
	return {
		startDate,
		endDate,
		referenceAnnualDays: 20,
		referenceStatutoryMinimumDays: 20,
		workingDaysPerWeek,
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
	birthday: string | null;
	rates?: AllowanceRate[];
	employments?: EmploymentStint[];
	year?: number;
	prorate?: boolean;
}) {
	const year = input.year ?? 2026;
	return resolveVacationAllowance({
		policy: {
			defaultAnnualDays: "20",
			accrualType: "annual",
			prorateInStartAndExitYear: input.prorate ?? true,
			statutoryMinimumDays: "20",
			allowanceRates: input.rates ?? [germanRate(`${year}-01-01`, `${year}-12-31`)],
		},
		employments: input.employments ?? [stint("2020-01-01")],
		birthday: input.birthday ? parsePlainDate(input.birthday) : null,
		year,
	});
}

describe("youth minimum (§ 19 Abs. 2 JArbSchG)", () => {
	it("gives a 15-year-old on 1 January 30 Werktage, 25 days on a five-day week", () => {
		const allowance = allowanceOf({ birthday: "2010-06-01" });
		expect(allowance.fullAllowance).toBe(25);
		expect(allowance.days).toBe(25);
	});

	it("gives a 16-year-old on 1 January 27 Werktage, 22.5 days on a five-day week", () => {
		expect(allowanceOf({ birthday: "2009-06-01" }).days).toBe(22.5);
	});

	it("gives a 17-year-old on 1 January 25 Werktage, rounded up once to 20.84 days", () => {
		const allowance = allowanceOf({ birthday: "2008-06-01" });
		expect(allowance.days).toBe(20.84);
		expect(allowance.statutoryMinimum).toMatchObject({
			policyDays: 20,
			days: 20.84,
			youth: { werktage: 25, days: 20.84, raisedAllowance: true },
		});
	});

	it("gives nobody who turns 18 on 1 January a youth minimum", () => {
		const allowance = allowanceOf({ birthday: "2008-01-01" });
		expect(allowance.days).toBe(20);
		expect(allowance.statutoryMinimum).toBeUndefined();
	});

	it("keeps the under-16 minimum for someone who turns 16 on 2 January", () => {
		expect(allowanceOf({ birthday: "2010-01-02" }).days).toBe(25);
	});

	it("converts 30 Werktage on a four-day week to 20 days", () => {
		const allowance = allowanceOf({
			birthday: "2011-06-01",
			rates: [germanRate("2026-01-01", "2026-12-31", 4, { referenceAnnualDays: 16 })],
		});
		expect(allowance.days).toBe(20);
	});

	it("weights a mid-year schedule change per period", () => {
		// 30 Werktage: half a year at 6/6 (30 days) and half at 3/6 (15 days) → 22.5 days.
		const allowance = allowanceOf({
			birthday: "2011-06-01",
			rates: [
				germanRate("2026-01-01", "2026-06-30", 6, { referenceAnnualDays: 10 }),
				germanRate("2026-07-01", "2026-12-31", 3, { referenceAnnualDays: 10 }),
			],
		});
		expect(allowance.days).toBe(22.5);
		expect(allowance.statutoryMinimum?.youth?.periods).toEqual([
			{ startDate: "2026-01-01", endDate: "2026-06-30", workingDaysPerWeek: 6 },
			{ startDate: "2026-07-01", endDate: "2026-12-31", workingDaysPerWeek: 3 },
		]);
	});

	it("floors the prorated allowance of a mid-year hire after the waiting period", () => {
		// Hired 1 March: 10 employment months of a 20-day policy earn 16.67 → 17 days.
		const allowance = allowanceOf({
			birthday: "2010-06-01",
			employments: [stint("2026-03-01")],
		});
		expect(allowance.reason.kind).toBe("prorated");
		expect(allowance.days).toBe(25);
		expect(allowance.statutoryMinimum?.youth?.raisedAllowance).toBe(true);
	});

	it("prorates without the floor for a hire whose waiting period ends after the year", () => {
		const allowance = allowanceOf({
			birthday: "2010-06-01",
			employments: [stint("2026-09-01")],
		});
		// 4 months of the 25-day youth minimum: 8.33 days.
		expect(allowance.days).toBe(8.33);
	});

	it("does not apply to a policy period without the German designation", () => {
		const allowance = allowanceOf({
			birthday: "2010-06-01",
			rates: [germanRate("2026-01-01", "2026-12-31", 5, { germanStatutoryEntitlement: false })],
		});
		expect(allowance.days).toBe(20);
		expect(allowance.statutoryMinimum).toBeUndefined();
	});

	it("does not apply to leave years before 2026", () => {
		expect(allowanceOf({ birthday: "2010-06-01", year: 2025 }).days).toBe(20);
	});

	it("does not apply without a birthday", () => {
		expect(allowanceOf({ birthday: null }).days).toBe(20);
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

		it("names the legal basis, the Werktage, the conversion and the result", () => {
			expect(explain(allowanceOf({ birthday: "2008-06-01" }))).toBe(
				"20.84 days: youth minimum (§ 19 Abs. 2 JArbSchG): 25 Werktage on 5 working days per week = 20.84 days",
			);
		});

		it("explains a raised prorated allowance without showing the birth date", () => {
			const text = explain(
				allowanceOf({ birthday: "2010-06-01", employments: [stint("2026-03-01")] }),
			);
			expect(text).toBe(
				"25 of 25 days, prorated: started 1 Mar 2026, 10 full employment months, statutory minimum applies; youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week = 25 days",
			);
			expect(text).not.toMatch(/2010/);
		});

		it("names each working week of a mid-year schedule change", () => {
			expect(
				explain(
					allowanceOf({
						birthday: "2011-06-01",
						rates: [
							germanRate("2026-01-01", "2026-06-30", 6, { referenceAnnualDays: 10 }),
							germanRate("2026-07-01", "2026-12-31", 3, { referenceAnnualDays: 10 }),
						],
					}),
				),
			).toContain(
				"youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 6 working days per week from 1 Jan 2026 to 30 Jun 2026, 3 working days per week from 1 Jul 2026 to 31 Dec 2026 = 22.5 days",
			);
		});

		it("says nothing about a youth minimum that does not raise the allowance", () => {
			const allowance = allowanceOf({
				birthday: "2008-06-01",
				rates: [germanRate("2026-01-01", "2026-12-31", 5, { referenceAnnualDays: 30 })],
			});
			expect(allowance.statutoryMinimum?.youth?.raisedAllowance).toBe(false);
			expect(explain(allowance)).toBeNull();
		});
	});

	it("leaves a custom allowance final but reports the effective minimum", () => {
		const allowance = resolveVacationAllowance({
			policy: {
				defaultAnnualDays: "20",
				accrualType: "annual",
				prorateInStartAndExitYear: true,
				statutoryMinimumDays: "20",
				allowanceRates: [germanRate("2026-01-01", "2026-12-31")],
			},
			customAnnualDays: "18",
			employments: [stint("2020-01-01")],
			birthday: parsePlainDate("2010-06-01"),
			year: 2026,
		});
		expect(allowance.days).toBe(18);
		expect(allowance.statutoryMinimum?.days).toBe(25);
	});
});
