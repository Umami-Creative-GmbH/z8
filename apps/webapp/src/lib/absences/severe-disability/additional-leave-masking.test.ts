import { describe, expect, it } from "vitest";
import type { VacationBalance } from "../types";
import {
	foldAdditionalLeave,
	foldAdditionalLeaveIntoAdjustments,
} from "./additional-leave-masking";

const balance = (overrides: Partial<VacationBalance> = {}): VacationBalance => ({
	year: 2026,
	totalDays: 37,
	allowanceDays: 30,
	usedDays: 4,
	pendingDays: 1,
	remainingDays: 32,
	overdrawnDays: 0,
	carryoverDays: 2,
	allowance: { fullAllowance: 30, days: 30, reason: { kind: "none", cause: "full_year" } },
	...overrides,
});

/** What a viewer can add up from the components they receive. */
const components = (shown: VacationBalance, adjustments = 0) =>
	shown.allowanceDays + (shown.carryoverDays ?? 0) + adjustments;

describe("foldAdditionalLeave", () => {
	it("folds the days into the allowance on an annual policy, so the components add up to the total", () => {
		const shown = foldAdditionalLeave(balance(), { days: 5, accrual: false });
		expect(shown).toMatchObject({
			totalDays: 37,
			allowanceDays: 35,
			allowance: { fullAllowance: 35, days: 35 },
		});
		expect(components(shown)).toBe(shown.totalDays);
		expect(JSON.stringify(shown)).not.toContain("additionalLeave");
	});

	it("folds the days into a prorated employment's share as well", () => {
		const shown = foldAdditionalLeave(
			balance({
				totalDays: 9.25,
				allowanceDays: 8,
				carryoverDays: undefined,
				allowance: {
					fullAllowance: 30,
					days: 8,
					reason: {
						kind: "prorated",
						cappedAtFullAllowance: false,
						employments: [
							{
								kind: "start",
								startDate: "2026-10-01",
								lastWorkingDay: null,
								employmentMonths: 3,
								days: 8,
								floorApplied: false,
							},
						],
					},
				},
			}),
			{ days: 1.25, accrual: false },
		);
		expect(shown.allowanceDays).toBe(9.25);
		expect(shown.allowance).toMatchObject({
			days: 9.25,
			reason: { employments: [{ days: 9.25 }] },
		});
	});

	it("leaves an accrual policy's allowance days at 0; the accrual figure carries the days", () => {
		const shown = foldAdditionalLeave(
			balance({ totalDays: 11, allowanceDays: 0, carryoverDays: undefined }),
			{ days: 5, accrual: true },
		);
		expect(shown.allowanceDays).toBe(0);
		const sums = foldAdditionalLeaveIntoAdjustments(
			{ manual: 0, accrual: 6 },
			{ days: 5, accrual: true },
		);
		expect(sums).toEqual({ manual: 0, accrual: 11 });
		expect(components(shown, sums.manual + sums.accrual)).toBe(shown.totalDays);
	});

	it("never folds into an annual policy's adjustments", () => {
		expect(
			foldAdditionalLeaveIntoAdjustments({ manual: 1, accrual: 0 }, { days: 5, accrual: false }),
		).toEqual({ manual: 1, accrual: 0 });
	});
});
