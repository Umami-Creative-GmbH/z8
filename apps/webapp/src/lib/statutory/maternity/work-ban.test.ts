import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { Instant } from "@/lib/datetime/temporal-core";
import { type WorkBanInterval, workBanFindingsOf } from "./work-ban";

const ZONE = "Europe/Berlin";
const ORG = "org-1";
const EMPLOYEE = "employee-1";

const at = (date: string, time: string): Instant =>
	Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(ZONE).toInstant();

const planned = (subjectKey: string, start: Instant, end: Instant): WorkBanInterval => ({
	subjectKey,
	start,
	end,
	planned: true,
});

const BAN = {
	id: "ban-1",
	banKind: "mandatory" as const,
	startsOn: "2027-03-10",
	endsOn: "2027-03-20",
};

function judge(
	intervals: readonly WorkBanInterval[],
	window = { start: "2027-03-01", endExclusive: "2027-04-01" },
) {
	return workBanFindingsOf({
		organizationId: ORG,
		employeeId: EMPLOYEE,
		timezone: ZONE,
		bans: [BAN],
		intervals,
		judged: window,
	});
}

describe("work-ban findings", () => {
	it("blocks a planned shift inside a mandatory work-ban period, without acknowledgement", () => {
		const [finding, ...rest] = judge([
			planned("shift:a", at("2027-03-15", "08:00"), at("2027-03-15", "14:00")),
		]);
		expect(rest).toEqual([]);
		expect(finding).toMatchObject({
			id: "muschg_work_ban:employee-1:shift:a",
			organizationId: ORG,
			employeeId: EMPLOYEE,
			domain: "maternity_protection",
			kind: "muschg_work_ban",
			severity: "critical",
			subjectKey: "shift:a",
			periodStart: "2027-03-15",
			periodEnd: "2027-03-16",
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: 360 },
				limit: { unit: "minutes", value: 0 },
			},
			coveredMinutes: 360,
			acknowledgementKind: null,
			blocksPublication: true,
		});
		expect(finding.legalReference).toMatch(/MuSchG/);
		expect(finding.inputFingerprint).toMatch(/^v1:/);
	});

	it("leaves shifts outside the period alone and counts only the minutes inside it", () => {
		const findings = judge([
			planned("shift:before", at("2027-03-09", "08:00"), at("2027-03-09", "16:00")),
			// Cross-midnight into the first ban day: only 00:00–06:00 is inside.
			planned("shift:night-in", at("2027-03-09", "22:00"), at("2027-03-10", "06:00")),
			// Cross-midnight out of the last ban day: only 22:00–24:00 is inside.
			planned("shift:night-out", at("2027-03-20", "22:00"), at("2027-03-21", "06:00")),
			planned("shift:after", at("2027-03-21", "08:00"), at("2027-03-21", "16:00")),
		]);
		expect(findings.map((finding) => [finding.subjectKey, finding.coveredMinutes])).toEqual([
			["shift:night-in", 360],
			["shift:night-out", 120],
		]);
		expect(findings[0]).toMatchObject({ periodStart: "2027-03-09", periodEnd: "2027-03-11" });
	});

	it("counts the real minutes across a DST change", () => {
		const findings = workBanFindingsOf({
			organizationId: ORG,
			employeeId: EMPLOYEE,
			timezone: ZONE,
			bans: [{ ...BAN, startsOn: "2027-03-28", endsOn: "2027-03-28" }],
			// 28 March 2027 01:00–05:00 local: the clocks skip 02:00–03:00, so 3 hours of work.
			intervals: [planned("shift:dst", at("2027-03-28", "01:00"), at("2027-03-28", "05:00"))],
			judged: { start: "2027-03-01", endExclusive: "2027-04-01" },
		});
		expect(findings.map((finding) => finding.coveredMinutes)).toEqual([180]);
	});

	it("reports recorded work as a finding that does not block publication", () => {
		const [finding] = judge([
			{
				subjectKey: "work:w",
				start: at("2027-03-12", "09:00"),
				end: at("2027-03-12", "10:30"),
				planned: false,
			},
		]);
		expect(finding).toMatchObject({
			subjectKey: "work:w",
			coveredMinutes: 90,
			blocksPublication: false,
		});
	});

	it("reports only work touching the judged window", () => {
		const findings = judge(
			[
				planned("shift:in", at("2027-03-15", "08:00"), at("2027-03-15", "10:00")),
				planned("shift:out", at("2027-03-18", "08:00"), at("2027-03-18", "10:00")),
			],
			{ start: "2027-03-14", endExclusive: "2027-03-16" },
		);
		expect(findings.map((finding) => finding.subjectKey)).toEqual(["shift:in"]);
	});

	it("counts work in two overlapping periods once", () => {
		const findings = workBanFindingsOf({
			organizationId: ORG,
			employeeId: EMPLOYEE,
			timezone: ZONE,
			bans: [BAN, { ...BAN, id: "ban-2", startsOn: "2027-03-15", endsOn: "2027-03-25" }],
			intervals: [planned("shift:a", at("2027-03-15", "08:00"), at("2027-03-15", "14:00"))],
			judged: { start: "2027-03-01", endExclusive: "2027-04-01" },
		});
		expect(findings.map((finding) => finding.coveredMinutes)).toEqual([360]);
	});
});
