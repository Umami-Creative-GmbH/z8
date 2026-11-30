import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { redactStatutoryFinding } from "../redaction";
import { statutoryReviewDomainOf } from "../review-domains";
import { toStatutoryComplianceFinding } from "../scheduling/evaluate";
import { statutoryPublicationRefusal } from "../scheduling/publication-block";
import { workBanFindingsOf } from "./work-ban";

const ZONE = "Europe/Berlin";
const at = (date: string, time: string) =>
	Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(ZONE).toInstant();

const [banFinding] = workBanFindingsOf({
	organizationId: "org-1",
	employeeId: "employee-1",
	timezone: ZONE,
	bans: [{ id: "ban-1", banKind: "mandatory", startsOn: "2027-03-10", endsOn: "2027-03-20" }],
	intervals: [
		{
			subjectKey: "shift:a",
			start: at("2027-03-15", "08:00"),
			end: at("2027-03-15", "14:00"),
			planned: true,
		},
	],
	judged: { start: "2027-03-01", endExclusive: "2027-04-01" },
});

/** Anything in a payload that names the law, a rule, a record kind or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|mandatory|waivable|v1:[0-9a-f]{16}/i;

describe("the neutral work-restriction projection", () => {
	it("gives Scheduling only that a shift conflicts with a work restriction and the operative limit", () => {
		const projected = toStatutoryComplianceFinding(banFinding);
		expect(projected).toEqual({
			type: "statutory",
			employeeId: "employee-1",
			findingId: "work_restriction:no_work:employee-1:shift:a",
			statutoryKind: "work_restriction",
			domain: "work_restriction",
			severity: "critical",
			subjectKey: "shift:a",
			legalReference: "",
			summary: {
				limit: { unit: "minutes", value: 0 },
			},
			restriction: "no_work",
			day: "2027-03-15",
			acknowledgementStatus: null,
			blocksPublication: true,
		});
		expect(JSON.stringify(projected)).not.toMatch(REVEALING);
	});

	it.each([
		["muschg_daily_hours", "max_daily_hours", 510],
		["muschg_14_day_hours", "max_14_day_hours", 5400],
		["muschg_rest", "min_rest", 660],
	])("projects %s as the limit alone (#2117)", (kind, restriction, value) => {
		const projected = toStatutoryComplianceFinding({
			...banFinding,
			id: `${kind}:employee-1:shift:a:2027-03-15`,
			kind,
			legalReference: "§ 4 MuSchG",
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: 1234 },
				limit: { unit: "minutes", value },
			},
		});
		expect(projected).toMatchObject({
			findingId: `work_restriction:${restriction}:employee-1:shift:a:2027-03-15`,
			statutoryKind: "work_restriction",
			restriction,
			legalReference: "",
			summary: { limit: { unit: "minutes", value } },
			acknowledgementStatus: null,
		});
		expect(JSON.stringify(projected)).not.toMatch(REVEALING);
		expect(JSON.stringify(projected)).not.toContain("1234");
	});

	it("projects the monthly average without the contractual hours or a day (#2118)", () => {
		const projected = toStatutoryComplianceFinding({
			...banFinding,
			id: "muschg_monthly_average:employee-1:2027-03:2027-03-01",
			kind: "muschg_monthly_average",
			severity: "warning",
			subjectKey: "2027-03",
			periodStart: "2027-03-01",
			periodEnd: "2027-04-01",
			legalReference: "§ 4 Abs. 1 Satz 4 MuSchG",
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: 5999 },
				limit: { unit: "minutes", value: 5314 },
			},
			blocksPublication: false,
		});
		expect(projected).toEqual({
			type: "statutory",
			employeeId: "employee-1",
			findingId: "work_restriction:monthly_average:employee-1:2027-03:2027-03-01",
			statutoryKind: "work_restriction",
			domain: "work_restriction",
			severity: "warning",
			subjectKey: "2027-03",
			legalReference: "",
			// The contractual hours are no planner's business: the limit has a name and no figure.
			summary: {},
			restriction: "monthly_average",
			acknowledgementStatus: null,
			blocksPublication: false,
		});
	});

	it("has no projection for a missing-hours review item (#2118)", () => {
		expect(() =>
			toStatutoryComplianceFinding({ ...banFinding, kind: "muschg_weekly_hours_missing" }),
		).toThrow();
	});

	it("refuses publication without naming the law", () => {
		const refusal = statutoryPublicationRefusal([toStatutoryComplianceFinding(banFinding)]);
		expect(refusal).toMatch(/work restriction/);
		expect(refusal).not.toMatch(REVEALING);
		expect(refusal).not.toMatch(/JArbSchG|youth/i);
	});

	it("never hands the MuSchG detail to a restricted reader through the generic redaction", () => {
		expect(() => redactStatutoryFinding(banFinding, "restricted")).toThrow();
		expect(redactStatutoryFinding(banFinding, "full")).toBe(banFinding);
	});

	it("files the detail under the Maternity protection review domain for org admins", () => {
		expect(statutoryReviewDomainOf("maternity_protection")).toBe("maternity_protection");
	});
});
