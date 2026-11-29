import { describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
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
}) {
	return resolveVacationAllowance({
		policy: policy(input.annualDays),
		employments: input.employments,
		birthday: input.birthday === null ? null : parsePlainDate(input.birthday ?? "2010-06-01"),
		year: 2026,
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

	it("does not floor an adult's or an unassessed minor's accrual", () => {
		const adult = accrualAllowance({
			employments: [stint("2020-01-01", "2026-07-31")],
			birthday: "1990-01-01",
		});
		const noBirthday = accrualAllowance({
			employments: [stint("2020-01-01", "2026-07-31")],
			birthday: null,
		});
		for (const allowance of [adult, noBirthday]) {
			expect(allowance.accrualFloorDays).toBeUndefined();
			expect(balanceOf(allowance, 11.67).totalDays).toBe(11.67);
		}
	});

	it("does not floor accrual outside a German-designated period", () => {
		const allowance = resolveVacationAllowance({
			policy: {
				...policy(),
				allowanceRates: [{ ...germanYear(), germanStatutoryEntitlement: false }],
			},
			employments: [stint("2020-01-01", "2026-07-31")],
			birthday: parsePlainDate("2010-06-01"),
			year: 2026,
		});
		expect(allowance.accrualFloorDays).toBeUndefined();
	});

	it("counts the floored days as statutory, never as extra leave", () => {
		const statutoryOf = (employments: EmploymentStint[], accrualDays: number) => {
			const allowance = accrualAllowance({ employments, annualDays: 30 });
			const earnedDays =
				accrualDays +
				startingAllowanceDays({
					policy: { defaultAnnualDays: "30", accrualType: "monthly" },
					allowance,
					accrualDays,
				});
			return ownYearStatutoryDays({
				policy: { defaultAnnualDays: "30", statutoryMinimumDays: "20" },
				allowance,
				earnedDays,
			});
		};
		// Leaves in July: 7 × 2.5 posted, floored at 25, all of them statutory.
		expect(statutoryOf([stint("2020-01-01", "2026-07-31")], 17.5)).toBe(25);
		// A full year: 30 posted, 25/30 of them statutory.
		expect(statutoryOf([stint("2020-01-01")], 30)).toBe(25);
	});

	it("tops up only the accrual: manual adjustments come on top of the floor", () => {
		const allowance = accrualAllowance({ employments: [stint("2020-01-01", "2026-07-31")] });
		// Underground mining's 2.5 days are a manual adjustment.
		expect(balanceOf(allowance, 11.67, { manualDays: 2.5 }).totalDays).toBe(27.5);
	});
});
