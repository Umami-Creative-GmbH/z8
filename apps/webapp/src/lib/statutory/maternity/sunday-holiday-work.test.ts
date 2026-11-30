import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import { sundayHolidayWorkOf } from "./sunday-holiday-work";

const ZONE = "Europe/Berlin";
const ALWAYS = [{ id: "limits-1", startsOn: "2027-01-01", endsOn: "2027-12-31" }];
/** A Sunday; its week starts on Monday, 1 March. */
const SUNDAY = "2027-03-07";

const at = (local: string, zone = ZONE) =>
	Temporal.PlainDateTime.from(local).toZonedDateTime(zone).toInstant();

function work(
	ref: string,
	from: string,
	to: string,
	options: Partial<YouthWorkInterval> = {},
): YouthWorkInterval {
	const start = at(from);
	const end = at(to);
	return {
		ref,
		start,
		end,
		workMinutes: start.until(end).total({ unit: "minutes" }),
		recorded: false,
		...options,
	};
}
/** A day's shift from 09:00 to 17:00. */
const dayShift = (date: string, from = "09:00", to = "17:00") =>
	work(`shift:${date}`, `${date}T${from}`, `${date}T${to}`);
const march = (...days: number[]) =>
	days.map((day) => dayShift(`2027-03-${String(day).padStart(2, "0")}`));

const judge = (
	intervals: readonly YouthWorkInterval[],
	options: Partial<Parameters<typeof sundayHolidayWorkOf>[0]> = {},
) =>
	sundayHolidayWorkOf({
		organizationId: "org-1",
		employeeId: "employee-1",
		timezone: ZONE,
		periods: ALWAYS,
		holidays: new Set(),
		intervals,
		minRestOn: () => 660,
		judged: { start: "2027-01-01", endExclusive: "2028-01-01" },
		...options,
	});

const brief = (found: ReturnType<typeof judge>) =>
	found.map(({ finding }) => [
		finding.subjectKey,
		finding.periodStart,
		finding.periodEnd,
		finding.summary.used?.value,
	]);

describe("Sundays and public holidays", () => {
	it("finds work on a Sunday, which an exception may cover", () => {
		expect(judge(march(6, 7, 8))).toEqual([
			{
				finding: expect.objectContaining({
					id: "muschg_sunday_holiday_work:employee-1:shift:2027-03-07",
					organizationId: "org-1",
					domain: "maternity_protection",
					kind: "muschg_sunday_holiday_work",
					severity: "critical",
					subjectKey: "shift:2027-03-07",
					periodStart: SUNDAY,
					periodEnd: "2027-03-08",
					legalReference: "§ 6 Abs. 1 MuSchG",
					summary: {
						tier: "exceeded",
						used: { unit: "minutes", value: 480 },
						limit: { unit: "minutes", value: 0 },
					},
					acknowledgementKind: "maternity_sunday_holiday_exception",
					blocksPublication: true,
					coveredMinutes: 480,
					exceptionUnavailable: false,
				}),
				onlyThroughItsWeek: false,
				substituteDayTakenBy: [],
				recordedWork: null,
				documentedBy: expect.any(Function),
			},
		]);
	});

	it("finds work on a public holiday of her calendar alone", () => {
		const shifts = march(18, 19);
		expect(judge(shifts)).toEqual([]);
		expect(brief(judge(shifts, { holidays: new Set(["2027-03-19"]) }))).toEqual([
			["shift:2027-03-19", "2027-03-19", "2027-03-20", 480],
		]);
		expect(brief(judge(shifts, { holidays: new Set(["2027-03-18"]) }))).toEqual([
			["shift:2027-03-18", "2027-03-18", "2027-03-19", 480],
		]);
	});

	it("finds only the hours on the restricted day of work across midnight", () => {
		const into = work("shift:a", "2027-03-06T18:00", "2027-03-07T00:01");
		const outOf = work("shift:b", "2027-03-14T22:00", "2027-03-15T06:00");
		expect(brief(judge([into, outOf]))).toEqual([
			["shift:a", "2027-03-07", "2027-03-08", 1],
			["shift:b", "2027-03-14", "2027-03-15", 120],
		]);
		expect(judge([into])[0].finding.workDays).toEqual({
			start: "2027-03-06",
			endExclusive: "2027-03-08",
		});
	});

	it("allows work until midnight and from midnight", () => {
		expect(
			judge([
				work("shift:a", "2027-03-06T16:00", "2027-03-07T00:00"),
				work("shift:b", "2027-03-08T00:00", "2027-03-08T06:00"),
			]),
		).toEqual([]);
	});

	it("is one finding on a shift from a Sunday into a public holiday", () => {
		expect(
			brief(
				judge([work("shift:a", "2027-03-28T20:00", "2027-03-29T04:00")], {
					holidays: new Set(["2027-03-29"]),
				}),
			),
		).toEqual([["shift:a", "2027-03-28", "2027-03-30", 480]]);
	});

	it("counts real time on the Sundays the clocks change", () => {
		const night = (day: string) => [work("shift:a", `${day}T00:00`, `${day}T06:00`)];
		expect(brief(judge(night("2027-03-28")))[0][3]).toBe(300);
		expect(brief(judge(night("2027-10-31")))[0][3]).toBe(420);
	});

	it("judges the days of the zone the shifts are planned in", () => {
		const shift = work("shift:a", "2027-03-06T18:00", "2027-03-06T23:30");
		expect(judge([shift])).toEqual([]);
		expect(brief(judge([shift], { timezone: "Europe/Helsinki" }))).toEqual([
			["shift:a", "2027-03-07", "2027-03-08", 30],
		]);
	});

	it("judges only the days of a limits period", () => {
		const shift = work("shift:a", "2027-03-28T20:00", "2027-03-29T04:00");
		const holidays = new Set(["2027-03-29"]);
		const within = (startsOn: string, endsOn: string) =>
			brief(judge([shift], { holidays, periods: [{ id: "limits-1", startsOn, endsOn }] }));
		expect(within("2027-03-29", "2027-04-30")).toEqual([
			["shift:a", "2027-03-29", "2027-03-30", 240],
		]);
		expect(within("2027-03-01", "2027-03-28")).toEqual([
			["shift:a", "2027-03-28", "2027-03-29", 240],
		]);
		expect(within("2027-03-30", "2027-04-30")).toEqual([]);
	});
});

describe("the substitute day of the week", () => {
	const unavailable = (
		intervals: readonly YouthWorkInterval[],
		options?: Parameters<typeof judge>[1],
	) => judge(intervals, options).map(({ finding }) => finding.exceptionUnavailable);

	it("is a weekday from Monday to Saturday without work", () => {
		expect(unavailable(march(1, 2, 3, 4, 5, 7))).toEqual([false]);
		expect(unavailable(march(2, 3, 4, 5, 6, 7))).toEqual([false]);
		expect(unavailable(march(1, 2, 3, 4, 5, 6, 7))).toEqual([true]);
	});

	it("lies in the same week: a free Monday after it is none", () => {
		expect(unavailable(march(1, 2, 3, 4, 5, 6, 7, 9, 10))).toEqual([true]);
	});

	it("is no Sunday and no public holiday", () => {
		// Thursday, 18 March is worked; the other days but Friday the 19th and Sunday the 21st too.
		const holidays = new Set(["2027-03-18", "2027-03-19"]);
		expect(unavailable(march(15, 16, 17, 18, 20), { holidays })).toEqual([true]);
		expect(unavailable(march(15, 16, 17, 18), { holidays })).toEqual([false]);
	});

	it("is for work on a holiday a day before or after it in its week", () => {
		const holidays = new Set(["2027-03-18"]);
		expect(unavailable(march(16, 17, 18, 19, 20), { holidays })).toEqual([false]);
		expect(unavailable(march(15, 16, 17, 18, 19), { holidays })).toEqual([false]);
		expect(unavailable(march(15, 16, 17, 18, 19, 20), { holidays })).toEqual([true]);
	});

	it("follows the uninterrupted rest: 35 hours without work around it", () => {
		const week = (friday: string, sunday: string) => [
			...march(1, 2, 3, 4),
			dayShift("2027-03-05", "12:00", friday),
			dayShift("2027-03-07", sunday, "14:00"),
		];
		// From Friday 21:00 to Sunday 08:00.
		expect(unavailable(week("21:00", "08:00"))).toEqual([false]);
		expect(unavailable(week("21:01", "08:00"))).toEqual([true]);
		expect(unavailable(week("21:00", "07:59"))).toEqual([true]);
	});

	it("is none while the uninterrupted rest is not known", () => {
		expect(unavailable(march(1, 7), { minRestOn: () => null })).toEqual([true]);
	});

	it("is no day a night shift runs into, from the Sunday before the week too", () => {
		const others = march(2, 3, 4, 5, 6, 7);
		expect(unavailable(others)).toEqual([false]);
		expect(
			unavailable([work("shift:n", "2027-02-28T22:00", "2027-03-01T00:30"), ...others])[1],
		).toBe(true);
		expect(
			unavailable([work("shift:n", "2027-02-28T14:00", "2027-02-28T23:00"), ...others])[1],
		).toBe(true);
	});

	it("is needed in each week a shift has restricted hours in", () => {
		const shift = work("shift:a", "2027-03-28T20:00", "2027-03-29T04:00");
		const holidays = new Set(["2027-03-29"]);
		expect(unavailable([shift], { holidays })).toEqual([false]);
		expect(unavailable([shift, ...march(22, 23, 24, 25, 26, 27)], { holidays })[0]).toBe(true);
		const next = [30, 31].map((day) => dayShift(`2027-03-${day}`));
		const april = [1, 2, 3].map((day) => dayShift(`2027-04-0${day}`));
		expect(unavailable([shift, ...next, ...april], { holidays })[0]).toBe(true);
		expect(unavailable([shift, ...next, ...april.slice(1)], { holidays })[0]).toBe(false);
	});

	it("is taken by recorded, running and planned work alike", () => {
		for (const options of [{ recorded: true }, { inProgress: true }, {}]) {
			const wednesday = work("work:w", "2027-03-03T12:00", "2027-03-03T12:30", options);
			expect(unavailable([...march(1, 2, 4, 5, 6, 7), wednesday])).toEqual([true]);
		}
	});

	it("is judged on other work than the findings, where that is given", () => {
		expect(unavailable(march(7), { weekWork: march(1, 2, 3, 4, 5, 6, 7) })).toEqual([true]);
	});

	it("reports work through its week when the day judged takes part in it", () => {
		const onlyOn = (day: string, intervals: readonly YouthWorkInterval[]) =>
			judge(intervals, {
				judged: {
					start: day,
					endExclusive: Temporal.PlainDate.from(day).add({ days: 1 }).toString(),
				},
			}).map(({ finding, onlyThroughItsWeek }) => [finding.subjectKey, onlyThroughItsWeek]);
		const full = march(1, 2, 3, 4, 5, 6, 7);
		const found = [["shift:2027-03-07", true]];
		expect(onlyOn("2027-03-03", full)).toEqual(found);
		// Monday is worked: the Sunday before it takes nothing.
		expect(onlyOn("2027-02-28", [dayShift("2027-02-28", "14:00", "23:00"), ...full])).toEqual([
			["shift:2027-02-28", false],
		]);
		// The rest before a free Monday.
		const late = dayShift("2027-02-28", "14:00", "23:00");
		const freeMonday = march(2, 3, 4, 5, 6, 7);
		expect(onlyOn("2027-02-28", [late, ...freeMonday])).toEqual([
			["shift:2027-02-28", false],
			["shift:2027-03-07", true],
		]);
		expect(onlyOn("2027-02-28", [dayShift("2027-02-28"), ...freeMonday])).toEqual([
			["shift:2027-02-28", false],
		]);
		expect(onlyOn("2027-02-27", full)).toEqual([]);
		expect(onlyOn("2027-03-08", full)).toEqual([]);
		expect(onlyOn(SUNDAY, full)).toEqual([["shift:2027-03-07", false]]);
		// Nothing lost: the week says nothing.
		expect(onlyOn("2027-03-03", march(1, 2, 3, 4, 5, 7))).toEqual([]);
	});
});

describe("planned, running and recorded work", () => {
	const plannedShift = {
		ref: "shift:a",
		start: at(`${SUNDAY}T09:00`),
		end: at(`${SUNDAY}T17:00`),
	};
	const planned = work("shift:a", `${SUNDAY}T09:00`, `${SUNDAY}T17:00`);
	const [{ finding }] = judge([planned]);

	it("blocks publication while time still scheduled lies on the day", () => {
		const blocks = (piece: YouthWorkInterval) => judge([piece])[0].finding.blocksPublication;
		expect(blocks(work("work:a", `${SUNDAY}T09:00`, `${SUNDAY}T12:00`, { recorded: true }))).toBe(
			false,
		);
		expect(blocks(work("work:a", `${SUNDAY}T09:00`, `${SUNDAY}T12:00`, { inProgress: true }))).toBe(
			false,
		);
		const running = (from: string, to: string, ahead: string) =>
			work("work:a", from, to, {
				inProgress: true,
				plannedShift: { ref: "shift:a", start: at(from), end: at(to) },
				stillScheduled: { start: at(ahead), end: at(to) },
			});
		expect(blocks(running(`${SUNDAY}T09:00`, `${SUNDAY}T17:00`, `${SUNDAY}T10:00`))).toBe(true);
		expect(blocks(running(`${SUNDAY}T20:00`, "2027-03-08T04:00", "2027-03-07T23:59"))).toBe(true);
		expect(blocks(running(`${SUNDAY}T20:00`, "2027-03-08T04:00", "2027-03-08T00:00"))).toBe(false);
	});

	it("tells when the substitute day is still taken by planned work, after the work is done", () => {
		const taken = (saturday: Partial<YouthWorkInterval>) =>
			judge(
				[
					...march(15, 16, 17).map((piece) => ({ ...piece, recorded: true })),
					work("work:h", "2027-03-18T09:00", "2027-03-18T12:00", { recorded: true }),
					...march(19).map((piece) => ({ ...piece, recorded: true })),
					work("shift:s", "2027-03-20T09:00", "2027-03-20T17:00", saturday),
				],
				{ holidays: new Set(["2027-03-18"]) },
			).map((found) => [found.finding.blocksPublication, found.substituteDayTakenBy]);
		expect(taken({})).toEqual([
			[
				false,
				[
					{
						subjectKey: "shift:s",
						workDays: { start: "2027-03-20", endExclusive: "2027-03-21" },
					},
				],
			],
		]);
		expect(taken({ recorded: true })).toEqual([[false, []]]);
	});

	it("blames the Sunday before the week only where its work keeps Monday from being the day", () => {
		const blamed = (intervals: readonly YouthWorkInterval[]) =>
			judge(intervals)
				.find(({ finding: found }) => found.subjectKey === `shift:${SUNDAY}`)
				?.substituteDayTakenBy.map(({ subjectKey }) => subjectKey);
		const late = dayShift("2027-02-28", "14:00", "23:00");
		expect(blamed([late, ...march(1, 2, 3, 4, 5, 6, 7)])).not.toContain("shift:2027-02-28");
		expect(blamed([late, ...march(2, 3, 4, 5, 6, 7)])).toContain("shift:2027-02-28");
	});

	it("keeps the fingerprint while the shift is worked as planned, whatever the week holds", () => {
		const same = (pieces: YouthWorkInterval[]) =>
			judge(pieces).find(({ finding: found }) => found.subjectKey === "shift:a")?.finding
				.inputFingerprint;
		expect(
			same([
				work("work:1", `${SUNDAY}T08:55`, `${SUNDAY}T17:00`, { recorded: true, plannedShift }),
			]),
		).not.toBe(finding.inputFingerprint);
		expect(
			same([
				work("work:1", `${SUNDAY}T09:02`, `${SUNDAY}T17:00`, { recorded: true, plannedShift }),
			]),
		).toBe(finding.inputFingerprint);
		expect(
			same([
				work("work:1", `${SUNDAY}T09:00`, `${SUNDAY}T17:00`, { inProgress: true, plannedShift }),
			]),
		).toBe(finding.inputFingerprint);
		expect(same([planned, ...march(1, 2, 3, 4, 5, 6)])).toBe(finding.inputFingerprint);
		for (const moved of [
			work("shift:a", `${SUNDAY}T09:00`, `${SUNDAY}T17:15`),
			work("shift:a", "2027-03-14T09:00", "2027-03-14T17:00"),
		]) {
			expect(same([moved])).not.toBe(finding.inputFingerprint);
		}
		expect(judge([planned], { employeeId: "employee-2" })[0].finding.inputFingerprint).not.toBe(
			finding.inputFingerprint,
		);
	});

	it("changes the fingerprint when a day becomes a public holiday", () => {
		const shift = work("shift:a", "2027-03-28T20:00", "2027-03-29T04:00");
		expect(judge([shift])[0].finding.inputFingerprint).not.toBe(
			judge([shift], { holidays: new Set(["2027-03-29"]) })[0].finding.inputFingerprint,
		);
	});
});
