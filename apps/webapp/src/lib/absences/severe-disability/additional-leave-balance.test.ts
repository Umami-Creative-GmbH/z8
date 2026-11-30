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
			additionalLeave: { days: 5, earningPolicyId: "policy" },
		});
		expect(leave.map((item) => [item.portion, item.protection, item.capacity])).toEqual([
			["statutory", "german_protection", 25],
			["extra", "separate_terms", 10],
		]);
	});

	it.each([
		[
			"a policy following its own terms",
			{ expiryRules: "policy_terms", extraDaysSeparateTerms: false },
		],
		["an unclassified policy", undefined],
	] as const)(
		"keeps German protection when the year's earning policy is %s",
		(_, classification) => {
			// German-designated January to June earned 3 days; a policy_terms policy holds on 31 December.
			const leave = ownYearLeave(2026, 30, {
				earningPolicyId: "own-terms",
				classification,
				statutoryDays: 20,
				additionalLeave: { days: 3, earningPolicyId: "german" },
			});
			expect(
				leave.map(({ portion, protection, capacity, earningPolicyId }) => ({
					portion,
					protection,
					capacity,
					earningPolicyId,
				})),
			).toEqual([
				{
					portion: "all",
					protection: classification ? "policy_terms" : "unclassified",
					capacity: 30,
					earningPolicyId: "own-terms",
				},
				{
					portion: "statutory",
					protection: "german_protection",
					capacity: 3,
					earningPolicyId: "german",
				},
			]);
		},
	);

	it("adds to a youth minimum's statutory share under separate terms for extra days", () => {
		// A 30-day policy whose youth minimum (25 days) is the statutory share, plus 5 § 208 days.
		const leave = ownYearLeave(2026, 30, {
			earningPolicyId: "policy",
			classification: { expiryRules: "german", extraDaysSeparateTerms: true },
			statutoryDays: 25,
			additionalLeave: { days: 5, earningPolicyId: "policy" },
		});
		expect(leave.map((item) => [item.portion, item.capacity])).toEqual([
			["statutory", 30],
			["extra", 5],
		]);
	});

	it("caps the § 208 portion at the year's own days", () => {
		const leave = ownYearLeave(2026, -4, {
			earningPolicyId: "own-terms",
			classification: { expiryRules: "policy_terms", extraDaysSeparateTerms: false },
			statutoryDays: 0,
			additionalLeave: { days: 3, earningPolicyId: "german" },
		});
		expect(leave.map((item) => [item.portion, item.capacity])).toEqual([
			["all", 0],
			["statutory", 0],
		]);
	});
});
