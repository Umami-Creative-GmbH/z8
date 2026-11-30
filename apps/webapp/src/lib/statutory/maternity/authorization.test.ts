import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { workIntervalsOf } from "../youth/youth-intervals";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import type { MaternityAuthorization } from "./authorization";
import { nightWorkFindingsOf } from "./night-work";
import { workingTimeFindingsOf } from "./working-time-limits";

const ZONE = "Europe/Berlin";
const ALWAYS = [{ id: "limits-1", startsOn: "2027-01-01", endsOn: "2027-12-31" }];

const at = (local: string) => Temporal.PlainDateTime.from(local).toZonedDateTime(ZONE).toInstant();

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

const authorization = (
	scope: { overtime?: boolean; nightWork?: boolean },
	validFrom: string,
	validUntil: string,
	id = "authorization-1",
): MaternityAuthorization => ({
	id,
	coversOvertime: scope.overtime ?? false,
	coversNightWork: scope.nightWork ?? false,
	validFrom,
	validUntil,
	recordedAt: new Date("2027-01-05T09:00:00Z"),
	recordedBy: "owner",
});
const night = (from: string, until: string, id?: string) =>
	authorization({ nightWork: true }, from, until, id);
const overtime = (from: string, until: string, id?: string) =>
	authorization({ overtime: true }, from, until, id);

type Options = Partial<Parameters<typeof workingTimeFindingsOf>[0]>;

/** Each finding as `[kind, subject, day, covered]`. */
function judge(
	intervals: readonly YouthWorkInterval[],
	authorizations: readonly MaternityAuthorization[],
	options: Options = {},
) {
	const input = {
		organizationId: "org-1",
		employeeId: "employee-1",
		timezone: ZONE,
		periods: ALWAYS,
		intervals,
		judged: { start: "2027-01-01", endExclusive: "2028-01-01" },
		authorizations,
		...options,
	};
	return [
		...workingTimeFindingsOf({
			...input,
			birthday: options.birthday ?? null,
			limitsOn: () => ({
				maxDailyMinutes: 510,
				maxDailyMinorMinutes: 480,
				max14DayMinutes: 5400,
				max14DayMinorMinutes: 4800,
				minRestMinutes: 660,
			}),
		}),
		...nightWorkFindingsOf({
			...input,
			hoursOn: () => ({ startMinute: 1200, eveningEndMinute: 1320, endMinute: 360 }),
		}),
	].map((finding) => [
		finding.kind.replace("muschg_", ""),
		finding.subjectKey,
		finding.periodStart,
		finding.acknowledgement?.status ?? null,
	]);
}

describe("night work under an authorization", () => {
	const shift = work("shift:a", "2027-03-04T22:00", "2027-03-05T01:00");

	it("is covered on every day of the validity the shift lies in, the last one included", () => {
		expect(judge([shift], [night("2027-03-04", "2027-03-05")])).toEqual([
			["night_work", "shift:a", "2027-03-04", "current"],
		]);
	});

	it.each([
		["ends at the midnight the shift crosses", night("2027-02-01", "2027-03-04")],
		["starts at the midnight the shift crosses", night("2027-03-05", "2027-04-01")],
		["has expired", night("2027-02-01", "2027-03-03")],
		["is for overtime", overtime("2027-02-01", "2027-04-01")],
	])("is not covered by one that %s", (_, granted) => {
		expect(judge([shift], [granted])).toEqual([["night_work", "shift:a", "2027-03-04", null]]);
	});

	it("is covered to midnight exactly", () => {
		expect(
			judge(
				[work("shift:a", "2027-03-04T22:00", "2027-03-05T00:00")],
				[night("2027-03-04", "2027-03-04")],
			),
		).toEqual([["night_work", "shift:a", "2027-03-04", "current"]]);
	});

	it("is covered by successive authorizations without a gap, not across one", () => {
		expect(
			judge(
				[shift],
				[night("2027-02-01", "2027-03-04"), night("2027-03-05", "2027-04-01", "authorization-2")],
			),
		).toEqual([["night_work", "shift:a", "2027-03-04", "current"]]);
	});

	it("needs none on a day without protection", () => {
		expect(
			judge([shift], [night("2027-03-05", "2027-03-31")], {
				periods: [{ id: "limits-1", startsOn: "2027-03-05", endsOn: "2027-06-30" }],
			}),
		).toEqual([["night_work", "shift:a", "2027-03-05", "current"]]);
	});

	it("leaves the evening to its own exception", () => {
		expect(
			judge(
				[work("shift:a", "2027-03-04T18:00", "2027-03-04T23:00")],
				[authorization({ nightWork: true, overtime: true }, "2027-03-01", "2027-03-31")],
			),
		).toEqual([
			["evening_work", "shift:a", "2027-03-04", null],
			["night_work", "shift:a", "2027-03-04", "current"],
		]);
	});

	it("does not cover work recorded past the validity, with its shift", () => {
		const plannedShift = {
			ref: "shift:a",
			start: at("2027-03-04T22:00"),
			end: at("2027-03-05T00:00"),
		};
		expect(
			judge(
				[
					work("work:1", "2027-03-04T22:00", "2027-03-05T00:10", {
						recorded: true,
						plannedShift,
					}),
				],
				[night("2027-03-01", "2027-03-04")],
			),
		).toEqual([["night_work", "shift:a", "2027-03-04", null]]);
	});

	it("judges a shift being worked by its planned time too, as before the clock-in", () => {
		const id = "00000000-0000-4000-8000-00000000000a";
		const intervals = workIntervalsOf({
			work: [
				{
					id: "1",
					employeeId: "employee-1",
					start: at("2027-03-05T00:05"),
					end: null,
					durationMinutes: null,
				},
			],
			shifts: [
				{
					id,
					employeeId: "employee-1",
					date: Temporal.PlainDate.from("2027-03-04"),
					start: at("2027-03-04T22:00"),
					end: at("2027-03-05T04:00"),
				},
			],
			now: at("2027-03-05T01:00"),
			timezone: ZONE,
			plannedMinutes: (minutes) => minutes,
			exact: true,
		});
		expect(judge(intervals, [night("2027-03-05", "2027-03-31")])).toEqual([
			["night_work", `shift:${id}`, "2027-03-05", null],
		]);
	});
});

describe("overtime under an authorization", () => {
	const long = work("shift:a", "2027-03-04T08:00", "2027-03-04T18:00");

	it("is covered past the daily limit on the days of the validity", () => {
		expect(judge([long], [overtime("2027-03-04", "2027-03-04")])).toEqual([
			["daily_hours", "shift:a", "2027-03-04", "current"],
		]);
		for (const granted of [
			overtime("2027-03-05", "2027-03-31"),
			overtime("2027-02-01", "2027-03-03"),
			night("2027-03-01", "2027-03-31"),
		]) {
			expect(judge([long], [granted])).toEqual([["daily_hours", "shift:a", "2027-03-04", null]]);
		}
	});

	it("is not covered on a day a shift of it runs out of the validity", () => {
		const shifts = [
			work("shift:a", "2027-03-04T09:00", "2027-03-04T13:00"),
			work("shift:b", "2027-03-04T14:00", "2027-03-05T00:30"),
		];
		const daily = (granted: MaternityAuthorization) =>
			judge(shifts, [granted]).filter(([kind]) => kind === "daily_hours");
		expect(daily(overtime("2027-03-01", "2027-03-04"))).toEqual([
			["daily_hours", "shift:a", "2027-03-04", null],
			["daily_hours", "shift:b", "2027-03-04", null],
		]);
		expect(daily(overtime("2027-03-01", "2027-03-05"))).toEqual([
			["daily_hours", "shift:a", "2027-03-04", "current"],
			["daily_hours", "shift:b", "2027-03-04", "current"],
		]);
	});

	it("is covered past 90 hours in 14 days until it expires, and not after", () => {
		// 8 hours a day from 1 March: the twelfth day is past 90 hours.
		const shifts = Array.from({ length: 13 }, (_, index) => {
			const day = `2027-03-${String(index + 1).padStart(2, "0")}`;
			return work(`shift:${index + 1}`, `${day}T08:00`, `${day}T16:00`);
		});
		expect(judge(shifts, [overtime("2027-03-12", "2027-03-12")])).toEqual([
			["14_day_hours", "shift:12", "2027-03-12", "current"],
			["14_day_hours", "shift:13", "2027-03-13", null],
		]);
	});

	it("covers the limits of an employee under 18 alike", () => {
		expect(
			judge(
				[work("shift:a", "2027-03-04T08:00", "2027-03-04T16:15")],
				[overtime("2027-03-01", "2027-03-31")],
				{ birthday: Temporal.PlainDate.from("2010-01-01") },
			),
		).toEqual([["daily_hours", "shift:a", "2027-03-04", "current"]]);
	});

	it("covers the monthly average while every protected day counted lies in the validity", () => {
		const shifts = ["2027-03-01", "2027-03-31"].map((day, index) =>
			work(`shift:${index}`, `${day}T08:00`, `${day}T16:00`),
		);
		const average = (granted: MaternityAuthorization) =>
			judge(shifts, [granted], { weeklyMinutesOn: () => 60 });
		expect(average(overtime("2027-03-01", "2027-03-31"))).toEqual([
			["monthly_average", "2027-03", "2027-03-01", "current"],
		]);
		expect(average(overtime("2027-03-02", "2027-03-31"))).toEqual([
			["monthly_average", "2027-03", "2027-03-01", null],
		]);
	});

	it("never covers the rest", () => {
		expect(
			judge(
				[
					work("shift:a", "2027-03-04T12:00", "2027-03-04T20:00"),
					work("shift:b", "2027-03-05T06:59", "2027-03-05T12:00"),
				],
				[authorization({ overtime: true, nightWork: true }, "2027-01-01", "2027-12-31")],
			),
		).toEqual([["rest", "shift:b", "2027-03-05", null]]);
	});
});
