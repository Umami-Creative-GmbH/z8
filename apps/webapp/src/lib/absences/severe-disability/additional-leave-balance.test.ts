import { describe, expect, it } from "vitest";
import { calculateVacationBalance, ownYearLeave } from "../vacation-calculator";

const policy = (days: string, accrualType: "annual" | "monthly" = "annual") => ({
	defaultAnnualDays: days,
	accrualType,
	allowCarryover: false,
	maxCarryoverDays: null,
	carryoverExpiryMonths: null,
});

describe("additional leave in the vacation balance (§ 208 SGB IX)", () => {
	it("is added on top of a 30-day policy", () => {
		const balance = calculateVacationBalance({
			organizationAllowance: policy("30"),
			absences: [],
			currentDate: new Date("2026-03-01T00:00:00.000Z"),
			year: 2026,
			additionalLeave: { days: 5, rule: "status_all_year" },
		});
		expect(balance).toMatchObject({ allowanceDays: 30, totalDays: 35, remainingDays: 35 });
	});

	it("is added on top of a custom allowance, which stays final", () => {
		const balance = calculateVacationBalance({
			organizationAllowance: policy("30"),
			employeeAllowance: { customAnnualDays: "26", customCarryoverDays: null },
			absences: [],
			currentDate: new Date("2026-03-01T00:00:00.000Z"),
			year: 2026,
			additionalLeave: { days: 3, rule: "status_part_year" },
		});
		expect(balance).toMatchObject({ allowanceDays: 26, totalDays: 29, remainingDays: 29 });
	});

	it("is a component of its own on an accrual policy, beside the accrual to date", () => {
		const balance = calculateVacationBalance({
			organizationAllowance: policy("24", "monthly"),
			absences: [],
			currentDate: new Date("2026-03-01T00:00:00.000Z"),
			year: 2026,
			adjustmentTotal: 6,
			additionalLeave: { days: 5, rule: "status_all_year" },
		});
		expect(balance).toMatchObject({ allowanceDays: 0, totalDays: 11, remainingDays: 11 });
	});

	it("counts as statutory own-year leave under separate terms for extra days", () => {
		const leave = ownYearLeave(2026, 30, {
			earningPolicyId: "policy",
			classification: { expiryRules: "german", extraDaysSeparateTerms: true },
			statutoryDays: 20,
			additionalLeaveDays: 5,
		});
		expect(leave.map((item) => [item.portion, item.capacity])).toEqual([
			["statutory", 25],
			["extra", 10],
		]);
	});
});
