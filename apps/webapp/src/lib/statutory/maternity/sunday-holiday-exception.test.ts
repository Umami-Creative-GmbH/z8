import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { StatutoryAcknowledgementRecord } from "../acknowledgements";
import { coveredSundayHolidayFindings } from "./sunday-holiday-exception";
import { onTakingWork, schedulingPeriodOf } from "./work-restriction";
import { toStatutoryComplianceFinding } from "../scheduling/evaluate";
import { sundayHolidayWorkOf } from "./sunday-holiday-work";

const at = (local: string) =>
	Temporal.PlainDateTime.from(local).toZonedDateTime("Europe/Berlin").toInstant();
const shift = (day: number, recorded = false) => {
	const date = `2027-03-${String(day).padStart(2, "0")}`;
	return {
		ref: `shift:${day}`,
		start: at(`${date}T09:00`),
		end: at(`${date}T17:00`),
		workMinutes: 480,
		recorded,
	};
};
const judgeWork = (
	days: readonly ReturnType<typeof shift>[],
	judged = { start: "2027-03-01", endExclusive: "2027-03-08" },
	holidays: readonly string[] = [],
) =>
	sundayHolidayWorkOf({
		organizationId: "org-1",
		employeeId: "employee-1",
		timezone: "Europe/Berlin",
		periods: [{ id: "limits-1", startsOn: "2027-01-01", endsOn: "2027-12-31" }],
		holidays: new Set(holidays),
		intervals: days,
		minRestOn: () => 660,
		judged,
	});
const FREE_SATURDAY = [1, 2, 3, 4, 5, 7].map((day) => shift(day));
const FULL_WEEK = [...FREE_SATURDAY, shift(6)];
const [{ finding }] = judgeWork(FREE_SATURDAY);

const acknowledged = (
	options: Partial<StatutoryAcknowledgementRecord> = {},
): StatutoryAcknowledgementRecord => ({
	id: "acknowledged",
	employeeId: "employee-1",
	kind: "maternity_sunday_holiday_exception",
	findingKind: "muschg_sunday_holiday_work",
	subjectKey: "shift:7",
	inputFingerprint: finding.inputFingerprint,
	acknowledgedBy: "admin",
	acknowledgedAt: new Date("2027-02-10T10:00:00Z"),
	reason: "conditions_confirmed",
	legalNote: null,
	metadata: {},
	...options,
});
const states = (
	work: ReturnType<typeof judgeWork>,
	records: readonly StatutoryAcknowledgementRecord[],
) =>
	coveredSundayHolidayFindings(work, records).map((covered) => [
		covered.subjectKey,
		covered.acknowledgement?.status,
		covered.blocksPublication,
	]);

describe("the Sunday and public-holiday exception", () => {
	it("covers the finding it was acknowledged for while the week has a substitute day", () => {
		expect(states(judgeWork(FREE_SATURDAY), [])).toEqual([["shift:7", "none", true]]);
		expect(states(judgeWork(FREE_SATURDAY), [acknowledged()])).toEqual([
			["shift:7", "current", true],
		]);
		for (const other of [
			{ inputFingerprint: "v1:other" },
			{ subjectKey: "shift:8" },
			{ findingKind: "muschg_evening_work" },
			{ employeeId: "employee-2" },
		]) {
			expect(states(judgeWork(FREE_SATURDAY), [acknowledged(other)])[0][1]).not.toBe("current");
		}
	});

	it("covers nothing in a week without one, and again once there is one", () => {
		expect(states(judgeWork(FULL_WEEK), [acknowledged()])).toEqual([["shift:7", "stale", true]]);
		expect(states(judgeWork(FREE_SATURDAY), [acknowledged()])[0][1]).toBe("current");
	});

	it("reports work for its week alone only where the exception is lost", () => {
		const wednesday = judgeWork(FULL_WEEK, { start: "2027-03-03", endExclusive: "2027-03-04" });
		expect(states(wednesday, [])).toEqual([]);
		expect(states(wednesday, [acknowledged({ inputFingerprint: "v1:other" })])).toEqual([]);
		expect(states(wednesday, [acknowledged()])).toEqual([["shift:7", "stale", true]]);
	});

	it("withholds the work where only its week is judged, and names what takes the day", () => {
		const record = acknowledged();
		const saturday = { start: "2027-03-06", endExclusive: "2027-03-07" };
		const [lost] = coveredSundayHolidayFindings(judgeWork(FULL_WEEK, saturday), [record]);
		expect(lost.subjectWithheld).toBe(true);
		const projected = toStatutoryComplianceFinding(lost);
		expect(projected).toMatchObject({ restriction: "no_sunday_holiday_work" });
		expect(projected.day).toBeUndefined();
		expect(JSON.stringify(projected)).not.toContain("shift:7");
		expect(schedulingPeriodOf(lost)).toBeNull();
		expect(
			onTakingWork(lost, ({ subjectKey }) => subjectKey === "shift:6").map(
				toStatutoryComplianceFinding,
			),
		).toMatchObject([{ subjectKey: "shift:6", day: "2027-03-06", blocksPublication: true }]);

		const [own] = coveredSundayHolidayFindings(judgeWork(FULL_WEEK), [record]);
		expect(toStatutoryComplianceFinding(own)).toMatchObject({
			subjectKey: "shift:7",
			day: "2027-03-07",
		});
		// Not acknowledged: the week takes nothing from it.
		const [never] = coveredSundayHolidayFindings(judgeWork(FULL_WEEK), []);
		expect(onTakingWork(never, () => true)).toEqual([never]);
	});

	it("blocks what still takes the substitute day of work already done, where the exception is lost", () => {
		// Thursday, 4 March, is the holiday; Saturday is still planned.
		const week = [1, 2, 3, 4, 5].map((day) => shift(day, true));
		const judged = { start: "2027-03-06", endExclusive: "2027-03-07" };
		const lost = judgeWork([...week, shift(6)], judged, ["2027-03-04"]);
		const record = acknowledged({
			subjectKey: "shift:4",
			inputFingerprint: lost[0].finding.inputFingerprint,
		});
		expect(states(lost, [record])).toEqual([["shift:4", "stale", true]]);
		const done = judgeWork([...week, shift(6, true)], judged, ["2027-03-04"]);
		expect(states(done, [record])).toEqual([["shift:4", "stale", false]]);
		const onTheDay = { start: "2027-03-04", endExclusive: "2027-03-05" };
		expect(states(judgeWork([...week, shift(6)], onTheDay, ["2027-03-04"]), [])).toEqual([
			["shift:4", "none", false],
		]);
	});

	describe("of recorded work that belongs to another shift, or to none, since", () => {
		const THURSDAY = "2027-03-04";
		const planned = (id: string, from: string, to: string) => ({
			ref: `shift:${id}`,
			start: at(`${THURSDAY}T${from}`),
			end: at(`${THURSDAY}T${to}`),
		});
		const recorded = (
			id: string,
			from: string,
			to: string,
			plannedShift?: ReturnType<typeof planned>,
		) => ({
			...planned(id, from, to),
			ref: `work:${id}`,
			workMinutes: 60,
			recorded: true,
			plannedShift,
		});
		const rest = [1, 2, 3, 5].map((day) => shift(day, true));
		const judged = { start: THURSDAY, endExclusive: "2027-03-05" };
		const thursday = (...pieces: Parameters<typeof judgeWork>[0]) =>
			judgeWork([...rest, ...pieces], judged, [THURSDAY]);
		const x = planned("x", "09:00", "17:00");
		const acknowledgedOf = (
			[{ finding: given }]: ReturnType<typeof judgeWork>,
			acked: typeof x | null,
		) =>
			acknowledged({
				subjectKey: given.subjectKey,
				inputFingerprint: given.inputFingerprint,
				metadata: acked
					? { shift: { start: acked.start.toString(), end: acked.end.toString() } }
					: {},
			});
		const ofShift = acknowledgedOf(thursday({ ...x, workMinutes: 480, recorded: false }), x);
		const y = planned("y", "08:30", "16:30");

		it("covers the work of the shift it was given for", () => {
			const parts = (by?: typeof x) => [
				recorded("a", "09:00", "12:00", by),
				recorded("b", "13:00", "17:00", by),
			];
			expect(states(thursday(...parts()), [ofShift])).toEqual([
				["work:a", "current", false],
				["work:b", "current", false],
			]);
			expect(states(thursday(...parts(y)), [ofShift])).toEqual([["shift:y", "current", false]]);
			// Another time than it was given for.
			expect(states(thursday(recorded("a", "08:00", "12:00")), [ofShift])[0][1]).not.toBe(
				"current",
			);
			expect(states(thursday(recorded("a", "09:00", "18:00", y)), [ofShift])[0][1]).not.toBe(
				"current",
			);
		});

		it("covers work recorded without a shift that a shift was saved over", () => {
			const a = recorded("a", "09:00", "12:00");
			const ofWork = acknowledgedOf(thursday(a), null);
			expect(states(thursday({ ...a, plannedShift: y }), [ofWork])).toEqual([
				["shift:y", "current", false],
			]);
			const b = recorded("b", "13:00", "14:00", y);
			expect(states(thursday({ ...a, plannedShift: y }, b), [ofWork])).toEqual([
				["shift:y", "stale", false],
			]);
			// Its part stays protected.
			const lost = judgeWork(
				[...rest, { ...a, plannedShift: y }, b, shift(6)],
				{ start: "2027-03-06", endExclusive: "2027-03-07" },
				[THURSDAY],
			);
			expect(states(lost, [ofWork])).toEqual([["shift:y", "stale", true]]);
			expect(states(thursday({ ...a, end: at(`${THURSDAY}T13:00`) }), [ofWork])[0][1]).toBe(
				"stale",
			);
		});

		it("covers no planned work", () => {
			for (const ahead of [{}, { inProgress: true }]) {
				const other = { ...planned("z", "09:00", "17:00"), workMinutes: 480, recorded: false };
				expect(states(thursday({ ...other, ...ahead }), [ofShift])[0][1]).toBe("none");
			}
		});
	});
});
