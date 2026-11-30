import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import { type NightHours, nightWorkFindingsOf } from "./night-work";

const ZONE = "Europe/Berlin";
/** 20:00, 22:00 and 06:00. */
const HOURS: NightHours = { startMinute: 1200, eveningEndMinute: 1320, endMinute: 360 };
const ALWAYS = [{ id: "limits-1", startsOn: "2027-01-01", endsOn: "2027-12-31" }];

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

const judge = (
	intervals: readonly YouthWorkInterval[],
	options: Partial<Parameters<typeof nightWorkFindingsOf>[0]> = {},
) =>
	nightWorkFindingsOf({
		organizationId: "org-1",
		employeeId: "employee-1",
		timezone: ZONE,
		periods: ALWAYS,
		intervals,
		hoursOn: () => HOURS,
		judged: { start: "2027-01-01", endExclusive: "2028-01-01" },
		...options,
	});

const brief = (findings: ReturnType<typeof judge>) =>
	findings.map((finding) => [
		finding.kind,
		finding.subjectKey,
		finding.periodStart,
		finding.summary.used?.value,
	]);

describe("the 20:00, 22:00 and 06:00 boundaries", () => {
	it("allows work from 06:00 until 20:00", () => {
		expect(judge([work("shift:a", "2027-03-04T06:00", "2027-03-04T20:00")])).toEqual([]);
	});

	it("finds one minute past 20:00 as evening work, which an exception may cover", () => {
		expect(judge([work("shift:a", "2027-03-04T14:00", "2027-03-04T20:01")])).toEqual([
			expect.objectContaining({
				id: "muschg_evening_work:employee-1:shift:a",
				organizationId: "org-1",
				domain: "maternity_protection",
				kind: "muschg_evening_work",
				severity: "critical",
				periodStart: "2027-03-04",
				periodEnd: "2027-03-05",
				legalReference: "§ 5 Abs. 1 MuSchG",
				summary: {
					tier: "exceeded",
					used: { unit: "minutes", value: 1 },
					limit: { unit: "minutes", value: 0 },
				},
				acknowledgementKind: "maternity_evening_exception",
				blocksPublication: true,
				coveredMinutes: 1,
			}),
		]);
	});

	it("finds work until 22:00 as evening work alone", () => {
		expect(brief(judge([work("shift:a", "2027-03-04T18:00", "2027-03-04T22:00")]))).toEqual([
			["muschg_evening_work", "shift:a", "2027-03-04", 120],
		]);
	});

	it("finds what lies after 22:00 apart, and nothing acknowledges it", () => {
		const findings = judge([work("shift:a", "2027-03-04T18:00", "2027-03-04T22:01")]);
		expect(brief(findings)).toEqual([
			["muschg_evening_work", "shift:a", "2027-03-04", 120],
			["muschg_night_work", "shift:a", "2027-03-04", 1],
		]);
		expect(findings[1]).toMatchObject({ acknowledgementKind: null, blocksPublication: true });
	});

	it("finds work before 06:00 as night work, never as evening work", () => {
		expect(brief(judge([work("shift:a", "2027-03-04T05:59", "2027-03-04T14:00")]))).toEqual([
			["muschg_night_work", "shift:a", "2027-03-04", 1],
		]);
	});

	it("divides a shift through midnight, on one finding each", () => {
		const findings = judge([work("shift:a", "2027-03-04T19:00", "2027-03-05T07:00")]);
		expect(brief(findings)).toEqual([
			["muschg_evening_work", "shift:a", "2027-03-04", 120],
			["muschg_night_work", "shift:a", "2027-03-04", 480],
		]);
		expect(findings[1].periodEnd).toBe("2027-03-06");
	});

	it("starts with midnight: a shift until then has no work on the next day", () => {
		const findings = judge([work("shift:a", "2027-03-04T22:00", "2027-03-05T00:00")]);
		expect(findings.map(({ periodStart, periodEnd }) => [periodStart, periodEnd])).toEqual([
			["2027-03-04", "2027-03-05"],
		]);
	});

	it("counts real time: the night clocks go forward has one hour less, back one more", () => {
		expect(brief(judge([work("shift:a", "2027-03-27T22:00", "2027-03-28T06:00")]))).toEqual([
			["muschg_night_work", "shift:a", "2027-03-27", 420],
		]);
		expect(brief(judge([work("shift:a", "2027-10-30T22:00", "2027-10-31T06:00")]))).toEqual([
			["muschg_night_work", "shift:a", "2027-10-30", 540],
		]);
	});

	it("judges the hours of the zone the shifts are planned in", () => {
		const shift = work("shift:a", "2027-03-04T18:00", "2027-03-04T19:30");
		expect(judge([shift])).toEqual([]);
		// 19:00 to 20:30 in Helsinki.
		expect(brief(judge([shift], { timezone: "Europe/Helsinki" }))).toEqual([
			["muschg_evening_work", "shift:a", "2027-03-04", 30],
		]);
	});

	it("counts the time of a break: where it lies is not known", () => {
		// Two hours of work recorded over twelve: taken in the middle, the break would be the night.
		expect(
			brief(
				judge([
					work("work:a", "2027-03-04T19:00", "2027-03-05T07:00", {
						recorded: true,
						workMinutes: 120,
					}),
				]),
			).map(([kind]) => kind),
		).toEqual(["muschg_evening_work", "muschg_night_work"]);
	});

	it("reports started minutes and finds seconds", () => {
		expect(
			brief(
				judge([work("work:a", "2027-03-04T14:00:00", "2027-03-04T20:00:05", { recorded: true })]),
			),
		).toEqual([["muschg_evening_work", "work:a", "2027-03-04", 1]]);
	});

	it("judges nothing on a day whose hours are missing", () => {
		expect(
			judge([work("shift:a", "2027-03-04T19:00", "2027-03-04T23:00")], { hoursOn: () => null }),
		).toEqual([]);
	});
});

describe("what a limits period covers", () => {
	const shift = work("shift:a", "2027-03-04T21:00", "2027-03-05T07:00");
	const judgeIn = (startsOn: string, endsOn: string) =>
		brief(judge([shift], { periods: [{ id: "limits-1", startsOn, endsOn }] }));

	it("judges only the hours on its days", () => {
		expect(judgeIn("2027-03-05", "2027-03-31")).toEqual([
			["muschg_night_work", "shift:a", "2027-03-05", 360],
		]);
		expect(judgeIn("2027-03-01", "2027-03-04")).toEqual([
			["muschg_evening_work", "shift:a", "2027-03-04", 60],
			["muschg_night_work", "shift:a", "2027-03-04", 120],
		]);
		expect(judgeIn("2027-03-06", "2027-03-31")).toEqual([]);
	});

	it("reports a shift that touches a judged day, whichever of its days breaks the limit", () => {
		const onFirst = { start: "2027-03-04", endExclusive: "2027-03-05" };
		const periods = [{ id: "limits-1", startsOn: "2027-03-05", endsOn: "2027-03-31" }];
		expect(brief(judge([shift], { periods, judged: onFirst }))).toHaveLength(1);
		expect(judge([shift], { judged: { start: "2027-03-06", endExclusive: "2027-03-07" } })).toEqual(
			[],
		);
	});
});

describe("planned, running and recorded work", () => {
	const plannedShift = {
		ref: "shift:a",
		start: at("2027-03-04T14:00"),
		end: at("2027-03-04T21:30"),
	};
	const planned = work("shift:a", "2027-03-04T14:00", "2027-03-04T21:30");
	const [{ inputFingerprint }] = judge([planned]);

	it("never blocks publication for recorded or running work", () => {
		const piece = (options: Partial<YouthWorkInterval>) =>
			judge([work("work:a", "2027-03-04T19:00", "2027-03-04T23:00", options)]).map(
				(finding) => finding.blocksPublication,
			);
		expect(piece({ recorded: true })).toEqual([false, false]);
		expect(piece({ inProgress: true })).toEqual([false, false]);
	});

	it("blocks publication of a shift being worked while its time ahead lies in forbidden hours", () => {
		const blocks = (from: string, to: string, ahead: string) =>
			judge([
				work("work:a", from, to, {
					inProgress: true,
					plannedShift: { ref: "shift:a", start: at(from), end: at(to) },
					stillScheduled: { start: at(ahead), end: at(to) },
				}),
			]).map((finding) => [finding.kind, finding.subjectKey, finding.blocksPublication]);
		const evening = (ahead: string) => blocks("2027-03-04T16:00", "2027-03-04T23:00", ahead);
		expect(evening("2027-03-04T16:05")).toEqual([
			["muschg_evening_work", "shift:a", true],
			["muschg_night_work", "shift:a", true],
		]);
		expect(evening("2027-03-04T22:00")).toEqual([
			["muschg_evening_work", "shift:a", false],
			["muschg_night_work", "shift:a", true],
		]);
		const morning = (ahead: string) => blocks("2027-03-04T05:00", "2027-03-04T12:00", ahead);
		expect(morning("2027-03-04T05:59")).toEqual([["muschg_night_work", "shift:a", true]]);
		expect(morning("2027-03-04T06:00")).toEqual([["muschg_night_work", "shift:a", false]]);
	});

	it("keeps the evening acknowledgeable as its shift while it is worked as planned", () => {
		for (const pieces of [
			[work("work:1", "2027-03-04T13:55", "2027-03-04T21:30", { recorded: true, plannedShift })],
			[
				work("work:1", "2027-03-04T14:00", "2027-03-04T20:30", { recorded: true, plannedShift }),
				work("shift:a", "2027-03-04T20:40", "2027-03-04T21:30", { plannedShift }),
			],
			[work("work:1", "2027-03-04T14:00", "2027-03-04T21:30", { inProgress: true, plannedShift })],
		]) {
			const [finding, ...others] = judge(pieces);
			expect(others).toEqual([]);
			expect(finding).toMatchObject({ subjectKey: "shift:a", inputFingerprint });
		}
	});

	it("changes the fingerprint when the work overruns the shift, or the shift moves", () => {
		const overrun = (to: string) =>
			judge([work("work:1", "2027-03-04T14:00", to, { recorded: true, plannedShift })])[0];
		expect(overrun("2027-03-04T21:31").inputFingerprint).not.toBe(inputFingerprint);
		expect(overrun("2027-03-04T21:31").inputFingerprint).toBe(
			overrun("2027-03-04T21:45").inputFingerprint,
		);
		expect(overrun("2027-03-04T21:46").inputFingerprint).not.toBe(
			overrun("2027-03-04T21:45").inputFingerprint,
		);
		for (const moved of [
			work("shift:a", "2027-03-04T14:30", "2027-03-04T21:30"),
			work("shift:a", "2027-03-04T14:00", "2027-03-04T21:15"),
			work("shift:a", "2027-03-05T14:00", "2027-03-05T21:30"),
			work("shift:b", "2027-03-04T14:00", "2027-03-04T21:30"),
		]) {
			expect(judge([moved])[0].inputFingerprint).not.toBe(inputFingerprint);
		}
		expect(judge([planned], { employeeId: "employee-2" })[0].inputFingerprint).not.toBe(
			inputFingerprint,
		);
	});

	it("keeps a fingerprint of unplanned work for its started quarter of an hour", () => {
		const running = (to: string) =>
			judge([work("work:1", "2027-03-04T19:00", to, { inProgress: true })])[0].inputFingerprint;
		expect(running("2027-03-04T20:01")).toBe(running("2027-03-04T20:15"));
		expect(running("2027-03-04T20:16")).not.toBe(running("2027-03-04T20:15"));
	});
});
