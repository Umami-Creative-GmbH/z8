import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { EarningYearLeave } from "./earning-year-leave";
import { allocateLeaveCharges } from "./earning-year-leave";
import { storedLeaveRowId } from "./leave-item-key";
import { applyNoticeDeadlines } from "./notice-based-expiry";

const BERLIN = "Europe/Berlin";
const JUNE_30 = Temporal.Instant.from("2028-06-30T21:59:59.999Z");
const SEPTEMBER_30 = Temporal.Instant.from("2028-09-30T21:59:59.999Z");

function row(overrides: Partial<EarningYearLeave> = {}): EarningYearLeave {
	return {
		key: "row-2027",
		earningYear: 2027,
		earningPolicyId: "policy",
		portion: "all",
		protection: "german_protection",
		capacity: 7,
		configuredExpiry: Temporal.Instant.from("2028-03-31T21:59:59.999Z"),
		...overrides,
	};
}

function notice(id: string, days: number, deadline = JUNE_30, leaveYear = 2027) {
	return {
		source: "external" as const,
		noticeId: id,
		leaveYear,
		days,
		deliveredOn: "2028-02-01",
		deadline,
	};
}

const split = (
	rows: EarningYearLeave[],
	input: Partial<Parameters<typeof applyNoticeDeadlines>[1]> = {},
) =>
	applyNoticeDeadlines(rows, {
		receivingYear: 2028,
		timezone: BERLIN,
		notices: [],
		debits: [],
		...input,
	}).map((item) => ({
		key: item.key,
		capacity: item.capacity,
		deadline: item.notice?.deadline.toString() ?? null,
		debited: item.notice?.debited ?? null,
	}));

describe("applyNoticeDeadlines", () => {
	it("leaves German-protected leave undated without a notice", () => {
		expect(split([row()])).toEqual([
			{ key: "row-2027", capacity: 7, deadline: null, debited: null },
		]);
	});

	it("dates at most the days a notice states and keeps the rest undated", () => {
		expect(split([row()], { notices: [notice("n1", 5)] })).toEqual([
			{
				key: "notice:external:n1:row-2027",
				capacity: 5,
				deadline: JUNE_30.toString(),
				debited: false,
			},
			{ key: "row-2027", capacity: 2, deadline: null, debited: null },
		]);
	});

	it("never covers a day twice, earliest deadline first", () => {
		expect(
			split([row()], { notices: [notice("late", 7, SEPTEMBER_30), notice("early", 4)] }),
		).toEqual([
			expect.objectContaining({ key: "notice:external:early:row-2027", capacity: 4 }),
			expect.objectContaining({ key: "notice:external:late:row-2027", capacity: 3 }),
		]);
	});

	it("ignores notices of another leave year and notices whose deadline falls in another year", () => {
		expect(
			split([row()], {
				notices: [
					notice("other-year", 7, JUNE_30, 2026),
					notice("next-year", 7, Temporal.Instant.from("2029-03-31T21:59:59.999Z")),
				],
			}),
		).toEqual([{ key: "row-2027", capacity: 7, deadline: null, debited: null }]);
	});

	it("keeps a recorded expiry's used days under its deadline and spends the notice", () => {
		// Notice n1 covered 7 and debited the 4 unused days; the row now holds 3.
		expect(
			split([row({ capacity: 3 })], {
				notices: [notice("n1", 7)],
				debits: [
					{
						leaveId: "row-2027",
						source: "external",
						noticeId: "n1",
						coveredDays: 7,
						expiredDays: 4,
						deadline: JUNE_30,
					},
				],
			}),
		).toEqual([
			{
				key: "notice:external:n1:row-2027",
				capacity: 3,
				deadline: JUNE_30.toString(),
				debited: true,
			},
		]);
	});

	it("passes leave of any other protection through unchanged", () => {
		const items = [
			row({ key: "terms", protection: "policy_terms" }),
			row({ key: "separate", portion: "extra", protection: "separate_terms" }),
			row({ key: "unclassified", protection: "unclassified" }),
		];
		expect(split(items, { notices: [notice("n1", 7)] }).map((item) => item.key)).toEqual([
			"terms",
			"separate",
			"unclassified",
		]);
	});

	it("lets only a timely request use the noticed days, before the undated rest", () => {
		const leave = applyNoticeDeadlines([row()], {
			receivingYear: 2028,
			timezone: BERLIN,
			notices: [notice("n1", 5)],
			debits: [],
		});
		const { used } = allocateLeaveCharges(
			leave,
			[
				{ date: "2028-06-26", days: 1, submittedAt: Temporal.Instant.from("2028-05-02T08:00:00Z") },
				{ date: "2028-06-27", days: 1, submittedAt: Temporal.Instant.from("2028-07-01T08:00:00Z") },
				{ date: "2028-07-03", days: 1, submittedAt: Temporal.Instant.from("2028-05-02T08:00:00Z") },
			],
			BERLIN,
		);
		expect(Object.fromEntries(used)).toEqual({ "notice:external:n1:row-2027": 1, "row-2027": 2 });
	});
});

describe("storedLeaveRowId", () => {
	it("names the earning-year row behind a notice, review or row key", () => {
		expect(storedLeaveRowId("notice:z8:n1:row-1")).toBe("row-1");
		expect(storedLeaveRowId("review:row-1")).toBe("row-1");
		expect(storedLeaveRowId("row-1")).toBe("row-1");
	});
});
