import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import { workIntervalsOf } from "../youth/youth-intervals";
import {
	type MaternityLimits,
	plannedWorkMinutes,
	workingTimeFindingsOf,
} from "./working-time-limits";

const ZONE = "Europe/Berlin";
const LIMITS: MaternityLimits = {
	maxDailyMinutes: 510,
	maxDailyMinorMinutes: 480,
	max14DayMinutes: 5400,
	max14DayMinorMinutes: 4800,
	minRestMinutes: 660,
};
/** A limits period around every date the tests use. */
const ALWAYS = [{ id: "limits-1", startsOn: "2027-01-01", endsOn: "2027-12-31" }];
const YEAR = { start: "2027-01-01", endExclusive: "2028-01-01" };

const at = (local: string, zone = ZONE) =>
	Temporal.PlainDateTime.from(local).toZonedDateTime(zone).toInstant();

/** Work from one local time to another; all of it working time unless `workMinutes` says less. */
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

/** Work of `minutes` from 08:00 on `date`. */
function day(ref: string, date: string, minutes: number, options: Partial<YouthWorkInterval> = {}) {
	const start = at(`${date}T08:00`);
	return {
		ref,
		start,
		end: start.add({ minutes }),
		workMinutes: minutes,
		recorded: false,
		...options,
	} satisfies YouthWorkInterval;
}

function judge(
	intervals: readonly YouthWorkInterval[],
	options: Partial<Parameters<typeof workingTimeFindingsOf>[0]> = {},
) {
	return workingTimeFindingsOf({
		organizationId: "org-1",
		employeeId: "employee-1",
		timezone: ZONE,
		birthday: null,
		periods: ALWAYS,
		intervals,
		limitsOn: () => LIMITS,
		judged: YEAR,
		...options,
	});
}

const brief = (findings: ReturnType<typeof judge>) =>
	findings.map((finding) => [
		finding.kind,
		finding.subjectKey,
		finding.periodStart,
		finding.summary.used?.value,
		finding.summary.limit?.value,
	]);

describe("8.5 hours on a local day", () => {
	it("allows 8 hours 30 minutes and refuses one minute more", () => {
		expect(judge([day("shift:a", "2027-03-04", 510)])).toEqual([]);
		const [finding, ...others] = judge([day("shift:a", "2027-03-04", 511)]);
		expect(others).toEqual([]);
		expect(finding).toMatchObject({
			id: "muschg_daily_hours:employee-1:shift:a:2027-03-04",
			organizationId: "org-1",
			employeeId: "employee-1",
			domain: "maternity_protection",
			kind: "muschg_daily_hours",
			severity: "critical",
			subjectKey: "shift:a",
			periodStart: "2027-03-04",
			periodEnd: "2027-03-05",
			legalReference: "§ 4 Abs. 1 MuSchG",
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: 511 },
				limit: { unit: "minutes", value: 510 },
			},
			acknowledgementKind: null,
			blocksPublication: true,
		});
	});

	it("compares the exact time of the day and rounds only what it reports", () => {
		const recorded = { recorded: true };
		// Ends at seconds: 4:15:10 twice is 8:30:20, 4:14:50 and 4:15:10 exactly 8:30.
		const morning = work("work:a", "2027-03-04T08:00:00", "2027-03-04T12:15:10", recorded);
		expect(
			brief(
				judge([morning, work("work:b", "2027-03-04T13:00:00", "2027-03-04T17:15:10", recorded)]),
			),
		).toEqual([
			["muschg_daily_hours", "work:a", "2027-03-04", 511, 510],
			["muschg_daily_hours", "work:b", "2027-03-04", 511, 510],
		]);
		expect(
			judge([morning, work("work:b", "2027-03-04T13:00:00", "2027-03-04T17:14:50", recorded)]),
		).toEqual([]);
	});

	it("counts the seconds a recorded whole-minute duration drops, up or down", () => {
		// Work records store the elapsed time in whole minutes: 8:30:20 as 510.
		const stored = (to: string, workMinutes: number) =>
			judge([work("work:a", "2027-03-04T08:00:00", to, { recorded: true, workMinutes })]);
		expect(brief(stored("2027-03-04T16:30:20", 510))).toEqual([
			["muschg_daily_hours", "work:a", "2027-03-04", 511, 510],
		]);
		expect(stored("2027-03-04T16:29:40", 510)).toEqual([]);
		// A stored duration short of the elapsed time by whole minutes is time not worked.
		expect(stored("2027-03-04T17:00:00", 510)).toEqual([]);
	});

	it("keeps a planned shift's hours while it is worked, to the second", () => {
		// 08:00 to 17:00 is 8.5 hours with its break; she clocks out at seconds and works on later.
		const shift = {
			id: "a",
			employeeId: "employee-1",
			date: Temporal.PlainDate.from("2027-03-04"),
			start: at("2027-03-04T08:00"),
			end: at("2027-03-04T17:00"),
		};
		const worked = (start: string, end: string | null, durationMinutes: number | null) => ({
			id: "w",
			employeeId: "employee-1",
			start: at(`2027-03-04T${start}`),
			end: end ? at(`2027-03-04T${end}`) : null,
			durationMinutes,
		});
		const during = (work: ReturnType<typeof worked>) =>
			judge(
				workIntervalsOf({
					work: [work],
					shifts: [shift],
					now: at("2027-03-04T12:00:20"),
					timezone: ZONE,
					plannedMinutes: (gross) =>
						plannedWorkMinutes(gross, { after360Minutes: 30, after540Minutes: 45 }),
					exact: true,
				}),
			);
		expect(during(worked("08:00:00", "12:00:20", 240))).toEqual([]);
		expect(during(worked("08:00:00", null, null))).toEqual([]);
		expect(during(worked("07:59:40", "12:00:20", 240))).toHaveLength(2);
	});

	it("adds up the day's work and flags all of it, recorded work without blocking", () => {
		const found = judge([
			work("work:a", "2027-03-04T08:00", "2027-03-04T13:00", { recorded: true }),
			work("shift:b", "2027-03-04T14:00", "2027-03-04T17:31"),
		]);
		expect(brief(found)).toEqual([
			["muschg_daily_hours", "work:a", "2027-03-04", 511, 510],
			["muschg_daily_hours", "shift:b", "2027-03-04", 511, 510],
		]);
		expect(found.map((finding) => finding.blocksPublication)).toEqual([false, true]);
	});

	it("counts work at the same time once", () => {
		expect(
			judge([
				work("shift:a", "2027-03-04T08:00", "2027-03-04T14:00"),
				work("shift:b", "2027-03-04T10:00", "2027-03-04T16:30"),
			]),
		).toEqual([]);
	});

	it("gives a running clock-in a finding that blocks nothing", () => {
		const [finding] = judge([day("work:a", "2027-03-04", 511, { inProgress: true })]);
		expect(finding.blocksPublication).toBe(false);
	});

	it("finds a shift being worked on the shift while its time ahead lies on the day judged", () => {
		// 15:29 to 06:00: a minute past the limit on the first day.
		const running = (ahead: string) => {
			const [start, end] = ["2027-03-04T15:29", "2027-03-05T06:00"];
			const plannedShift = { ref: "shift:a", start: at(start), end: at(end) };
			return judge([
				work("work:a", start, end, {
					inProgress: true,
					plannedShift,
					stillScheduled: { start: at(ahead), end: at(end) },
				}),
			]).map((finding) => [finding.kind, finding.subjectKey, finding.blocksPublication]);
		};
		expect(running("2027-03-04T23:59")).toEqual([["muschg_daily_hours", "shift:a", true]]);
		expect(running("2027-03-05T00:00")).toEqual([["muschg_daily_hours", "work:a", false]]);
	});

	it("splits work across midnight into its local days", () => {
		// 15:30–24:00 is exactly 8.5 hours, 15:29–24:00 one minute more; the night's rest is the next day's.
		expect(judge([work("shift:a", "2027-03-04T15:30", "2027-03-05T06:00")])).toEqual([]);
		expect(brief(judge([work("shift:a", "2027-03-04T15:29", "2027-03-05T06:00")]))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-04", 511, 510],
		]);
		expect(brief(judge([work("shift:a", "2027-03-04T18:00", "2027-03-05T08:31")]))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-05", 511, 510],
		]);
		// Both days at once are two findings with their own ids.
		const both = judge([work("shift:a", "2027-03-04T15:00", "2027-03-05T09:00")]);
		expect(brief(both)).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-04", 540, 510],
			["muschg_daily_hours", "shift:a", "2027-03-05", 540, 510],
		]);
		expect(new Set(both.map((finding) => finding.id)).size).toBe(2);
	});

	it("takes a break of unknown position in the middle of the work", () => {
		// 14:30–01:30 with 60 minutes of break, 19:30–20:30: 8.5 hours before midnight.
		const shift = work("shift:a", "2027-03-04T14:30", "2027-03-05T01:30", { workMinutes: 600 });
		expect(judge([shift])).toEqual([]);
		const longer = work("shift:a", "2027-03-04T14:29", "2027-03-05T01:31", { workMinutes: 602 });
		expect(brief(judge([longer]))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-04", 511, 510],
		]);
	});

	it("counts the hours really worked on the days the clock changes", () => {
		// 28 March 2027 skips an hour: 00:00–09:30 is 8.5 hours. 31 October repeats one: 00:00–07:30 is.
		expect(judge([work("shift:a", "2027-03-28T00:00", "2027-03-28T09:30")])).toEqual([]);
		expect(brief(judge([work("shift:a", "2027-03-28T00:00", "2027-03-28T09:31")]))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-28", 511, 510],
		]);
		expect(judge([work("shift:a", "2027-10-31T00:00", "2027-10-31T07:30")])).toEqual([]);
		expect(brief(judge([work("shift:a", "2027-10-31T00:00", "2027-10-31T07:31")]))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-10-31", 511, 510],
		]);
	});

	it("takes the days of the given zone", () => {
		// 18:00–03:00 in Berlin is 12:00–21:00 in New York: one day there.
		const night = [work("shift:a", "2027-01-14T18:00", "2027-01-15T03:00")];
		expect(judge(night)).toEqual([]);
		expect(brief(judge(night, { timezone: "America/New_York" }))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-01-14", 540, 510],
		]);
	});

	it("limits the days of the period only, both edges included", () => {
		const period = (startsOn: string, endsOn: string) => ({
			periods: [{ id: "limits-1", startsOn, endsOn }],
		});
		const long = [day("shift:a", "2027-03-04", 540)];
		expect(judge(long, period("2027-03-04", "2027-03-04"))).toHaveLength(1);
		expect(judge(long, period("2027-03-05", "2027-03-31"))).toEqual([]);
		expect(judge(long, period("2027-02-01", "2027-03-03"))).toEqual([]);
		// A night shift into the first day: only its hours on that day are limited.
		const night = [work("shift:a", "2027-03-04T14:00", "2027-03-05T06:00")];
		expect(judge(night, period("2027-03-05", "2027-03-31"))).toEqual([]);
		expect(judge(long, { periods: [] })).toEqual([]);
	});

	it("judges nothing on a day without baselines", () => {
		expect(judge([day("shift:a", "2027-03-04", 540)], { limitsOn: () => null })).toEqual([]);
	});
});

describe("90 hours in any 14 consecutive days", () => {
	const date = (offset: number) =>
		Temporal.PlainDate.from("2027-03-01").add({ days: offset }).toString();
	/** Minutes on consecutive days from Monday 1 March 2027. */
	const days = (...minutes: number[]) =>
		minutes.flatMap((worked, offset) =>
			worked > 0 ? [day(`shift:${offset}`, date(offset), worked)] : [],
		);
	const fortnight = [...Array<number>(10).fill(510), 300, 0, 0, 0];

	it("allows 90 hours and refuses one minute more, Sundays included", () => {
		expect(judge(days(...fortnight))).toEqual([]);
		// The extra minute is worked on a Sunday, the fourteenth day.
		const found = judge(days(...fortnight.slice(0, 13), 1));
		expect(brief(found)).toEqual([["muschg_14_day_hours", "shift:13", "2027-03-14", 5401, 5400]]);
		expect(found[0]).toMatchObject({
			legalReference: "§ 4 Abs. 1 MuSchG",
			blocksPublication: true,
			periodEnd: "2027-03-15",
		});
	});

	it("adds up the exact time of the window, not the days' rounded minutes", () => {
		// Ten days of 8:15:30 and one of 7:25 are exactly 90 hours; each day rounds up to 496.
		const exact = (lastEnd: string) => [
			...Array.from({ length: 10 }, (_, offset) =>
				work(`shift:${offset}`, `${date(offset)}T08:00:00`, `${date(offset)}T16:15:30`),
			),
			work("shift:last", "2027-03-12T08:00:00", `2027-03-12T${lastEnd}`),
		];
		expect(judge(exact("15:25:00"))).toEqual([]);
		expect(brief(judge(exact("15:25:01")))).toEqual([
			["muschg_14_day_hours", "shift:last", "2027-03-12", 5401, 5400],
		]);
	});

	it("starts a window on any day: the fifteenth day frees the first", () => {
		// Day 15 replaces day 1 (510 minutes): 510 more fit, 511 do not (and break the day as well).
		expect(judge(days(...fortnight, 510))).toEqual([]);
		expect(brief(judge(days(...fortnight.slice(0, 11), 10, 0, 0, 501)))).toEqual([
			["muschg_14_day_hours", "shift:11", "2027-03-12", 5410, 5400],
			["muschg_14_day_hours", "shift:14", "2027-03-15", 5401, 5400],
		]);
	});

	it("finds a window that starts in the middle of a week though each pair of weeks is within it", () => {
		// Weeks 1+2 and 3+4 hold about 45 h each, weeks 2+3 hold 90 h and one minute.
		const none = [0, 0, 0, 0, 0, 0, 0];
		const busy = [510, 510, 510, 510, 510, 150, 0];
		expect(judge(days(...none, ...busy, ...busy, ...none))).toEqual([]);
		const found = judge(days(...none, ...busy, 510, 510, 510, 510, 510, 151, 0));
		expect(brief(found)).toEqual([["muschg_14_day_hours", "shift:19", "2027-03-20", 5401, 5400]]);
	});

	it("splits a night shift at the window's edge", () => {
		// Two hours before midnight of the day before the window, 300 inside it.
		const night = work("shift:n", "2027-02-28T22:00", "2027-03-01T05:00");
		const rest = days(0, ...Array<number>(9).fill(510), 0, 0, 0, 510);
		expect(judge([night, ...rest])).toEqual([]);
		expect(
			brief(judge([{ ...night, end: at("2027-03-01T05:01"), workMinutes: 421 }, ...rest])),
		).toEqual([["muschg_14_day_hours", "shift:13", "2027-03-14", 5401, 5400]]);
	});

	it("counts the repeated hour of a clock change", () => {
		const before = Array.from({ length: 10 }, (_, offset) =>
			day(`shift:${offset}`, `2027-10-${18 + offset}`, 510),
		);
		// 00:00–04:00 on 31 October is five hours.
		const night = (to: string) => work("shift:n", "2027-10-31T00:00", to);
		expect(judge([...before, night("2027-10-31T04:00")])).toEqual([]);
		expect(brief(judge([...before, night("2027-10-31T04:01")]))).toEqual([
			["muschg_14_day_hours", "shift:n", "2027-10-31", 5401, 5400],
		]);
	});

	it("counts work before the period, and judges no day after it", () => {
		const schedule = days(...fortnight.slice(0, 13), 1);
		const period = (startsOn: string, endsOn: string) => ({
			periods: [{ id: "limits-1", startsOn, endsOn }],
		});
		// Protected on the fourteenth day alone: the thirteen days before count toward it.
		expect(brief(judge(schedule, period("2027-03-14", "2027-03-31")))).toEqual([
			["muschg_14_day_hours", "shift:13", "2027-03-14", 5401, 5400],
		]);
		// Protected until the day before: what is worked afterwards is not limited.
		expect(judge(schedule, period("2027-03-01", "2027-03-13"))).toEqual([]);
	});

	it("reports a later day for work on a judged day that adds to its window", () => {
		const schedule = days(...fortnight.slice(0, 13), 1);
		const judged = (start: string, endExclusive: string) =>
			judge(schedule, { judged: { start, endExclusive } }).length;
		expect(judged("2027-03-01", "2027-03-02")).toBe(1);
		expect(judged("2027-03-14", "2027-03-15")).toBe(1);
		// No work on the judged days, or not in the window.
		expect(judged("2027-03-12", "2027-03-14")).toBe(0);
		expect(judged("2027-02-01", "2027-03-01")).toBe(0);
		expect(judged("2027-03-15", "2027-04-01")).toBe(0);
	});
});

describe("11 hours of uninterrupted rest", () => {
	const late = work("shift:a", "2027-03-04T13:00", "2027-03-04T20:00");

	it("allows 11 hours and refuses one minute less", () => {
		expect(judge([late, work("shift:b", "2027-03-05T07:00", "2027-03-05T12:00")])).toEqual([]);
		const [finding, ...others] = judge([
			late,
			work("shift:b", "2027-03-05T06:59", "2027-03-05T12:00"),
		]);
		expect(others).toEqual([]);
		expect(finding).toMatchObject({
			kind: "muschg_rest",
			subjectKey: "shift:b",
			periodStart: "2027-03-05",
			legalReference: "§ 4 Abs. 2 MuSchG",
			summary: {
				used: { unit: "minutes", value: 659 },
				limit: { unit: "minutes", value: 660 },
				limitDirection: "floor",
			},
			acknowledgementKind: null,
			blocksPublication: true,
		});
	});

	it("compares the exact rest: 10:59:40 is not 11 hours", () => {
		const after = (end: string, start: string) =>
			judge([
				work("work:a", "2027-03-04T13:00:00", `2027-03-04T${end}`, { recorded: true }),
				work("shift:b", `2027-03-05T${start}`, "2027-03-05T12:00:00"),
			]);
		expect(brief(after("20:00:20", "07:00:00"))).toEqual([
			["muschg_rest", "shift:b", "2027-03-05", 659, 660],
		]);
		expect(after("20:00:20", "07:00:20")).toEqual([]);
	});

	it("holds a working day to exactly 13 hours", () => {
		const parts = (end: string) =>
			judge([
				work("work:a", "2027-03-04T08:00:00", "2027-03-04T12:00:00", { recorded: true }),
				work("work:b", "2027-03-04T17:00:00", `2027-03-04T${end}`, { recorded: true }),
			]);
		expect(parts("21:00:00")).toEqual([]);
		expect(brief(parts("21:00:20"))).toEqual([["muschg_rest", "work:b", "2027-03-04", 300, 660]]);
	});

	it("is interrupted by work in between, however short", () => {
		const found = judge([
			late,
			work("shift:b", "2027-03-05T07:00", "2027-03-05T07:15"),
			work("shift:c", "2027-03-05T18:00", "2027-03-05T21:00"),
			work("shift:d", "2027-03-06T10:00", "2027-03-06T12:00"),
		]);
		// 07:00 to 21:00 cannot be one working day: it would leave no 11 hours within 24.
		expect(brief(found)).toEqual([["muschg_rest", "shift:c", "2027-03-05", 645, 660]]);
	});

	it("starts after the night shift that ends last", () => {
		expect(
			brief(
				judge([
					work("shift:a", "2027-03-04T19:00", "2027-03-05T02:00"),
					work("shift:b", "2027-03-05T12:59", "2027-03-05T18:00"),
				]),
			),
		).toEqual([["muschg_rest", "shift:b", "2027-03-05", 659, 660]]);
		// A short shift inside a longer one does not end the day earlier.
		expect(
			brief(
				judge([
					work("shift:a", "2027-03-04T14:00", "2027-03-04T22:00"),
					work("shift:b", "2027-03-04T15:00", "2027-03-04T16:00"),
					work("shift:c", "2027-03-05T08:00", "2027-03-05T12:00"),
				]),
			),
		).toEqual([["muschg_rest", "shift:c", "2027-03-05", 600, 660]]);
	});

	it("is not the break between the parts of a working day", () => {
		expect(
			judge([
				work("shift:a", "2027-03-04T08:00", "2027-03-04T12:00"),
				work("shift:b", "2027-03-04T17:00", "2027-03-04T21:00"),
				work("shift:c", "2027-03-05T08:00", "2027-03-05T12:00"),
			]),
		).toEqual([]);
		// A working day of more than 13 hours from first start to last end leaves no 11 within 24.
		expect(
			brief(
				judge([
					work("shift:a", "2027-03-04T08:00", "2027-03-04T12:00"),
					work("shift:b", "2027-03-04T17:00", "2027-03-04T21:01"),
				]),
			),
		).toEqual([["muschg_rest", "shift:b", "2027-03-04", 300, 660]]);
	});

	it("is not the break of one night shift worked in pieces around midnight", () => {
		const plannedShift = {
			ref: "shift:n",
			start: at("2027-03-04T21:00"),
			end: at("2027-03-05T04:00"),
		};
		const pieces = [
			work("work:a", "2027-03-04T21:00", "2027-03-04T23:30", { recorded: true, plannedShift }),
			work("work:b", "2027-03-05T00:15", "2027-03-05T04:00", { recorded: true, plannedShift }),
		];
		expect(judge(pieces)).toEqual([]);
		// Recorded across midnight without a gap is one piece of work.
		expect(
			judge([
				work("work:a", "2027-03-04T21:00", "2027-03-05T00:00", { recorded: true }),
				work("work:b", "2027-03-05T00:00", "2027-03-05T04:00", { recorded: true }),
			]),
		).toEqual([]);
	});

	it("is not cut by work that goes on without a gap, across midnight too", () => {
		// Planned, running and recorded work, in any mix; overlapping pieces as well.
		const kinds = { planned: {}, running: { inProgress: true }, recorded: { recorded: true } };
		for (const before of Object.values(kinds)) {
			for (const after of Object.values(kinds)) {
				expect(
					judge([
						work("a", "2027-03-04T18:00", "2027-03-05T00:00", before),
						work("b", "2027-03-05T00:00", "2027-03-05T02:30", after),
					]),
				).toEqual([]);
			}
		}
		expect(
			judge([
				work("shift:a", "2027-03-04T18:00", "2027-03-05T00:30"),
				work("shift:b", "2027-03-05T00:00", "2027-03-05T02:30"),
			]),
		).toEqual([]);
		// A minute apart on two local days, they are two days' work.
		expect(
			brief(
				judge([
					work("shift:a", "2027-03-04T18:00", "2027-03-04T23:59"),
					work("shift:b", "2027-03-05T00:00", "2027-03-05T02:30"),
				]),
			),
		).toEqual([["muschg_rest", "shift:b", "2027-03-05", 1, 660]]);
	});

	it("is owed after adjoining work as after one piece of it", () => {
		const adjoining = [
			work("shift:a", "2027-03-04T18:00", "2027-03-05T00:00"),
			work("shift:b", "2027-03-05T00:00", "2027-03-05T02:00"),
		];
		const next = (start: string) => work("shift:c", `2027-03-05T${start}`, "2027-03-05T14:00");
		expect(judge([...adjoining, next("13:00")])).toEqual([]);
		for (const before of [adjoining, [work("shift:a", "2027-03-04T18:00", "2027-03-05T02:00")]]) {
			expect(brief(judge([...before, next("12:59")]))).toEqual([
				["muschg_rest", "shift:c", "2027-03-05", 659, 660],
			]);
		}
	});

	it("does not lift the hours of a day or of 14 days from adjoining work", () => {
		expect(
			brief(
				judge([
					work("shift:a", "2027-03-04T15:29", "2027-03-05T00:00"),
					work("shift:b", "2027-03-05T00:00", "2027-03-05T08:31"),
				]),
			),
		).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-04", 511, 510],
			["muschg_daily_hours", "shift:b", "2027-03-05", 511, 510],
		]);
		const fortnight = Array.from({ length: 10 }, (_, offset) =>
			day(`shift:${offset}`, `2027-03-${String(offset + 1).padStart(2, "0")}`, 510),
		);
		expect(
			brief(
				judge([
					...fortnight,
					work("shift:x", "2027-03-12T21:00", "2027-03-13T00:00"),
					work("shift:y", "2027-03-13T00:00", "2027-03-13T02:01"),
				]),
			),
		).toEqual([["muschg_14_day_hours", "shift:y", "2027-03-13", 5401, 5400]]);
	});

	it("is measured in real hours when the clock changes", () => {
		// The night to 28 March 2027 is an hour short, the one to 31 October an hour long.
		const overnight = (evening: string, morning: string) =>
			judge([
				work("shift:a", `${evening}T14:00`, `${evening}T21:00`),
				work("shift:b", morning, `${morning.slice(0, 10)}T12:00`),
			]);
		expect(overnight("2027-03-27", "2027-03-28T09:00")).toEqual([]);
		expect(brief(overnight("2027-03-27", "2027-03-28T08:59"))).toEqual([
			["muschg_rest", "shift:b", "2027-03-28", 659, 660],
		]);
		expect(overnight("2027-10-30", "2027-10-31T07:00")).toEqual([]);
		expect(brief(overnight("2027-10-30", "2027-10-31T06:59"))).toEqual([
			["muschg_rest", "shift:b", "2027-10-31", 659, 660],
		]);
	});

	it("is owed when the work before or after it is on a day of the period", () => {
		const schedule = [late, work("shift:b", "2027-03-05T06:00", "2027-03-05T12:00")];
		const found = (startsOn: string, endsOn: string) =>
			judge(schedule, { periods: [{ id: "limits-1", startsOn, endsOn }] }).length;
		expect(found("2027-03-05", "2027-03-31")).toBe(1);
		expect(found("2027-02-01", "2027-03-04")).toBe(1);
		expect(found("2027-03-06", "2027-03-31")).toBe(0);
		expect(found("2027-02-01", "2027-03-03")).toBe(0);
	});

	it("is reported for a judged day on either side of it", () => {
		const schedule = [late, work("shift:b", "2027-03-05T06:00", "2027-03-05T12:00")];
		const found = (start: string, endExclusive: string) =>
			judge(schedule, { judged: { start, endExclusive } }).length;
		expect(found("2027-03-04", "2027-03-05")).toBe(1);
		expect(found("2027-03-05", "2027-03-06")).toBe(1);
		expect(found("2027-03-06", "2027-03-07")).toBe(0);
	});

	describe("depends on the whole working day before it", () => {
		// The break on Monday 8 March is a cut rest only because the night began on Sunday.
		const sunday = work("shift:a", "2027-03-07T20:00", "2027-03-08T00:00");
		const night = work("shift:b", "2027-03-08T00:00", "2027-03-08T04:00");
		const morning = work("shift:c", "2027-03-08T09:00", "2027-03-08T13:00");
		const SUNDAY = { judged: { start: "2027-03-07", endExclusive: "2027-03-08" } };
		const CUT = [["muschg_rest", "shift:c", "2027-03-08", 300, 660]];

		it("so it is reported for a judged day with any of that work", () => {
			expect(judge([night, morning])).toEqual([]);
			expect(brief(judge([sunday, night, morning], SUNDAY))).toEqual(CUT);
		});

		it("so it is reported for the day before that, where work would go on into it", () => {
			// 00:00 to 14:00 is no working day, whether or not Sunday's work adjoins it.
			const afternoon = work("shift:c", "2027-03-08T13:00", "2027-03-08T14:00");
			expect(brief(judge([night, afternoon], SUNDAY))).toEqual([
				["muschg_rest", "shift:c", "2027-03-08", 540, 660],
			]);
			expect(brief(judge([sunday, night, afternoon], SUNDAY))).toEqual([
				["muschg_rest", "shift:c", "2027-03-08", 540, 660],
			]);
			const SATURDAY = { judged: { start: "2027-03-06", endExclusive: "2027-03-07" } };
			expect(judge([night, afternoon], SATURDAY)).toEqual([]);
		});

		it("so its fingerprint covers all of that work", () => {
			const of = (first: YouthWorkInterval) =>
				judge([first, night, morning]).map((finding) => finding.inputFingerprint);
			expect(of(sunday)).toHaveLength(1);
			expect(of(work("shift:a", "2027-03-07T21:00", "2027-03-08T00:00"))).not.toEqual(of(sunday));
		});

		it("yet is owed only when the work next to it is on a day of the period", () => {
			const owed = (startsOn: string, endsOn: string) =>
				judge([sunday, night, morning], {
					periods: [{ id: "limits-1", startsOn, endsOn }],
				}).length;
			expect(owed("2027-02-01", "2027-03-07")).toBe(0);
			expect(owed("2027-03-08", "2027-03-31")).toBe(1);
		});
	});
});

describe("under 18", () => {
	const minor = { birthday: Temporal.PlainDate.from("2010-01-01") };

	it("limits a day to 8 hours", () => {
		expect(judge([day("shift:a", "2027-03-04", 480)], minor)).toEqual([]);
		expect(brief(judge([day("shift:a", "2027-03-04", 481)], minor))).toEqual([
			["muschg_daily_hours", "shift:a", "2027-03-04", 481, 480],
		]);
	});

	it("limits 14 consecutive days to 80 hours", () => {
		const ten = Array.from({ length: 10 }, (_, offset) =>
			day(`shift:${offset}`, `2027-03-${String(offset + 1).padStart(2, "0")}`, 480),
		);
		expect(judge(ten, minor)).toEqual([]);
		expect(brief(judge([...ten, day("shift:x", "2027-03-12", 1)], minor))).toEqual([
			["muschg_14_day_hours", "shift:x", "2027-03-12", 4801, 4800],
		]);
	});

	it("ends with the 18th birthday", () => {
		const turning = { birthday: Temporal.PlainDate.from("2009-03-04") };
		expect(judge([day("shift:a", "2027-03-03", 490)], turning)).toHaveLength(1);
		expect(judge([day("shift:a", "2027-03-04", 490)], turning)).toEqual([]);
	});
});

describe("the fingerprint", () => {
	it("changes with the work judged and not with the rest of the schedule", () => {
		const of = (...intervals: YouthWorkInterval[]) => judge(intervals)[0]?.inputFingerprint;
		const base = of(day("shift:a", "2027-03-04", 540));
		expect(of(day("shift:a", "2027-03-04", 540), day("shift:z", "2027-06-04", 60))).toBe(base);
		expect(of(day("shift:a", "2027-03-04", 541))).not.toBe(base);
	});
});

describe("planned working minutes", () => {
	it("assumes the minimum break of § 4 ArbZG is taken", () => {
		const breaks = { after360Minutes: 30, after540Minutes: 45 };
		const planned = (gross: number) => plannedWorkMinutes(gross, breaks);
		expect([360, 375, 390, 391, 540, 541, 570, 580, 585, 586].map(planned)).toEqual([
			360, 360, 360, 361, 510, 511, 540, 540, 540, 541,
		]);
		expect(plannedWorkMinutes(540, null)).toBe(540);
	});
});

describe("the contractual weekly hours on monthly average (#2118)", () => {
	/** 20 contractual hours a week: exactly 80 hours in the 28 days of February 2027. */
	const PART_TIME = () => 1200;

	const judgeMonths = (
		intervals: readonly YouthWorkInterval[],
		options: Partial<Parameters<typeof workingTimeFindingsOf>[0]> = {},
	) =>
		judge(intervals, { weeklyMinutesOn: PART_TIME, ...options }).filter(
			(finding) => finding.kind === "muschg_monthly_average",
		);

	/** Days of 8 hours on the dates of February 2027, the last one of `lastMinutes`. */
	const february = (days: readonly number[], lastMinutes = 480) =>
		days.map((date, index) =>
			day(
				`shift:${date}`,
				`2027-02-${String(date).padStart(2, "0")}`,
				index === days.length - 1 ? lastMinutes : 480,
			),
		);
	const TEN_DAYS = [1, 2, 3, 8, 9, 10, 15, 16, 22, 23];

	it("allows the contractual hours and warns from one minute more, once for the month", () => {
		expect(judgeMonths(february(TEN_DAYS))).toEqual([]);
		const [finding, ...others] = judgeMonths(february(TEN_DAYS, 481));
		expect(others).toEqual([]);
		expect(finding).toMatchObject({
			id: "muschg_monthly_average:employee-1:2027-02:2027-02-01",
			severity: "warning",
			subjectKey: "2027-02",
			periodStart: "2027-02-01",
			periodEnd: "2027-03-01",
			legalReference: "§ 4 Abs. 1 Satz 4 MuSchG",
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: 4801 },
				limit: { unit: "minutes", value: 4800 },
			},
			acknowledgementKind: null,
			blocksPublication: false,
		});
	});

	it("compares exactly in a month that is no whole number of weeks", () => {
		// March: 31 days of 20/7 hours, 5314 2/7 minutes.
		const march = (lastMinutes: number) => [
			...[1, 2, 3, 4, 5, 8, 9, 10, 11, 12].map((date) =>
				day(`shift:${date}`, `2027-03-${String(date).padStart(2, "0")}`, 480),
			),
			day("shift:last", "2027-03-22", lastMinutes),
		];
		expect(judgeMonths(march(514))).toEqual([]);
		expect(brief(judgeMonths(march(515)))).toEqual([
			["muschg_monthly_average", "2027-03", "2027-03-01", 5315, 5314],
		]);
	});

	it("splits a night shift at the local end of the month", () => {
		// 31 January 22:00 to 06:00: six hours in February, whose other days hold 74.
		const night = work("shift:night", "2027-01-31T22:00", "2027-02-01T06:00");
		const rest = [2, 3, 8, 9, 10, 15, 16, 22, 23];
		expect(judgeMonths([night, ...february(rest, 600)])).toEqual([]);
		expect(brief(judgeMonths([night, ...february(rest, 601)]))).toEqual([
			["muschg_monthly_average", "2027-02", "2027-02-01", 4801, 4800],
		]);
		// The same instants in UTC, where five hours of the shift are February's.
		expect(judgeMonths([night, ...february(rest, 601)], { timezone: "UTC" })).toEqual([]);
	});

	it("takes each day's hours from the terms in force on it, for the days she is employed", () => {
		// 14 days of 20 hours and 14 of 40: 120 hours.
		const raised = (date: string) => (date < "2027-02-15" ? 1200 : 2400);
		const days = [1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 15, 16, 17, 18, 19];
		expect(judgeMonths(february(days), { weeklyMinutesOn: raised })).toEqual([]);
		expect(judgeMonths(february(days, 481), { weeklyMinutesOn: raised })).toHaveLength(1);
		// Employed from the 15th: 14 days of 20 hours, 40 hours.
		const joined = (date: string) => (date < "2027-02-15" ? undefined : 1200);
		const five = [15, 16, 17, 22, 23];
		expect(judgeMonths(february(five), { weeklyMinutesOn: joined })).toEqual([]);
		expect(judgeMonths(february(five, 481), { weeklyMinutesOn: joined })).toHaveLength(1);
	});

	it("counts no work on days she is not employed, between two stints or after the last", () => {
		// Employed 1 to 10 and from the 20th: 19 days of 20/7 hours, 3257 1/7 minutes.
		const stints = (date: string) =>
			date <= "2027-02-10" || date >= "2027-02-20" ? 1200 : undefined;
		const judgeStints = (days: readonly number[], lastMinutes?: number) =>
			judgeMonths(february(days, lastMinutes), { weeklyMinutesOn: stints });
		// 3257 employed minutes, and 8 hours in the gap, which are no employment's.
		expect(judgeStints([1, 2, 3, 8, 15, 22, 23], 857)).toEqual([]);
		expect(brief(judgeStints([1, 2, 3, 8, 15, 22, 23], 858))).toEqual([
			["muschg_monthly_average", "2027-02", "2027-02-01", 3258, 3257],
		]);

		// Protected in the gap alone: its shift is no protected day worked, so nothing is judged.
		const long = [...february([1, 2, 3, 8, 9, 10], 1000), day("shift:gap", "2027-02-15", 480)];
		const inGap = [{ id: "limits-1", startsOn: "2027-02-11", endsOn: "2027-02-19" }];
		expect(judgeMonths(long, { weeklyMinutesOn: stints })).toHaveLength(1);
		expect(judgeMonths(long, { weeklyMinutesOn: stints, periods: inGap })).toEqual([]);
	});

	it("judges no month without known contractual hours on every employed day", () => {
		const days = [...TEN_DAYS, 24, 25];
		expect(judgeMonths(february(days))).toHaveLength(1);
		expect(
			judgeMonths(february(days), {
				weeklyMinutesOn: (date) => (date === "2027-02-28" ? null : 1200),
			}),
		).toEqual([]);
		expect(judgeMonths(february(days), { weeklyMinutesOn: () => undefined })).toEqual([]);
		expect(judgeMonths(february(days), { weeklyMinutesOn: undefined })).toEqual([]);
	});

	it("counts the month's work up to the last protected day worked, before the period too", () => {
		const days = february(TEN_DAYS, 481);
		const from = (startsOn: string, endsOn: string) => [{ id: "limits-1", startsOn, endsOn }];
		expect(judgeMonths(days, { periods: from("2027-02-23", "2027-06-30") })).toHaveLength(1);
		// The 23rd, past the limit, is no longer protected, or not worked under protection.
		expect(judgeMonths(days, { periods: from("2026-12-01", "2027-02-22") })).toEqual([]);
		expect(judgeMonths(days, { periods: from("2027-02-24", "2027-06-30") })).toEqual([]);
	});

	it("reports the month when work on a judged day counts in it", () => {
		const days = february(TEN_DAYS, 481);
		const on = (start: string, endExclusive: string) => ({ judged: { start, endExclusive } });
		expect(judgeMonths(days, on("2027-02-01", "2027-02-02"))).toHaveLength(1);
		expect(judgeMonths(days, on("2027-02-04", "2027-02-05"))).toEqual([]);
		expect(judgeMonths(days, on("2027-03-01", "2027-04-01"))).toEqual([]);
	});

	it("names the protection records of the month to org admins", () => {
		const [finding] = judgeMonths(february(TEN_DAYS, 481), {
			periods: [
				{ id: "b", startsOn: "2027-02-10", endsOn: "2027-06-30" },
				{ id: "a", startsOn: "2027-01-01", endsOn: "2027-02-09" },
				{ id: "c", startsOn: "2027-07-01", endsOn: "2027-08-01" },
			],
		});
		expect(finding.adminDetail?.facts).toEqual({ protectionRecordIds: "a,b" });
	});
});
