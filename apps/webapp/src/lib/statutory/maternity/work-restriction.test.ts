import { Temporal } from "temporal-polyfill";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactStatutoryFinding } from "../redaction";
import { statutoryReviewDomainOf } from "../review-domains";
import { schedulingPeriodOf } from "./work-restriction";
import { nightWorkFindingsOf } from "./night-work";
import { toStatutoryComplianceFinding } from "../scheduling/evaluate";
import { statutoryPublicationRefusal } from "../scheduling/publication-block";
import { workBanFindingsOf } from "./work-ban";

const secret = vi.hoisted(() => ({ overridden: false, value: undefined as string | undefined }));
vi.mock("@/env", async (importOriginal) => {
	const { env } = await importOriginal<typeof import("@/env")>();
	return {
		env: new Proxy(env, {
			get: (target, name, receiver) =>
				name === "BETTER_AUTH_SECRET" && secret.overridden
					? secret.value
					: Reflect.get(target, name, receiver),
		}),
	};
});
afterEach(() => {
	secret.overridden = false;
});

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
		["muschg_evening_work", "no_evening_work", 0],
		["muschg_night_work", "no_night_work", 0],
		["muschg_sunday_holiday_work", "no_sunday_holiday_work", 0],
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

	const monthFinding = (month: string, overrides: Partial<typeof banFinding> = {}) => ({
		...banFinding,
		id: `muschg_monthly_average:employee-1:${month}:${month}-01`,
		kind: "muschg_monthly_average",
		severity: "warning" as const,
		subjectKey: month,
		periodStart: `${month}-01`,
		periodEnd: month === "2027-03" ? "2027-04-01" : "2027-05-01",
		legalReference: "§ 4 Abs. 1 Satz 4 MuSchG",
		summary: {
			tier: "exceeded" as const,
			used: { unit: "minutes" as const, value: 5999 },
			limit: { unit: "minutes" as const, value: 5314 },
		},
		blocksPublication: false,
		...overrides,
	});

	it("projects the monthly average without the contractual hours, a day or its month (#2118)", () => {
		const projected = toStatutoryComplianceFinding(monthFinding("2027-03"));
		expect(projected).toEqual({
			type: "statutory",
			employeeId: "employee-1",
			findingId: `work_restriction:monthly_average:employee-1:${projected.subjectKey}`,
			statutoryKind: "work_restriction",
			domain: "work_restriction",
			severity: "warning",
			subjectKey: expect.stringMatching(/^period:[\w-]{22}$/),
			legalReference: "",
			// The contractual hours are no planner's business: the limit has a name and no figure.
			summary: {},
			restriction: "monthly_average",
			acknowledgementStatus: null,
			blocksPublication: false,
		});
		expect(JSON.stringify(projected)).not.toMatch(/2027|5314|5999/);
	});

	it("tells two months and two employees apart by an identifier that stays the same (#2118)", () => {
		const idOf = (...args: Parameters<typeof monthFinding>) =>
			toStatutoryComplianceFinding(monthFinding(...args)).findingId;
		const march = idOf("2027-03");
		// The month's work changes, not what the finding is about.
		expect(idOf("2027-03", { inputFingerprint: "v1:other" })).toBe(march);
		expect(idOf("2027-04")).not.toBe(march);
		const subjectOf = (overrides: Partial<typeof banFinding>) =>
			toStatutoryComplianceFinding(monthFinding("2027-03", overrides)).subjectKey;
		const own = subjectOf({});
		expect(subjectOf({ employeeId: "employee-2" })).not.toBe(own);
		expect(subjectOf({ organizationId: "org-2" })).not.toBe(own);
	});

	it("keys the month's identifier with the server's secret, so no guess confirms it (#2118)", () => {
		const subject = () => toStatutoryComplianceFinding(monthFinding("2027-03")).subjectKey;
		const own = subject();
		secret.overridden = true;
		secret.value = "another-secret-value-with-at-least-32-characters";
		expect(subject()).not.toBe(own);
		secret.value = undefined;
		expect(subject).toThrow();
	});

	it("has no projection for a missing-hours review item (#2118)", () => {
		expect(() =>
			toStatutoryComplianceFinding({ ...banFinding, kind: "muschg_weekly_hours_missing" }),
		).toThrow();
	});

	describe("night work across a limits period's edge (#2119)", () => {
		const shown = (
			startsOn: string,
			endsOn: string,
			from: readonly [string, string],
			to: readonly [string, string],
		) =>
			JSON.stringify(
				nightWorkFindingsOf({
					organizationId: "org-1",
					employeeId: "employee-1",
					timezone: ZONE,
					periods: [{ id: "limits-1", startsOn, endsOn }],
					intervals: [
						{
							ref: "shift:a",
							start: at(...from),
							end: at(...to),
							workMinutes: 420,
							recorded: false,
						},
					],
					hoursOn: () => ({ startMinute: 1200, eveningEndMinute: 1320, endMinute: 360 }),
					judged: { start: "2027-03-01", endExclusive: "2027-04-01" },
				}).map((finding) => [toStatutoryComplianceFinding(finding), schedulingPeriodOf(finding)]),
			);

		it("shows the shift's own days, as fully inside the period", () => {
			const night = [
				["2027-03-04", "22:00"],
				["2027-03-05", "05:00"],
			] as const;
			const inside = shown("2027-03-01", "2027-03-31", ...night);
			expect(JSON.parse(inside)).toMatchObject([
				[{ day: "2027-03-04" }, { start: "2027-03-04", endExclusive: "2027-03-06" }],
			]);
			expect(shown("2027-03-05", "2027-03-31", ...night)).toBe(inside);
			expect(shown("2027-03-01", "2027-03-04", ...night)).toBe(inside);
		});

		it("shows them also for a shift that has night work on two of its days only inside", () => {
			const long = [
				["2027-03-04", "22:30"],
				["2027-03-05", "20:30"],
			] as const;
			const inside = shown("2027-03-01", "2027-03-31", ...long);
			expect(JSON.parse(inside)).toHaveLength(2);
			expect(shown("2027-03-05", "2027-03-31", ...long)).toBe(inside);
		});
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
