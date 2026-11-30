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
});
