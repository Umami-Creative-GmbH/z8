import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { proposeLeaveNotices } from "./leave-notice-proposal";

const date = (value: string) => Temporal.PlainDate.from(value);

describe("proposeLeaveNotices", () => {
	it("proposes the policy deadline for carried leave and next year's carryover end for this year's leave", () => {
		expect(
			proposeLeaveNotices({
				outstanding: new Map([
					[2027, 7],
					[2028, 30],
				]),
				configuredDeadlines: new Map([[2027, date("2028-03-31")]]),
				today: date("2028-02-10"),
			}),
		).toEqual([
			{ leaveYear: 2027, outstandingDays: 7, proposedDeadline: "2028-03-31" },
			// A deadline inside the leave year could date nothing (ADR 0010).
			{ leaveYear: 2028, outstandingDays: 30, proposedDeadline: "2029-03-31" },
		]);
	});

	it("proposes the end of the statutory carryover period when no policy deadline is configured", () => {
		expect(
			proposeLeaveNotices({
				outstanding: new Map([[2027, 3]]),
				configuredDeadlines: new Map(),
				today: date("2028-01-05"),
			}),
		).toEqual([{ leaveYear: 2027, outstandingDays: 3, proposedDeadline: "2028-03-31" }]);
	});

	it("never proposes a deadline that has passed: later dates follow, finally the end of the year", () => {
		expect(
			proposeLeaveNotices({
				outstanding: new Map([
					[2026, 2],
					[2027, 4],
				]),
				configuredDeadlines: new Map([[2027, date("2028-03-31")]]),
				today: date("2028-06-01"),
			}),
		).toEqual([
			{ leaveYear: 2026, outstandingDays: 2, proposedDeadline: "2028-12-31" },
			{ leaveYear: 2027, outstandingDays: 4, proposedDeadline: "2028-12-31" },
		]);
		expect(
			proposeLeaveNotices({
				outstanding: new Map([[2028, 1]]),
				configuredDeadlines: new Map(),
				today: date("2028-12-31"),
			}),
		).toEqual([{ leaveYear: 2028, outstandingDays: 1, proposedDeadline: "2029-03-31" }]);
	});

	it("proposes nothing for a leave year without outstanding days", () => {
		expect(
			proposeLeaveNotices({
				outstanding: new Map([
					[2027, 0],
					[2028, 12.5],
				]),
				configuredDeadlines: new Map(),
				today: date("2028-02-10"),
			}),
		).toEqual([{ leaveYear: 2028, outstandingDays: 12.5, proposedDeadline: "2029-03-31" }]);
	});
});
