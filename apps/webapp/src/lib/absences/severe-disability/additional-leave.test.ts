import { describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { additionalLeaveForYear, withoutAlreadyGranted } from "./additional-leave";

const date = parsePlainDate;
const wholeYear = (year: number) => [{ startDate: `${year}-01-01`, endDate: `${year}-12-31` }];
const employedAllYear = [{ startDate: date("2020-01-01"), lastWorkingDay: null }];
const statusSince2020 = [{ validFrom: date("2020-01-01"), validUntil: null }];

describe("additionalLeaveForYear (§ 208 SGB IX)", () => {
	it("grants one working week, 5 days, for a full year of status on a five-day week", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: employedAllYear,
				germanDates: wholeYear(2026),
			})?.days,
		).toBe(5);
	});

	it("gives 1/12 per full month of status: six months from 1 July are 2.5, rounded up to 3", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2026-07-01"), validUntil: null }],
				employments: employedAllYear,
				germanDates: wholeYear(2026),
			}),
		).toMatchObject({ days: 3, rule: "status_part_year" });
	});

	it("keeps a fraction below ½ day: five months are 25/12 = 2.08 days", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2026-03-01"), validUntil: date("2026-07-31") }],
				employments: employedAllYear,
				germanDates: wholeYear(2026),
			})?.days,
		).toBe(2.08);
	});

	it("prorates a full year of status once for part-year employment: hired 1 October, 1.25 days", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: [{ startDate: date("2026-10-01"), lastWorkingDay: null }],
				germanDates: wholeYear(2026),
			}),
		).toMatchObject({ days: 1.25, rule: "status_all_year" });
	});

	it("grants the whole working week after the waiting period to a leaver in the second half", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: [{ startDate: date("2025-01-01"), lastWorkingDay: date("2026-08-31") }],
				germanDates: wholeYear(2026),
			})?.days,
		).toBe(5);
	});

	it("counts months from the later of status start and employment start, without a second cut", () => {
		// Status from 1 March, hired 1 July: six months from 1 July, 2.5 → 3, not 3 × 6/12.
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2026-03-01"), validUntil: null }],
				employments: [{ startDate: date("2026-07-01"), lastWorkingDay: null }],
				germanDates: wholeYear(2026),
			})?.days,
		).toBe(3);
	});

	it("converts the working week: four days a week give 4 days a full year", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: employedAllYear,
				germanDates: wholeYear(2026),
				workingWeeks: [{ startDate: "2026-01-01", endDate: "2026-12-31", workingDaysPerWeek: 4 }],
			})?.days,
		).toBe(4);
	});

	it("weights a schedule change over the eligible months only, summing before rounding", () => {
		// Status from 1 July; three days a week until September, five from October:
		// 3 × 3/12 + 3 × 5/12 = 0.75 + 1.25 = 2 days.
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2026-07-01"), validUntil: null }],
				employments: employedAllYear,
				germanDates: wholeYear(2026),
				workingWeeks: [
					{ startDate: "2026-01-01", endDate: "2026-09-30", workingDaysPerWeek: 3 },
					{ startDate: "2026-10-01", endDate: "2026-12-31", workingDaysPerWeek: 5 },
				],
			})?.days,
		).toBe(2);
	});

	it("does not apply without a German-designated policy period", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: employedAllYear,
				germanDates: [],
			}),
		).toBeNull();
	});

	it("counts only the German-designated months when the designation covers part of the year", () => {
		// Designated from 1 July: six months, 2.5 → 3.
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: employedAllYear,
				germanDates: [{ startDate: "2026-07-01", endDate: "2026-12-31" }],
			}),
		).toMatchObject({ days: 3, rule: "status_part_year" });
	});

	it("names the dates whose months qualify, for the credit month and the earning policy", () => {
		// Status 1 January to 30 June, then nothing: January to June qualify.
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2025-01-01"), validUntil: date("2026-06-30") }],
				employments: employedAllYear,
				germanDates: wholeYear(2026),
			})?.qualifyingDates,
		).toEqual([{ startDate: "2026-01-01", endDate: "2026-06-30" }]);
		// Full-year status, hired 1 October: the employed dates from 1 October qualify.
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: statusSince2020,
				employments: [{ startDate: date("2026-10-01"), lastWorkingDay: null }],
				germanDates: wholeYear(2026),
			})?.qualifyingDates,
		).toEqual([{ startDate: "2026-10-01", endDate: "2026-12-31" }]);
		// Status from 10 March: only the full months from then qualify, not the days after 9 December.
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2026-03-10"), validUntil: null }],
				employments: employedAllYear,
				germanDates: wholeYear(2026),
			})?.qualifyingDates,
		).toEqual([{ startDate: "2026-03-10", endDate: "2026-12-09" }]);
	});

	it("does not apply to leave years before 2026", () => {
		expect(
			additionalLeaveForYear({
				year: 2025,
				statusPeriods: statusSince2020,
				employments: employedAllYear,
				germanDates: wholeYear(2025),
			}),
		).toBeNull();
	});

	it("grants nothing for a status that ends before a full month", () => {
		expect(
			additionalLeaveForYear({
				year: 2026,
				statusPeriods: [{ validFrom: date("2026-12-10"), validUntil: null }],
				employments: employedAllYear,
				germanDates: wholeYear(2026),
			}),
		).toMatchObject({ days: 0, rule: "status_part_year" });
	});
});

describe("withoutAlreadyGranted (#2140)", () => {
	const leave = { days: 5, rule: "status_all_year" as const };

	it("subtracts the days HR stated, keeping what they were", () => {
		expect(withoutAlreadyGranted(leave, 3)).toEqual({
			days: 2,
			rule: "status_all_year",
			alreadyGrantedDays: 3,
		});
	});

	it("never goes below 0", () => {
		expect(withoutAlreadyGranted(leave, 7.5)).toMatchObject({ days: 0, alreadyGrantedDays: 7.5 });
	});

	it("keeps hundredths exact", () => {
		expect(withoutAlreadyGranted({ ...leave, days: 2.08 }, 1.01).days).toBe(1.07);
	});

	it("leaves the leave as derived without a statement", () => {
		expect(withoutAlreadyGranted(leave, 0)).toEqual(leave);
	});
});
