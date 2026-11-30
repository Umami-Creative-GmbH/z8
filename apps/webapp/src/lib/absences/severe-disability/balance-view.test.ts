import { describe, expect, it } from "vitest";
import type { VacationBalance } from "../types";
import { balanceView, isTotalsOnly } from "./balance-view";

const balance: VacationBalance = {
	year: 2026,
	totalDays: 37,
	allowanceDays: 30,
	usedDays: 4,
	previouslyTakenDays: 1,
	pendingDays: 1,
	remainingDays: 32,
	overdrawnDays: 0,
	carryoverDays: 2,
	carryoverExpiryDate: new Date("2026-03-31T23:59:59.999Z"),
	carryoverExpiryTimezone: "UTC",
	allowance: {
		fullAllowance: 30,
		days: 30,
		reason: { kind: "none", cause: "full_year" },
		workingWeek: {
			referenceAllowance: 30,
			periods: [{ startDate: "2026-01-01", endDate: "2026-12-31", workingDaysPerWeek: 5 }],
		},
	},
	earningYears: [
		{
			earningYear: 2025,
			earningPolicyId: "german",
			portion: "statutory",
			protection: "german_protection",
			days: 2,
			usedDays: 0,
			remainingDays: 2,
			expiryDate: null,
			expired: false,
		},
	],
};

describe("balanceView", () => {
	it("gives anyone else only totals, used, pending, remaining and one carryover figure", () => {
		const shown = balanceView(balance, { seesComponents: false });
		expect(shown).toEqual({
			totalsOnly: true,
			year: 2026,
			totalDays: 37,
			usedDays: 4,
			previouslyTakenDays: 1,
			pendingDays: 1,
			remainingDays: 32,
			overdrawnDays: 0,
			carryoverDays: 2,
			carryoverExpiryDate: new Date("2026-03-31T23:59:59.999Z"),
			carryoverExpiryTimezone: "UTC",
		});
		expect(isTotalsOnly(shown)).toBe(true);
		// Also with additional leave: the same shape, so nobody stands out.
		expect(
			balanceView(balance, {
				seesComponents: false,
				additionalLeave: { days: 5, rule: "status_all_year" },
			}),
		).toEqual(shown);
	});

	it("gives the employee and permission holders the split balance with its § 208 line", () => {
		const shown = balanceView(balance, {
			seesComponents: true,
			additionalLeave: { days: 5, rule: "status_all_year" },
		});
		expect(shown).toEqual({ ...balance, additionalLeave: { days: 5, rule: "status_all_year" } });
		expect(isTotalsOnly(shown)).toBe(false);
		expect(balanceView(balance, { seesComponents: true })).toEqual(balance);
	});

	it("keeps a fully offset § 208 line; only a permission holder sees the already granted days (#2140)", () => {
		const additionalLeave = { days: 0, rule: "status_all_year", alreadyGrantedDays: 5 } as const;

		expect(
			balanceView(balance, {
				seesComponents: true,
				seesAlreadyGrantedAmount: true,
				additionalLeave,
			}),
		).toEqual({
			...balance,
			additionalLeave: { days: 0, rule: "status_all_year", alreadyGrantedDays: 5 },
		});
		// The employee: the net line and that part is already included, never the amount.
		const own = balanceView(balance, { seesComponents: true, additionalLeave });
		expect(own).toEqual({
			...balance,
			additionalLeave: { days: 0, rule: "status_all_year", partlyAlreadyGranted: true },
		});
		expect(JSON.stringify(own)).not.toContain("alreadyGrantedDays");
		// Anyone else: the same totals-only shape, the stated days nowhere.
		const others = balanceView(balance, { seesComponents: false, additionalLeave });
		expect(others).toEqual(balanceView(balance, { seesComponents: false }));
		expect(JSON.stringify(others)).not.toContain("alreadyGranted");
	});
});
