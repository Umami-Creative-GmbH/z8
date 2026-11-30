import { beforeAll, describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { createTestTolgee } from "@/test/render-with-translations";
import { explainVacationAllowance } from "./prorated-allowance-explanation";
import { ownYearStatutoryDays } from "./vacation-calculator";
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
		// 4 months of the 25-day youth minimum: 8.333…, rounded up once to 8.34 days.
		expect(allowance.days).toBe(8.34);
	});

	it("does not apply to a policy period without the German designation", () => {
		const allowance = allowanceOf({
			birthday: "2010-06-01",
			rates: [germanRate("2026-01-01", "2026-12-31", 5, { germanStatutoryEntitlement: false })],
		});
		expect(allowance.days).toBe(20);
		expect(allowance.statutoryMinimum).toBeUndefined();
	});

	describe("a year only partly under a German-designated policy", () => {
		const halves = (referenceAnnualDays: number) => [
			germanRate("2026-01-01", "2026-06-30", 5, { referenceAnnualDays }),
			germanRate("2026-07-01", "2026-12-31", 5, {
				referenceAnnualDays,
				germanStatutoryEntitlement: false,
			}),
		];

		it("floors only the German share: 12.5 + 10 = 22.5 days on a 20-day policy", () => {
			const allowance = allowanceOf({ birthday: "2010-06-01", rates: halves(20) });
			expect(allowance.days).toBe(22.5);
			expect(allowance.statutoryMinimum).toMatchObject({
				days: 22.5,
				youth: { days: 12.5, raisedAllowance: true, coversEmployedDates: false },
			});
		});

		it("keeps the non-German share's own amount: 12.5 + 5 = 17.5 days on a 10-day policy", () => {
			expect(allowanceOf({ birthday: "2010-06-01", rates: halves(10) }).days).toBe(17.5);
		});
	});

	describe("rounding once at the end", () => {
		it("prorates the unrounded youth rate: hired 1 November, 25 × 5/6 × 2/12 = 3.4722 → 3.48", () => {
			const allowance = allowanceOf({
				birthday: "2008-06-01",
				employments: [stint("2026-11-01")],
			});
			expect(allowance.days).toBe(3.48);
		});

		it("rounds a prorated leaver's youth share up once: 16.67 × 6/12 → 8.34 on a 4-day week", () => {
			const allowance = allowanceOf({
				birthday: "2008-06-01",
				rates: [germanRate("2026-01-01", "2026-12-31", 4)],
				employments: [stint("2020-01-01", "2026-06-30")],
			});
			expect(allowance.reason.kind).toBe("prorated");
			expect(allowance.days).toBe(8.34);
		});

		it("rounds the youth shares of several employments in the year once, after summing", () => {
			// 25 × 5/6 × 2/12 = 3.4722 twice: 6.9444 → 6.95, not 3.48 + 3.48.
			const allowance = allowanceOf({
				birthday: "2008-06-01",
				employments: [stint("2020-01-01", "2026-02-28"), stint("2026-11-01")],
			});
			expect(allowance.reason.kind).toBe("prorated");
			expect(allowance.days).toBe(6.95);
		});

		it("gives a minor hired in mid-December 0 days, never -0", () => {
			const allowance = allowanceOf({
				birthday: "2010-06-01",
				employments: [stint("2026-12-15")],
			});
			expect(allowance.days).toBe(0);
			expect(Object.is(allowance.days, -0)).toBe(false);
		});

		it("still rounds a fraction of ½ day or more up to a whole day", () => {
			// 27 Werktage × 5/6 = 22.5 × 1/12 = 1.875 → 2 (BUrlG § 5 Abs. 2).
			const allowance = allowanceOf({
				birthday: "2009-06-01",
				employments: [stint("2026-12-01")],
			});
			expect(allowance.days).toBe(2);
		});

		it("keeps an exact two-decimal youth share: 25 × 3/12 = 6.25", () => {
			const allowance = allowanceOf({
				birthday: "2010-06-01",
				employments: [stint("2026-10-01")],
			});
			expect(allowance.days).toBe(6.25);
		});
	});

	describe("the effective statutory minimum", () => {
		const assessed = (birthday: string | null, rates: AllowanceRate[]) =>
			resolveVacationAllowance({
				policy: {
					defaultAnnualDays: "20",
					accrualType: "annual",
					prorateInStartAndExitYear: true,
					statutoryMinimumDays: "20",
					allowanceRates: rates,
					statutoryMinimumAssessed: true,
				},
				employments: [stint("2020-01-01")],
				birthday: birthday ? parsePlainDate(birthday) : null,
				year: 2026,
			});

		it("is reported for an adult, without a youth minimum", () => {
			expect(
				assessed("1990-01-01", [germanRate("2026-01-01", "2026-12-31")]).statutoryMinimum,
			).toEqual({ policyDays: 20, youth: null, days: 20 });
		});

		it("is reported for a minor under a policy without the German designation", () => {
			expect(
				assessed("2010-06-01", [
					germanRate("2026-01-01", "2026-12-31", 5, { germanStatutoryEntitlement: false }),
				]).statutoryMinimum,
			).toEqual({ policyDays: 20, youth: null, days: 20 });
		});
	});

	describe("the statutory share of the year's own leave", () => {
		const shareOf = (referenceAnnualDays: number, employments?: EmploymentStint[]) => {
			const allowance = allowanceOf({
				birthday: "2010-06-01",
				rates: [germanRate("2026-01-01", "2026-12-31", 5, { referenceAnnualDays })],
				employments,
			});
			return ownYearStatutoryDays({
				policy: {
					defaultAnnualDays: String(referenceAnnualDays),
					statutoryMinimumDays: "20",
				},
				allowance,
				earnedDays: allowance.days,
			});
		};

		it("counts the whole youth minimum as statutory on a 24-day policy", () => {
			expect(shareOf(24)).toBe(25);
		});

		it("counts the youth minimum, not the policy's 20 days, as statutory on a 30-day policy", () => {
			expect(shareOf(30)).toBe(25);
		});

		it("counts the full youth minimum as statutory once the waiting period is complete", () => {
			// Hired 1 March on a 30-day policy: 10/12 × 30 = 25 earned, all statutory.
			expect(shareOf(30, [stint("2026-03-01")])).toBe(25);
			// Hired 1 February: 11/12 × 30 = 27.5 → 28 earned, 25 statutory and 3 extra.
			expect(shareOf(30, [stint("2026-02-01")])).toBe(25);
		});

		const statutoryOf = (rates: AllowanceRate[], employments: EmploymentStint[]) => {
			const allowance = allowanceOf({ birthday: "2010-06-01", rates, employments });
			return {
				days: allowance.days,
				statutory: ownYearStatutoryDays({
					policy: { defaultAnnualDays: "30", statutoryMinimumDays: "20" },
					allowance,
					earnedDays: allowance.days,
				}),
			};
		};
		const weeks = (january: number, august: number) => [
			germanRate("2026-01-01", "2026-07-31", january, { referenceAnnualDays: 30 }),
			germanRate("2026-08-01", "2026-12-31", august, { referenceAnnualDays: 30 }),
		];

		it("never reclassifies an earlier floor, nor gives more than one statutory minimum (§ 6 BUrlG)", () => {
			// Jan–Jul on 5 days: floored at 25. December on 1 day: 6/12 = 0.5 → 1 day. The year's
			// statutory days stay one minimum: 25 statutory, 1 extra.
			expect(
				statutoryOf(weeks(5, 1), [stint("2020-01-01", "2026-07-31"), stint("2026-12-01")]),
			).toEqual({ days: 26, statutory: 25 });
		});

		it("caps a rehire's statutory days at the year's statutory minimum", () => {
			// Jan–Jul floored at 25, then Aug–Dec rehired: 13 days. The allowance caps at 30, and
			// only one minimum of 25 is statutory, so 5 are extra.
			expect(
				statutoryOf(weeks(5, 5), [stint("2020-01-01", "2026-07-31"), stint("2026-08-01")]),
			).toEqual({ days: 30, statutory: 25 });
		});

		it("keeps the year-weighted minimum when the floor-eligible stint's own minimum is lower", () => {
			// Jan–Jul on 3 days: floored at 30 × 3/6 = 15. Aug–Dec on 5 days: 12.5 → 13, of which
			// 25/30 is statutory. The year: 18 × 7/12 + 30 × 5/12 = 23 days; its minimum
			// 15 × 7/12 + 25 × 5/12 = 19.17 statutory, 3.83 extra.
			expect(
				statutoryOf(weeks(3, 5), [stint("2020-01-01", "2026-07-31"), stint("2026-08-01")]),
			).toEqual({ days: 23, statutory: 19.17 });
		});

		describe("a year whose allowance is all youth minimum", () => {
			const allStatutory = (birthday: string, employments: EmploymentStint[]) => {
				const allowance = allowanceOf({ birthday, employments });
				return {
					days: allowance.days,
					statutory: ownYearStatutoryDays({
						policy: { defaultAnnualDays: "20", statutoryMinimumDays: "20" },
						allowance,
						earnedDays: allowance.days,
					}),
				};
			};

			it("keeps a 17-year-old hired 1 November all statutory: 3.48", () => {
				expect(allStatutory("2008-06-01", [stint("2026-11-01")])).toEqual({
					days: 3.48,
					statutory: 3.48,
				});
			});

			it("keeps a 15-year-old hired 1 September all statutory: 8.34", () => {
				expect(allStatutory("2010-06-01", [stint("2026-09-01")])).toEqual({
					days: 8.34,
					statutory: 8.34,
				});
			});

			it("keeps a 17-year-old working Jan–Feb and Nov–Dec all statutory: 6.95", () => {
				expect(
					allStatutory("2008-06-01", [stint("2020-01-01", "2026-02-28"), stint("2026-11-01")]),
				).toEqual({ days: 6.95, statutory: 6.95 });
			});
		});

		it("counts a floor-eligible stint's whole prorated minimum as statutory", () => {
			// 1 Jan–30 Nov, German 20-day Jan–Jun (youth 20.83…), non-German 24.09-day Jul–Dec:
			// 11 months share (6 × 20.83 + 5 × 24.09) / 12 = 20.454…, shown as 20.46, which is the
			// floor roundUp((6 × 20.83 + 5 × 20) / 11) = 20.46, so the floor itself is not applied.
			const allowance = allowanceOf({
				birthday: "2008-06-01",
				rates: [
					germanRate("2026-01-01", "2026-06-30", 5, { referenceAnnualDays: 20 }),
					germanRate("2026-07-01", "2026-12-31", 5, {
						referenceAnnualDays: 24.09,
						germanStatutoryEntitlement: false,
					}),
				],
				employments: [stint("2020-01-01", "2026-11-30")],
			});
			expect(allowance.reason).toMatchObject({
				kind: "prorated",
				employments: [{ days: 20.46, floorEligible: true, floorApplied: false }],
			});
			expect(
				ownYearStatutoryDays({
					policy: { defaultAnnualDays: "20", statutoryMinimumDays: "20" },
					allowance,
					earnedDays: allowance.days,
				}),
			).toBe(20.46);
		});

		it("derives a youth-raised stint's statutory share from its unrounded days", () => {
			// A 17-year-old: Jan–Feb and Apr–May on 20 days earn 25 × 5/6 × 2/12 = 3.4722… each
			// (shown as 3.48); Sep–Oct on 30 days earns 5, of which 20.84/30 is statutory.
			const allowance = allowanceOf({
				birthday: "2008-06-01",
				rates: [
					germanRate("2026-01-01", "2026-08-31", 5, { referenceAnnualDays: 20 }),
					germanRate("2026-09-01", "2026-12-31", 5, { referenceAnnualDays: 30 }),
				],
				employments: [
					stint("2020-01-01", "2026-02-28"),
					stint("2026-04-01", "2026-05-31"),
					stint("2026-09-01", "2026-10-31"),
				],
			});
			expect(
				allowance.reason.kind === "prorated" &&
					allowance.reason.employments.map((employment) => employment.days),
			).toEqual([3.48, 3.48, 5]);
			expect(
				ownYearStatutoryDays({
					policy: { defaultAnnualDays: "20", statutoryMinimumDays: "20" },
					allowance,
					earnedDays: allowance.days,
				}),
			).toBe(10.42);
		});

		it("rounds the summed statutory share once", () => {
			// Jan–Apr and Sep–Dec, neither floor-eligible: 10 days each, 25/30 statutory. 8.333…
			// twice is 16.67, not 8.33 + 8.33.
			expect(
				statutoryOf(weeks(5, 5), [stint("2020-01-01", "2026-04-30"), stint("2026-09-01")]),
			).toEqual({ days: 20, statutory: 16.67 });
		});

		it("counts months/12 of the statutory minimum itself as statutory (§ 5 BUrlG Teilurlaub), not the policy's ratio", () => {
			// A hire still in the waiting period at year-end: the statutory part of the leave is
			// months/12 of the minimum, never 25/30 of the policy's prorated days (#2137). Hired
			// 1 August: 13 earned, 25 × 5/12 = 10.42 statutory (not 13 × 25/30 = 10.83).
			expect(shareOf(30, [stint("2026-08-01")])).toBe(10.42);
			// Hired 1 September: 10 earned, 25 × 4/12 = 8.33… → 8.34 statutory, rounded up once (not
			// 10 × 25/30 = 8.33).
			expect(shareOf(30, [stint("2026-09-01")])).toBe(8.34);
		});

		it("keeps an adult's statutory share at the policy's ratio", () => {
			const allowance = resolveVacationAllowance({
				policy: {
					defaultAnnualDays: "30",
					accrualType: "annual",
					prorateInStartAndExitYear: true,
					statutoryMinimumDays: "20",
				},
				// Hired 1 August: 5/12 × 30 = 12.5 → 13 days, 20/30 of them statutory.
				employments: [stint("2026-08-01")],
				year: 2026,
			});
			expect(allowance.days).toBe(13);
			expect(
				ownYearStatutoryDays({
					policy: { defaultAnnualDays: "30", statutoryMinimumDays: "20" },
					allowance,
					earnedDays: allowance.days,
				}),
			).toBeCloseTo(8.67, 2);
		});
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

		it("dates the German-designated share when it does not cover the whole year", () => {
			expect(
				explain(
					allowanceOf({
						birthday: "2010-06-01",
						rates: [
							germanRate("2026-01-01", "2026-06-30"),
							germanRate("2026-07-01", "2026-12-31", 5, { germanStatutoryEntitlement: false }),
						],
					}),
				),
			).toBe(
				"22.5 days: youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week from 1 Jan 2026 to 30 Jun 2026 = 12.5 days",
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

	it("floors a custom allowance at the youth minimum and reports the effective minimum (#2137)", () => {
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
		expect(allowance.days).toBe(25);
		expect(allowance.customAllowanceDays).toBe(18);
		expect(allowance.statutoryMinimum?.days).toBe(25);
	});
});
