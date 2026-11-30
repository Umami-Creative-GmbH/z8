import { beforeAll, describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { createTestTolgee } from "@/test/render-with-translations";
import { explainVacationAllowance } from "./prorated-allowance-explanation";
import {
	type AllowanceRate,
	type EmploymentStint,
	resolveVacationAllowance,
} from "./prorated-allowance";
import {
	calculateVacationBalance,
	ownYearStatutoryDays,
	startingAllowanceDays,
} from "./vacation-calculator";

/** A German-designated rate (#2057) over 2026 on a five-day week. */
function germanYear(referenceAnnualDays = 20): AllowanceRate {
	return {
		startDate: "2026-01-01",
		endDate: "2026-12-31",
		referenceAnnualDays,
		referenceStatutoryMinimumDays: 20,
		workingDaysPerWeek: 5,
		germanStatutoryEntitlement: true,
	};
}

function stint(startDate: string, lastWorkingDay: string | null = null): EmploymentStint {
	return {
		startDate: parsePlainDate(startDate),
		lastWorkingDay: lastWorkingDay ? parsePlainDate(lastWorkingDay) : null,
	};
}

const policy = (annualDays = 20) => ({
	defaultAnnualDays: String(annualDays),
	accrualType: "monthly" as const,
	prorateInStartAndExitYear: true,
	statutoryMinimumDays: "20",
	allowanceRates: [germanYear(annualDays)],
	statutoryMinimumAssessed: true,
});

/** A minor's accrual-policy allowance; 15 on 1 January 2026 (30 Werktage → 25 days) by default. */
function accrualAllowance(input: {
	employments: EmploymentStint[];
	birthday?: string | null;
	annualDays?: number;
	workingDaysPerWeek?: number;
	/** The date the floor is read on; the year's end by default. */
	asOf?: string;
	year?: number;
}) {
	const year = input.year ?? 2026;
	return resolveVacationAllowance({
		policy: {
			...policy(input.annualDays),
			allowanceRates: [
				{
					...germanYear(input.annualDays),
					startDate: `${year}-01-01`,
					endDate: `${year}-12-31`,
					workingDaysPerWeek: input.workingDaysPerWeek ?? 5,
				},
			],
		},
		employments: input.employments,
		birthday: input.birthday === null ? null : parsePlainDate(input.birthday ?? "2010-06-01"),
		year,
		...(input.asOf ? { asOf: parsePlainDate(input.asOf) } : {}),
	});
}

/** The balance with `accrualDays` of posted monthly shares and `manualDays` of manual adjustments. */
function balanceOf(
	allowance: ReturnType<typeof accrualAllowance>,
	accrualDays: number,
	options: { manualDays?: number; annualDays?: number } = {},
) {
	const manualDays = options.manualDays ?? 0;
	return calculateVacationBalance({
		organizationAllowance: {
			defaultAnnualDays: String(options.annualDays ?? 20),
			accrualType: "monthly",
			allowCarryover: false,
			maxCarryoverDays: null,
			carryoverExpiryMonths: null,
		},
		allowance,
		absences: [],
		currentDate: new Date("2026-08-15T00:00:00.000Z"),
		year: 2026,
		adjustmentTotal: accrualDays + manualDays,
		accrualDays,
	});
}

describe("youth minimum floor on accrual policies (#2136)", () => {
	it("gives a minor leaving in July after the waiting period the full youth minimum, not seven monthly shares", () => {
		const allowance = accrualAllowance({ employments: [stint("2020-01-01", "2026-07-31")] });
		// 7 × 20/12 posted.
		const balance = balanceOf(allowance, 11.67);
		expect(balance.totalDays).toBe(25);
		expect(balance.remainingDays).toBe(25);
	});

	it("adds nothing once the posted monthly shares reach the floor", () => {
		const allowance = accrualAllowance({ employments: [stint("2020-01-01")], annualDays: 30 });
		// 11 × 30/12 posted, above the 25-day floor.
		expect(balanceOf(allowance, 27.5, { annualDays: 30 }).totalDays).toBe(27.5);
		// Exactly the floor.
		expect(balanceOf(allowance, 25, { annualDays: 30 }).totalDays).toBe(25);
	});

	it("floors a stint that is not floor-eligible at its share of the youth minimum", () => {
		// Leaves 31 May: 5/12 × 25 = 10.4167, below ½ day, rounded up → 10.42 (5 × 20/12 posted).
		const leaver = accrualAllowance({ employments: [stint("2020-01-01", "2026-05-31")] });
		expect(leaver.accrualFloorDays).toBe(10.42);
		expect(balanceOf(leaver, 8.33).totalDays).toBe(10.42);
		// Hired 1 September, waiting period open at year-end: 4/12 × 25 = 8.3333 → 8.34.
		const hire = accrualAllowance({ employments: [stint("2026-09-01")] });
		expect(hire.accrualFloorDays).toBe(8.34);
		// 16 on 1 January (27 Werktage → 22.5 days), leaves 15 March after two full months:
		// 2/12 × 22.5 = 3.75, ½ day or more → 4 (§ 19 Abs. 4 JArbSchG with § 5 Abs. 2 BUrlG).
		expect(
			accrualAllowance({
				employments: [stint("2020-01-01", "2026-03-15")],
				birthday: "2009-06-01",
			}).accrualFloorDays,
		).toBe(4);
	});

	it("gives one statutory minimum for a year of two floor-eligible employments", () => {
		// Two stints that each complete the waiting period and leave after 30 June would each owe the
		// minimum; the year owes it once (§ 6 Abs. 1 BUrlG).
		const allowance = accrualAllowance({
			employments: [stint("2018-01-01", "2026-07-15"), stint("2026-08-01")],
		});
		expect(allowance.accrualFloorDays).toBe(25);
	});

	it("floors an adult's or an unassessed minor's accrual at the policy's statutory minimum", () => {
		const adult = accrualAllowance({
			employments: [stint("2020-01-01", "2026-07-31")],
			birthday: "1990-01-01",
		});
		const noBirthday = accrualAllowance({
			employments: [stint("2020-01-01", "2026-07-31")],
			birthday: null,
		});
		for (const allowance of [adult, noBirthday]) {
			expect(allowance.accrualFloorDays).toBe(20);
			expect(balanceOf(allowance, 11.67).totalDays).toBe(20);
		}
		// On a four-day week: 20 × 4/5 = 16.
		expect(
			accrualAllowance({
				employments: [stint("2020-01-01", "2026-07-31")],
				birthday: "1990-01-01",
				workingDaysPerWeek: 4,
			}).accrualFloorDays,
		).toBe(16);
	});

	it("does not floor a minor's or an adult's accrual outside a German-designated period", () => {
		for (const birthday of ["2010-06-01", "1990-01-01"]) {
			const allowance = resolveVacationAllowance({
				policy: {
					...policy(),
					allowanceRates: [{ ...germanYear(), germanStatutoryEntitlement: false }],
				},
				employments: [stint("2020-01-01", "2026-07-31")],
				birthday: parsePlainDate(birthday),
				year: 2026,
			});
			expect(allowance.accrualFloorDays).toBeUndefined();
		}
	});

	describe("a German designation that starts later in the year", () => {
		/** Not German-designated until 30 June, then German-designated. */
		const fromJuly = (input: {
			birthday: string;
			employments: EmploymentStint[];
			asOf: string;
			germanFrom?: string;
		}) => {
			const germanFrom = parsePlainDate(input.germanFrom ?? "2026-07-01");
			return resolveVacationAllowance({
				policy: {
					...policy(),
					allowanceRates: [
						{
							...germanYear(),
							endDate: germanFrom.subtract({ days: 1 }).toString(),
							germanStatutoryEntitlement: false,
						},
						{ ...germanYear(), startDate: germanFrom.toString() },
					],
				},
				employments: input.employments,
				birthday: parsePlainDate(input.birthday),
				year: 2026,
				asOf: parsePlainDate(input.asOf),
			}).accrualFloorDays;
		};

		it("credits nothing before the designation starts", () => {
			for (const birthday of ["1990-01-01", "2010-06-01"]) {
				// Hired 1 January: one full month by 31 January, but none of it German-designated.
				expect(fromJuly({ birthday, employments: [stint("2026-01-01")], asOf: "2026-01-31" })).toBe(
					0,
				);
				// Continuing past the waiting period: the German half has not started either.
				expect(fromJuly({ birthday, employments: [stint("2020-01-01")], asOf: "2026-06-30" })).toBe(
					0,
				);
			}
		});

		it("credits the German-designated share once it has started", () => {
			// Hired 1 January, waiting period complete 30 June: the German half of the minimum.
			expect(
				fromJuly({
					birthday: "1990-01-01",
					employments: [stint("2026-01-01")],
					asOf: "2026-07-15",
				}),
			).toBe(10);
			expect(
				fromJuly({
					birthday: "2010-06-01",
					employments: [stint("2026-01-01")],
					asOf: "2026-07-15",
				}),
			).toBe(12.5);
		});

		it("counts only the German-designated months completed by the read date", () => {
			// Leaves 31 May (not floor-eligible), German-designated from 1 March. By 15 April three
			// full months, of which March is German-designated: 20/12 = 1.67, ½ day or more → 2.
			const leaver = (asOf: string) =>
				fromJuly({
					birthday: "1990-01-01",
					employments: [stint("2020-01-01", "2026-05-31")],
					asOf,
					germanFrom: "2026-03-01",
				});
			expect(leaver("2026-02-27")).toBe(0);
			expect(leaver("2026-04-15")).toBe(2);
			// At the end: March to May, 3 × 20/12 = 5.
			expect(leaver("2026-06-01")).toBe(5);
		});
	});

	it("floors only the German-designated share of a year", () => {
		// German from 1 July: half the adult's 20-day minimum; half the 15-year-old's 25 days.
		const halves = (birthday: string) =>
			resolveVacationAllowance({
				policy: {
					...policy(),
					allowanceRates: [
						{ ...germanYear(), endDate: "2026-06-30", germanStatutoryEntitlement: false },
						{ ...germanYear(), startDate: "2026-07-01" },
					],
				},
				employments: [stint("2020-01-01")],
				birthday: parsePlainDate(birthday),
				year: 2026,
			}).accrualFloorDays;
		expect(halves("1990-01-01")).toBe(10);
		expect(halves("2010-06-01")).toBe(12.5);
	});

	describe("as of the entitlement date", () => {
		it("gives a September hire nothing before their first full month, then 1/12 per month", () => {
			const hire = (asOf: string) =>
				accrualAllowance({ employments: [stint("2026-09-01")], asOf }).accrualFloorDays;
			expect(hire("2026-09-15")).toBe(0);
			// 1 September to 30 September is the first full month: 25/12 = 2.0833 → 2.09.
			expect(hire("2026-09-30")).toBe(2.09);
			expect(hire("2026-11-15")).toBe(4.17);
			// At the year's end: 4/12 × 25 = 8.3333 → 8.34.
			expect(hire("2026-12-31")).toBe(8.34);
			// Before the hire, and before the year.
			expect(hire("2026-03-01")).toBe(0);
		});

		it("gives a continuing minor past the waiting period the whole floor from 1 January", () => {
			expect(
				accrualAllowance({ employments: [stint("2020-01-01")], asOf: "2026-01-02" })
					.accrualFloorDays,
			).toBe(25);
			// Reading next year's balance in December: neither the year's entitlement nor its German
			// designation has started.
			expect(
				accrualAllowance({ employments: [stint("2020-01-01")], asOf: "2025-12-15", year: 2026 })
					.accrualFloorDays,
			).toBe(0);
		});

		it("gives the whole floor only once the waiting period is complete", () => {
			// Hired 1 February: the waiting period ends 31 July; until then 1/12 per full month.
			const hire = (asOf: string) =>
				accrualAllowance({ employments: [stint("2026-02-01")], asOf }).accrualFloorDays;
			expect(hire("2026-05-15")).toBe(6.25);
			expect(hire("2026-07-31")).toBe(25);
			// Hired 1 October 2025: the waiting period runs into the year and ends 31 March 2026.
			const lastYearsHire = (asOf: string) =>
				accrualAllowance({ employments: [stint("2025-10-01")], asOf }).accrualFloorDays;
			expect(lastYearsHire("2026-02-10")).toBe(2.09);
			expect(lastYearsHire("2026-03-31")).toBe(25);
		});

		it("keeps a leaver's floor once their employment has ended", () => {
			expect(
				accrualAllowance({
					employments: [stint("2020-01-01", "2026-07-31")],
					asOf: "2026-09-01",
				}).accrualFloorDays,
			).toBe(25);
			// Leaving 31 May is not floor-eligible: by 15 March, two full months of the year.
			expect(
				accrualAllowance({
					employments: [stint("2020-01-01", "2026-05-31")],
					asOf: "2026-03-15",
				}).accrualFloorDays,
			).toBe(4.17);
		});
	});

	describe("the statutory share of the year's own leave", () => {
		const statutoryOf = (employments: EmploymentStint[], accrualDays: number, annualDays = 30) => {
			const allowance = accrualAllowance({ employments, annualDays });
			const earnedDays =
				accrualDays +
				startingAllowanceDays({
					policy: { defaultAnnualDays: String(annualDays), accrualType: "monthly" },
					allowance,
					accrualDays,
				});
			return ownYearStatutoryDays({
				policy: { defaultAnnualDays: String(annualDays), statutoryMinimumDays: "20" },
				allowance,
				earnedDays,
			});
		};

		it("counts the floored days as statutory, never as extra leave", () => {
			// Leaves in July: 7 × 2.5 posted, floored at 25, all of them statutory.
			expect(statutoryOf([stint("2020-01-01", "2026-07-31")], 17.5)).toBe(25);
			// A full year: 30 posted, 25 of them statutory.
			expect(statutoryOf([stint("2020-01-01")], 30)).toBe(25);
		});

		it("never makes the monthly shares' rounding statutory", () => {
			// Twelve postings of 26/12 at 2.17 = 26.04: 25 statutory and 1.04 extra.
			expect(statutoryOf([stint("2020-01-01")], 26.04, 26)).toBe(25);
		});
	});

	it("does not apply to leave years before 2026", () => {
		expect(
			accrualAllowance({ employments: [stint("2020-01-01", "2025-07-31")], year: 2025 })
				.accrualFloorDays,
		).toBeUndefined();
	});

	describe("explanation", () => {
		let t: Parameters<typeof explainVacationAllowance>[0]["t"];
		beforeAll(async () => {
			const tolgee = createTestTolgee("en");
			await tolgee.run();
			t = (key, fallback, params) => tolgee.t(key, fallback, params);
		});
		const explain = (balance: ReturnType<typeof balanceOf>) =>
			balance.allowance
				? explainVacationAllowance({ allowance: balance.allowance, year: 2026, locale: "en-GB", t })
				: null;

		it("explains the youth minimum raising a July leaver's monthly accrual", () => {
			const allowance = accrualAllowance({ employments: [stint("2020-01-01", "2026-07-31")] });
			const text = explain(balanceOf(allowance, 11.67));
			expect(text).toBe(
				"25 days instead of the 11.67 days accrued: youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week = 25 days",
			);
			expect(text).not.toMatch(/2010/);
		});

		it("explains the converted youth minimum on a four-day week", () => {
			// 30 Werktage × 4/6 = 20 days; the policy's 20 reference days convert to 16, 7/12 posted.
			const allowance = accrualAllowance({
				employments: [stint("2020-01-01", "2026-07-31")],
				workingDaysPerWeek: 4,
			});
			expect(explain(balanceOf(allowance, 9.33))).toBe(
				"20 days instead of the 9.33 days accrued: youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 4 working days per week = 20 days",
			);
		});

		it("explains a share of the youth minimum for the full employment months", () => {
			const allowance = accrualAllowance({ employments: [stint("2026-09-01")] });
			expect(explain(balanceOf(allowance, 6.67))).toBe(
				"8.34 days instead of the 6.67 days accrued: the share for the full employment months of youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week = 25 days",
			);
		});

		describe("a year only partly German-designated", () => {
			const partlyGerman = (birthday: string, employments: EmploymentStint[], germanFrom: string) =>
				resolveVacationAllowance({
					policy: {
						...policy(),
						allowanceRates: [
							{
								...germanYear(),
								endDate: parsePlainDate(germanFrom).subtract({ days: 1 }).toString(),
								germanStatutoryEntitlement: false,
							},
							{ ...germanYear(), startDate: germanFrom },
						],
					},
					employments,
					birthday: parsePlainDate(birthday),
					year: 2026,
				});

			it("names the German-designated dates, not employment months, for a year-round minor", () => {
				const allowance = partlyGerman("2010-06-01", [stint("2020-01-01")], "2026-07-01");
				expect(explain(balanceOf(allowance, 6))).toBe(
					"12.5 days instead of the 6 days accrued: youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week from 1 Jul 2026 to 31 Dec 2026 = 12.5 days",
				);
			});

			it("names the German-designated dates for a year-round adult", () => {
				const allowance = partlyGerman("1990-01-01", [stint("2020-01-01")], "2026-07-01");
				expect(explain(balanceOf(allowance, 6))).toBe(
					"10 days instead of the 6 days accrued: the policy's statutory minimum (§ 3 BUrlG) on the German-designated dates 1 Jul 2026 to 31 Dec 2026: 10 days",
				);
			});

			it("names both the employment months and the German-designated dates", () => {
				// Hired 1 September, German-designated from 1 November: 2 × 25/12 = 4.17.
				const allowance = partlyGerman("2010-06-01", [stint("2026-09-01")], "2026-11-01");
				expect(allowance.accrualFloorDays).toBe(4.17);
				expect(explain(balanceOf(allowance, 2))).toBe(
					"4.17 days instead of the 2 days accrued: the share for the full employment months of youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week from 1 Nov 2026 to 31 Dec 2026 = 12.5 days",
				);
			});
		});

		it("cites the policy's statutory minimum when it is the binding floor", () => {
			const adult = accrualAllowance({
				employments: [stint("2020-01-01", "2026-07-31")],
				birthday: "1990-01-01",
			});
			expect(explain(balanceOf(adult, 11.67))).toBe(
				"20 days instead of the 11.67 days accrued: the policy's statutory minimum (§ 3 BUrlG): 20 days",
			);
			// A 17-year-old's youth minimum (20.84 days) is below a 24-day policy minimum, which binds.
			const minor = resolveVacationAllowance({
				policy: {
					...policy(30),
					statutoryMinimumDays: "24",
					allowanceRates: [{ ...germanYear(30), referenceStatutoryMinimumDays: 24 }],
				},
				employments: [stint("2020-01-01", "2026-07-31")],
				birthday: parsePlainDate("2008-06-01"),
				year: 2026,
			});
			expect(minor.accrualFloorDays).toBe(24);
			expect(explain(balanceOf(minor, 17.5, { annualDays: 30 }))).toBe(
				"24 days instead of the 17.5 days accrued: the policy's statutory minimum (§ 3 BUrlG): 24 days",
			);
		});

		it("says nothing about the floor once the monthly shares reach it", () => {
			const allowance = accrualAllowance({ employments: [stint("2020-01-01")], annualDays: 30 });
			expect(explain(balanceOf(allowance, 27.5, { annualDays: 30 }))).toBeNull();
		});
	});

	it("floors a custom allowance's accrual too, keeping #2137's statutory floor for its warning", () => {
		// An adult with a custom 10 days a year on a monthly policy leaves in July: 7 × 10/12 posted.
		const allowance = resolveVacationAllowance({
			policy: policy(),
			customAnnualDays: "10",
			employments: [stint("2020-01-01", "2026-07-31")],
			birthday: parsePlainDate("1990-01-01"),
			year: 2026,
		});
		expect(allowance.reason).toEqual({ kind: "none", cause: "custom_allowance" });
		// The custom allowance itself is not raised on an accrual policy (#2137 warns instead).
		expect(allowance.days).toBe(10);
		expect(allowance.statutoryFloor?.days).toBe(20);
		expect(allowance.accrualFloorDays).toBe(20);
		expect(balanceOf(allowance, 5.83).totalDays).toBe(20);
	});

	it("tops up only the accrual: manual adjustments come on top of the floor", () => {
		const allowance = accrualAllowance({ employments: [stint("2020-01-01", "2026-07-31")] });
		// Underground mining's 2.5 days are a manual adjustment.
		expect(balanceOf(allowance, 11.67, { manualDays: 2.5 }).totalDays).toBe(27.5);
	});

	describe("rate slices of the year", () => {
		/** A 2026 rate slice on a 20-day policy; German-designated unless `german` is false. */
		const slice = (
			startDate: string,
			endDate: string,
			options: { workingDaysPerWeek?: number; german?: boolean } = {},
		): AllowanceRate => ({
			...germanYear(),
			startDate,
			endDate,
			workingDaysPerWeek: options.workingDaysPerWeek ?? 5,
			germanStatutoryEntitlement: options.german ?? true,
		});
		const allowanceWith = (input: {
			birthday: string;
			employments: EmploymentStint[];
			rates: AllowanceRate[];
			asOf?: string;
		}) =>
			resolveVacationAllowance({
				policy: { ...policy(), allowanceRates: input.rates },
				employments: input.employments,
				birthday: parsePlainDate(input.birthday),
				year: 2026,
				...(input.asOf ? { asOf: parsePlainDate(input.asOf) } : {}),
			});
		let t: Parameters<typeof explainVacationAllowance>[0]["t"];
		beforeAll(async () => {
			const tolgee = createTestTolgee("en");
			await tolgee.run();
			t = (key, fallback, params) => tolgee.t(key, fallback, params);
		});
		const explain = (balance: ReturnType<typeof balanceOf>) =>
			balance.allowance
				? explainVacationAllowance({ allowance: balance.allowance, year: 2026, locale: "en-GB", t })
				: null;

		it("keeps a continuous designation whole across a working-week change", () => {
			// 5 days a week to June, 4 from July: 20 × ½ + 16 × ½ = 18, all of it from 1 January.
			const allowance = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2020-01-01")],
				rates: [
					slice("2026-01-01", "2026-06-30"),
					slice("2026-07-01", "2026-12-31", { workingDaysPerWeek: 4 }),
				],
				asOf: "2026-01-15",
			});
			expect(allowance.accrualFloorDays).toBe(18);
		});

		it("keeps a continuous designation whole across a switch between German policies", () => {
			const allowance = allowanceWith({
				birthday: "2010-06-01",
				employments: [stint("2020-01-01")],
				rates: [slice("2026-01-01", "2026-06-30"), slice("2026-07-01", "2026-12-31")],
				asOf: "2026-01-15",
			});
			expect(allowance.accrualFloorDays).toBe(25);
		});

		it("credits each employment month from its own dates", () => {
			// Hired 15 January on a 3-day week, German-designated through 14 February only: the
			// first month earns 12/12 = 1, the second nothing.
			const allowance = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2026-01-15")],
				rates: [
					slice("2026-01-01", "2026-02-14", { workingDaysPerWeek: 3 }),
					slice("2026-02-15", "2026-12-31", { workingDaysPerWeek: 3, german: false }),
				],
				asOf: "2026-03-14",
			});
			expect(allowance.accrualFloorDays).toBe(1);
		});

		it("explains only the German-designated dates that have begun", () => {
			// German-designated January to March and October to December, read in April: 20 × 3/12.
			const adult = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2020-01-01")],
				rates: [
					slice("2026-01-01", "2026-03-31"),
					slice("2026-04-01", "2026-09-30", { german: false }),
					slice("2026-10-01", "2026-12-31"),
				],
				asOf: "2026-04-15",
			});
			expect(adult.accrualFloorDays).toBe(5);
			expect(explain(balanceOf(adult, 2))).toBe(
				"5 days instead of the 2 days accrued: the policy's statutory minimum (§ 3 BUrlG) on the German-designated dates 1 Jan 2026 to 31 Mar 2026: 5 days",
			);
			// January to March and July to December, read on 1 February: 25 × 3/12 = 6.25.
			const minor = allowanceWith({
				birthday: "2010-06-01",
				employments: [stint("2020-01-01")],
				rates: [
					slice("2026-01-01", "2026-03-31"),
					slice("2026-04-01", "2026-06-30", { german: false }),
					slice("2026-07-01", "2026-12-31"),
				],
				asOf: "2026-02-01",
			});
			expect(minor.accrualFloorDays).toBe(6.25);
			expect(explain(balanceOf(minor, 1.67))).toBe(
				"6.25 days instead of the 1.67 days accrued: youth minimum (§ 19 Abs. 2 JArbSchG): 30 Werktage on 5 working days per week from 1 Jan 2026 to 31 Mar 2026 = 6.25 days",
			);
		});

		it("rounds the year's sum once, not each employment's share", () => {
			// Three two-month employments: 2 × 20/12 = 3.3333 each, 10 for the year, not 3 × 3.33.
			const allowance = allowanceWith({
				birthday: "1990-01-01",
				employments: [
					stint("2026-01-01", "2026-02-28"),
					stint("2026-04-01", "2026-05-31"),
					stint("2026-08-01", "2026-09-30"),
				],
				rates: [slice("2026-01-01", "2026-12-31")],
			});
			expect(allowance.accrualFloorDays).toBe(10);
		});

		it("rounds the year's sum once, upwards, when only the policy's minimum binds", () => {
			// One two-month employment: 2 × 20/12 = 3.3333 → 3.34.
			expect(
				allowanceWith({
					birthday: "1990-01-01",
					employments: [stint("2026-01-01", "2026-02-28")],
					rates: [slice("2026-01-01", "2026-12-31")],
				}).accrualFloorDays,
			).toBe(3.34);
			// A continuing adult German-designated from 1 August: 20 × 5/12 = 8.3333 → 8.34.
			const fromAugust = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2020-01-01")],
				rates: [
					slice("2026-01-01", "2026-07-31", { german: false }),
					slice("2026-08-01", "2026-12-31"),
				],
			});
			expect(fromAugust.accrualFloorDays).toBe(8.34);
			expect(explain(balanceOf(fromAugust, 4))).toBe(
				"8.34 days instead of the 4 days accrued: the policy's statutory minimum (§ 3 BUrlG) on the German-designated dates 1 Aug 2026 to 31 Dec 2026: 8.34 days",
			);
		});

		it("adds a full-minimum employment to the year's sum unrounded", () => {
			// Employed to 31 July: a 10-day minimum to June, 11 in July, floor-eligible, 71/7 =
			// 10.142857. Rehired 1 December at a 40-day minimum: one month, 40/12. Exactly 13.4762,
			// rounded once to 13.48, not 10.15 + 3.3333 = 13.49.
			const allowance = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2020-01-01", "2026-07-31"), stint("2026-12-01")],
				rates: [
					{ ...slice("2026-01-01", "2026-06-30"), referenceStatutoryMinimumDays: 10 },
					{ ...slice("2026-07-01", "2026-11-30"), referenceStatutoryMinimumDays: 11 },
					{ ...slice("2026-12-01", "2026-12-31"), referenceStatutoryMinimumDays: 40 },
				],
			});
			expect(allowance.accrualFloorDays).toBe(13.48);
		});

		it("names the employment whose full minimum sets the floor", () => {
			// January–February at a 20-day minimum (2 months, 3.33), then 1 May onwards at 30 and
			// floor-eligible: the year keeps that employment's 30, above the weighted 28.
			const allowance = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2020-01-01", "2026-02-28"), stint("2026-05-01")],
				rates: [
					slice("2026-01-01", "2026-04-30"),
					{ ...slice("2026-05-01", "2026-12-31"), referenceStatutoryMinimumDays: 30 },
				],
			});
			expect(allowance.accrualFloorDays).toBe(30);
			expect(explain(balanceOf(allowance, 20))).toBe(
				"30 days instead of the 20 days accrued: the policy's statutory minimum (§ 3 BUrlG) for the employment from 1 May 2026 to 31 Dec 2026: 30 days",
			);
		});

		it("explains a retained employment's periods when its binding minimum changes", () => {
			// A 15-year-old works January–February and is rehired 1 May. The youth minimum (25)
			// binds to August, a 30-day policy minimum from September: the employment keeps
			// 25 × 4/8 + 30 × 4/8 = 27.5, above the year's weighted 27.
			const allowance = allowanceWith({
				birthday: "2010-06-01",
				employments: [stint("2020-01-01", "2026-02-28"), stint("2026-05-01")],
				rates: [
					slice("2026-01-01", "2026-08-31"),
					{ ...slice("2026-09-01", "2026-12-31"), referenceStatutoryMinimumDays: 30 },
				],
			});
			expect(allowance.accrualFloorDays).toBe(27.5);
			expect(explain(balanceOf(allowance, 20))).toBe(
				"27.5 days instead of the 20 days accrued: the minimum of the employment from 1 May 2026 to 31 Dec 2026: youth minimum (§ 19 Abs. 2 JArbSchG) from 1 May 2026 to 31 Aug 2026: 30 Werktage on 5 working days per week = 25 days a year; the policy's statutory minimum (§ 3 BUrlG) from 1 Sept 2026 to 31 Dec 2026: 30 days a year; weighted over the employment = 27.5 days",
			);
		});

		describe("a retained employment only partly German-designated", () => {
			/** January–February, then rehired 1 May; German-designated over `german` only. */
			const partly = (birthday: string, german: [string, string]) => {
				const rates: AllowanceRate[] = [];
				const [from, through] = german;
				if (from > "2026-01-01")
					rates.push(
						slice("2026-01-01", parsePlainDate(from).subtract({ days: 1 }).toString(), {
							german: false,
						}),
					);
				rates.push(slice(from, through));
				if (through < "2026-12-31")
					rates.push(
						slice(parsePlainDate(through).add({ days: 1 }).toString(), "2026-12-31", {
							german: false,
						}),
					);
				return allowanceWith({
					birthday,
					employments: [stint("2020-01-01", "2026-02-28"), stint("2026-05-01")],
					rates,
				});
			};

			it("dates a youth minimum designated May to August only", () => {
				// 25 × 4/8 = 12.5 over the employment, above the year's weighted 10.
				const allowance = partly("2010-06-01", ["2026-05-01", "2026-08-31"]);
				expect(allowance.accrualFloorDays).toBe(12.5);
				expect(explain(balanceOf(allowance, 5))).toBe(
					"12.5 days instead of the 5 days accrued: the minimum of the employment from 1 May 2026 to 31 Dec 2026: youth minimum (§ 19 Abs. 2 JArbSchG) from 1 May 2026 to 31 Aug 2026: 30 Werktage on 5 working days per week = 25 days a year; weighted over the employment = 12.5 days",
				);
			});

			it("dates a youth minimum designated from 1 July", () => {
				// 25 × 6/8 = 18.75 over the employment, above the year's weighted 15.
				const allowance = partly("2010-06-01", ["2026-07-01", "2026-12-31"]);
				expect(allowance.accrualFloorDays).toBe(18.75);
				expect(explain(balanceOf(allowance, 5))).toBe(
					"18.75 days instead of the 5 days accrued: the minimum of the employment from 1 May 2026 to 31 Dec 2026: youth minimum (§ 19 Abs. 2 JArbSchG) from 1 Jul 2026 to 31 Dec 2026: 30 Werktage on 5 working days per week = 25 days a year; weighted over the employment = 18.75 days",
				);
			});

			it("dates the policy's minimum designated from 1 July", () => {
				// 20 × 6/8 = 15 over the employment, above the year's weighted 12.
				const allowance = partly("1990-01-01", ["2026-07-01", "2026-12-31"]);
				expect(allowance.accrualFloorDays).toBe(15);
				expect(explain(balanceOf(allowance, 5))).toBe(
					"15 days instead of the 5 days accrued: the minimum of the employment from 1 May 2026 to 31 Dec 2026: the policy's statutory minimum (§ 3 BUrlG) from 1 Jul 2026 to 31 Dec 2026: 20 days a year; weighted over the employment = 15 days",
				);
			});
		});

		it("shows the Werktage conversion of a retained employment's youth minimum", () => {
			// A 15-year-old on a 4-day week to April (30 × 4/6 = 20), 5 days from May (25): rehired
			// 1 May, the employment keeps 25, above the year's weighted 24.
			const allowance = allowanceWith({
				birthday: "2010-06-01",
				employments: [stint("2020-01-01", "2026-02-28"), stint("2026-05-01")],
				rates: [
					slice("2026-01-01", "2026-04-30", { workingDaysPerWeek: 4 }),
					slice("2026-05-01", "2026-12-31"),
				],
			});
			expect(allowance.accrualFloorDays).toBe(25);
			expect(explain(balanceOf(allowance, 20))).toBe(
				"25 days instead of the 20 days accrued: the youth minimum (§ 19 Abs. 2 JArbSchG) for the employment from 1 May 2026 to 31 Dec 2026: 30 Werktage on 5 working days per week = 25 days",
			);
		});

		it("explains each period's binding minimum when it changes during the year", () => {
			// A 15-year-old (25 days) under a policy minimum of 20 to June and 30 from July: the youth
			// minimum binds to June, the policy's from July, 25 × ½ + 30 × ½ = 27.5.
			const allowance = allowanceWith({
				birthday: "2010-06-01",
				employments: [stint("2020-01-01")],
				rates: [
					slice("2026-01-01", "2026-06-30"),
					{ ...slice("2026-07-01", "2026-12-31"), referenceStatutoryMinimumDays: 30 },
				],
			});
			expect(allowance.accrualFloorDays).toBe(27.5);
			expect(explain(balanceOf(allowance, 15))).toBe(
				"27.5 days instead of the 15 days accrued: youth minimum (§ 19 Abs. 2 JArbSchG) from 1 Jan 2026 to 30 Jun 2026: 30 Werktage on 5 working days per week = 25 days a year; the policy's statutory minimum (§ 3 BUrlG) from 1 Jul 2026 to 31 Dec 2026: 30 days a year; weighted over the year = 27.5 days",
			);
		});

		it("does not call a floor that reaches the full minimum a share of the months", () => {
			// Leaves 31 March (3 months, 5 days), rehired 1 June and floor-eligible (20): capped at 20.
			const allowance = allowanceWith({
				birthday: "1990-01-01",
				employments: [stint("2020-01-01", "2026-03-31"), stint("2026-06-01")],
				rates: [slice("2026-01-01", "2026-12-31")],
			});
			expect(allowance.accrualFloorDays).toBe(20);
			expect(explain(balanceOf(allowance, 15))).toBe(
				"20 days instead of the 15 days accrued: the policy's statutory minimum (§ 3 BUrlG): 20 days",
			);
		});
	});
});
