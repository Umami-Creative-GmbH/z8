/**
 * #2128: the § 3 ArbZG working-time average against PostgreSQL. One critical, acknowledgeable
 * finding per employee and ISO week whose 24-week window averages above 8 hours per Werktag,
 * standard-scope employees only, in the review inbox under its own domain, never across
 * organizations.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Temporal } from "temporal-polyfill";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import type { FixtureEmployee } from "@/test/statutory-fixtures";
import { statutoryFixture } from "@/test/statutory-fixtures";
import { type OnCallOrganization, onCallFixture } from "../on-call/__tests__/on-call-fixture";
import { saveOrganizationStatutoryPreferences } from "../preferences";
import { loadStatutoryReviewInbox } from "../review-inbox";
import { acknowledgeArbzgWorkingTimeFinding, evaluateArbzgWorkingTime } from "./monitor";
import { listArbzgWorkingTimeReviewItems, listArbzgWorkingTimeReviews } from "./reviews";

/** Monday of ISO week 2026-W49, at noon in Berlin. */
const NOW = Temporal.Instant.from("2026-11-30T11:00:00Z");
/** ISO week 2026-W48; its 24-week window runs from 15 June to 29 November 2026. */
const W48 = "2026-11-23";
const W48_KEY = "2026-W48";

/** Every date from `from` to `through` (inclusive) whose ISO weekday is in `weekdays`. */
function datesOf(from: string, through: string, weekdays: readonly number[]): string[] {
	const dates: string[] = [];
	for (
		let day = Temporal.PlainDate.from(from);
		Temporal.PlainDate.compare(day, Temporal.PlainDate.from(through)) <= 0;
		day = day.add({ days: 1 })
	) {
		if (weekdays.includes(day.dayOfWeek)) dates.push(day.toString());
	}
	return dates;
}

const MON_FRI = [1, 2, 3, 4, 5];

describe("ArbZG working-time average monitor (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2128-average");
	const onCall = onCallFixture(admin, fx);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	async function employee(
		org: OnCallOrganization,
		key: string,
		options: {
			birthday?: string;
			arbzgScope?: "standard" | "executive_exempt";
			nightWorker?: boolean;
		} = {},
	): Promise<FixtureEmployee> {
		const who = await fx.employee(org, key, { birthday: options.birthday ?? "1990-01-01" });
		await onCall.regularTerms(org, who);
		if (options.nightWorker) {
			await admin.query(
				`UPDATE employee_employment_history SET arbzg_night_worker = true WHERE employee_id = $1`,
				[who.employeeId],
			);
		}
		if (options.arbzgScope === "executive_exempt") {
			await admin.query(
				`UPDATE employee_employment_history SET arbzg_scope = 'executive_exempt' WHERE employee_id = $1`,
				[who.employeeId],
			);
		}
		return who;
	}

	async function workOn(
		org: OnCallOrganization,
		who: FixtureEmployee,
		dates: readonly string[],
		startTime: string,
		endTime: string,
	) {
		for (const date of dates) await onCall.work(org, who, { date, startTime, endTime });
	}

	/** Ten-hour weekdays from 1 June through 29 November 2026. */
	const tenHourWeekdays = (org: OnCallOrganization, who: FixtureEmployee) =>
		workOn(org, who, datesOf("2026-06-01", "2026-11-29", MON_FRI), "07:00", "17:00");

	/**
	 * Ten-hour nights (21:00 to 07:00, seven hours of night time) starting Monday to Friday in the
	 * four weeks 2 to 29 November 2026: 12,000 minutes against 24 Werktage × 480 = 11,520.
	 */
	const tenHourNights = (org: OnCallOrganization, who: FixtureEmployee) =>
		workOn(org, who, datesOf("2026-11-02", "2026-11-27", MON_FRI), "21:00", "07:00");

	function w48Of(items: Awaited<ReturnType<typeof listArbzgWorkingTimeReviewItems>>, id: string) {
		return items.find(
			(item) => item.finding.employeeId === id && item.finding.subjectKey === W48_KEY,
		);
	}

	it("flags a week whose 24-week window averages above 8 hours per Werktag, listing the long days", async () => {
		const org = await onCall.organization("a");
		const long = await employee(org, "long");
		// An unworked public holiday is no Werktag; a week of vacation is neutral.
		const off = (date: string) =>
			date === "2026-10-05" || (date >= "2026-08-10" && date <= "2026-08-15");
		await workOn(
			org,
			long,
			datesOf("2026-06-01", "2026-11-29", MON_FRI).filter((date) => !off(date)),
			"07:00",
			"17:00",
		);
		await onCall.holiday(org, long, "2026-10-05");
		await onCall.absence(org, long, {
			type: "vacation",
			startDate: "2026-08-10",
			endDate: "2026-08-15",
		});

		const items = await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });

		// 24 weeks × 5 days, less 5 vacation days and the holiday: 114 ten-hour days.
		// 24 × 6 Werktage, less the vacation week's 6 and the holiday: 137.
		const item = w48Of(items, long.employeeId);
		expect(item?.employeeName).toBe("long");
		expect(item?.finding).toMatchObject({
			id: `arbzg_working_time_average:${long.employeeId}:${W48_KEY}`,
			organizationId: org.id,
			domain: "arbzg_working_time",
			kind: "arbzg_working_time_average",
			severity: "critical",
			subjectKey: W48_KEY,
			periodStart: "2026-06-15",
			periodEnd: "2026-11-30",
			acknowledgementKind: "arbzg_working_time_average_review",
			acknowledgement: { status: "none" },
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: 68_400 },
				limit: { unit: "minutes", value: 65_760 },
			},
			average: {
				rule: "standard",
				windowWeeks: 24,
				windowStart: "2026-06-15",
				windowEnd: "2026-11-29",
				workedMinutes: 68_400,
				eligibleDays: 137,
				averageDailyMinutes: 480,
				limitMinutes: 65_760,
			},
		});
		expect(item?.finding.average.daysAboveAverage).toHaveLength(114);
		expect(item?.finding.average.daysAboveAverage[0]).toEqual({
			date: "2026-06-15",
			workedMinutes: 600,
			excessMinutes: 120,
		});
	});

	it("leaves a compensated 60-hour week, exempt employees, minors and contractors without findings", async () => {
		const org = await onCall.organization("b");
		const compensated = await employee(org, "compensated");
		await workOn(org, compensated, datesOf("2026-06-01", "2026-11-15", MON_FRI), "08:00", "16:00");
		await workOn(
			org,
			compensated,
			datesOf("2026-11-16", "2026-11-21", [1, 2, 3, 4, 5, 6]),
			"07:00",
			"17:00",
		);
		const exempt = await employee(org, "exempt", { arbzgScope: "executive_exempt" });
		await tenHourWeekdays(org, exempt);
		const minor = await employee(org, "minor", { birthday: "2010-06-01" });
		await tenHourWeekdays(org, minor);
		const contractor = await fx.employee(org, "contractor");
		await fx.stint(contractor, "contractor", "2025-01-01T00:00:00Z");
		await tenHourWeekdays(org, contractor);

		const items = await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });

		expect(items).toEqual([]);
	});

	it("reports insufficient history until employment covers the whole window", async () => {
		const org = await onCall.organization("c");
		const recent = await employee(org, "recent");
		await onCall.employmentPeriod(org, recent, "2026-09-01T00:00:00Z");
		await workOn(org, recent, datesOf("2026-09-01", "2026-11-29", MON_FRI), "06:00", "18:00");

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [recent.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		expect(evaluation?.results).toEqual([
			{
				status: "insufficient_history",
				subjectKey: W48_KEY,
				rule: "standard",
				windowWeeks: 24,
				windowStart: "2026-06-15",
				windowEnd: "2026-11-29",
			},
		]);
		expect(evaluation?.findings).toEqual([]);
	});

	it("reports insufficient history for a rehire inside the window, but judges the week of a departure", async () => {
		const org = await onCall.organization("rehire");
		// Local midnight in Berlin: away from 7 September through 4 October; left after 26 November.
		const rehired = await employee(org, "rehired");
		await onCall.employmentPeriod(org, rehired, "2024-12-31T23:00:00Z", "2026-09-06T22:00:00Z");
		await onCall.employmentPeriod(org, rehired, "2026-10-04T22:00:00Z");
		const left = await employee(org, "left");
		await onCall.employmentPeriod(org, left, "2024-12-31T23:00:00Z", "2026-11-26T23:00:00Z");
		await tenHourWeekdays(org, left);
		const away = (date: string) => date >= "2026-09-07" && date <= "2026-10-04";
		await workOn(
			org,
			rehired,
			datesOf("2026-06-01", "2026-11-29", MON_FRI).filter((date) => !away(date)),
			"07:00",
			"17:00",
		);

		const evaluations = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [rehired.employeeId, left.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});
		const of = (id: string) => evaluations.find((evaluation) => evaluation.employeeId === id);

		expect(of(rehired.employeeId)?.results).toEqual([
			expect.objectContaining({ status: "insufficient_history", windowStart: "2026-06-15" }),
		]);
		expect(of(rehired.employeeId)?.findings).toEqual([]);
		// 24 × 6 Werktage, less the Friday and Saturday after the departure.
		expect(of(left.employeeId)?.results).toEqual([
			expect.objectContaining({ status: "judged", eligibleDays: 142, exceeded: true }),
		]);
	});

	it("counts a half day off without work as a Werktag and a full day off as neutral", async () => {
		const org = await onCall.organization("f");
		const halves = await employee(org, "halves");
		// 576 minutes on five weekdays is exactly 480 per Werktag.
		const off = (date: string) =>
			date === "2026-11-16" || date === "2026-11-17" || date === "2026-11-23";
		await workOn(
			org,
			halves,
			datesOf("2026-06-01", "2026-11-29", MON_FRI).filter((date) => !off(date)),
			"07:00",
			"16:36",
		);
		// An afternoon off on the 16th, the whole 17th; a single morning off on the 23rd.
		await onCall.absence(org, halves, {
			type: "vacation",
			startDate: "2026-11-16",
			startPeriod: "pm",
			endDate: "2026-11-17",
		});
		await onCall.absence(org, halves, {
			type: "vacation",
			startDate: "2026-11-23",
			startPeriod: "am",
			endDate: "2026-11-23",
			endPeriod: "am",
		});

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [halves.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		// 144 Werktage less the full-day 17th; the half days on the 16th and 23rd still count.
		expect(evaluation?.results).toEqual([
			expect.objectContaining({
				status: "judged",
				eligibleDays: 143,
				workedMinutes: 69_120 - 3 * 576,
				exceeded: false,
			}),
		]);
	});

	it("counts a morning and a separate afternoon off on one date as a full day off", async () => {
		const org = await onCall.organization("i");
		const halves = await employee(org, "halves");
		await workOn(
			org,
			halves,
			datesOf("2026-06-01", "2026-11-29", MON_FRI).filter((date) => date !== "2026-11-18"),
			"07:00",
			"16:36",
		);
		for (const half of ["am", "pm"] as const) {
			await onCall.absence(org, halves, {
				type: "vacation",
				startDate: "2026-11-18",
				startPeriod: half,
				endDate: "2026-11-18",
				endPeriod: half,
			});
		}

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [halves.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		expect(evaluation?.results).toEqual([
			expect.objectContaining({
				status: "judged",
				eligibleDays: 143,
				workedMinutes: 69_120 - 576,
			}),
		]);
	});

	it("isolates an unresolvable work record to its employee and still judges everyone else", async () => {
		const org = await onCall.organization("g");
		const broken = await employee(org, "broken");
		await tenHourWeekdays(org, broken);
		// 22:00–06:00 is 480 minutes, stored as 420: the payroll rule cannot split it across days.
		await onCall.work(org, broken, {
			date: "2026-11-28",
			startTime: "22:00",
			endTime: "06:00",
			durationMinutes: 420,
		});
		const long = await employee(org, "long");
		await tenHourWeekdays(org, long);

		const evaluations = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [broken.employeeId, long.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		const brokenEvaluation = evaluations.find((e) => e.employeeId === broken.employeeId);
		expect(brokenEvaluation).toEqual({
			employeeId: broken.employeeId,
			results: [
				{
					status: "unresolvable_records",
					subjectKey: W48_KEY,
					rule: "standard",
					windowWeeks: 24,
					windowStart: "2026-06-15",
					windowEnd: "2026-11-29",
				},
			],
			findings: [],
		});
		const longEvaluation = evaluations.find((e) => e.employeeId === long.employeeId);
		expect(longEvaluation?.findings.map((finding) => finding.subjectKey)).toEqual([W48_KEY]);

		const items = await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });
		expect(w48Of(items, long.employeeId)).toBeDefined();
		// Only the weeks whose window holds the 28 November record (W48, W49) stay unjudged.
		expect(
			items
				.filter((item) => item.finding.employeeId === broken.employeeId)
				.map((item) => item.finding.subjectKey),
		).not.toContain(W48_KEY);
		expect(
			items.some(
				(item) =>
					item.finding.employeeId === broken.employeeId && item.finding.subjectKey === "2026-W47",
			),
		).toBe(true);
	});

	it("names the employees and weeks whose records cannot be allocated, in their organization only", async () => {
		const org = await onCall.organization("j");
		const other = await onCall.organization("k");
		const broken = await employee(org, "broken");
		await tenHourWeekdays(org, broken);
		// W48 and the current W49 hold 28 November.
		const record = {
			date: "2026-11-28",
			startTime: "22:00",
			endTime: "06:00",
			durationMinutes: 420,
		};
		await onCall.work(org, broken, record);
		const long = await employee(org, "long");
		await tenHourWeekdays(org, long);
		const recent = await employee(org, "recent");
		await onCall.employmentPeriod(org, recent, "2026-09-01T00:00:00Z");
		await onCall.work(org, recent, record);
		const elsewhere = await employee(other, "elsewhere");
		await onCall.work(other, elsewhere, record);

		const reviews = await listArbzgWorkingTimeReviews(db, { organizationId: org.id, now: NOW });

		// Not the judged employee, nor the one whose history is insufficient anyway.
		expect(reviews.unjudged).toEqual([
			{ employeeId: broken.employeeId, employeeName: "broken", weeks: [W48_KEY, "2026-W49"] },
		]);
		expect(reviews.items).toEqual(
			await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
		);
		expect(w48Of(reviews.items, long.employeeId)).toBeDefined();
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: NOW,
			read: {},
		});
		expect(
			inbox.items.some(
				(item) => item.employeeId === broken.employeeId && item.subjectKey === W48_KEY,
			),
		).toBe(false);
	});

	it("judges a window whose unresolvable record lies on approved full-day absences", async () => {
		const org = await onCall.organization("l");
		const absent = await employee(org, "absent");
		await tenHourWeekdays(org, absent);
		await onCall.absence(org, absent, {
			type: "vacation",
			startDate: "2026-11-28",
			endDate: "2026-11-29",
		});
		await onCall.work(org, absent, {
			date: "2026-11-28",
			startTime: "22:00",
			endTime: "06:00",
			durationMinutes: 420,
		});

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [absent.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		// The vacation Saturday is no Werktag; the record on it adds nothing.
		expect(evaluation?.results).toEqual([
			expect.objectContaining({ status: "judged", workedMinutes: 72_000, eligibleDays: 143 }),
		]);
	});

	it("gives no allowance for a vacation day with a few logged minutes", async () => {
		const org = await onCall.organization("m");
		const logged = await employee(org, "logged");
		await onCall.absence(org, logged, {
			type: "vacation",
			startDate: "2026-11-18",
			endDate: "2026-11-18",
		});
		await onCall.work(org, logged, { date: "2026-11-18", startTime: "09:00", endTime: "09:05" });

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [logged.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		expect(evaluation?.results).toEqual([
			expect.objectContaining({ status: "judged", workedMinutes: 0, eligibleDays: 143 }),
		]);
	});

	it("leaves an unresolvable record unjudged only in the weeks whose window holds it", async () => {
		const org = await onCall.organization("h");
		const broken = await employee(org, "broken");
		await tenHourWeekdays(org, broken);
		// Inside the windows of W42–W47 (from 8 June on for W47), before W48's window (15 June).
		await onCall.work(org, broken, {
			date: "2026-06-10",
			startTime: "22:00",
			endTime: "06:00",
			durationMinutes: 420,
		});

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [broken.employeeId],
			weeks: { from: "2026-11-16", toExclusive: "2026-11-30" },
		});
		expect(evaluation?.results.map((result) => [result.subjectKey, result.status])).toEqual([
			["2026-W47", "unresolvable_records"],
			[W48_KEY, "judged"],
		]);

		// The inbox (eight weeks) and the acknowledgement's one-week read see the same finding.
		const items = await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });
		const listed = w48Of(items, broken.employeeId);
		const [single] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [broken.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});
		expect(listed?.finding.inputFingerprint).toBeDefined();
		expect(listed?.finding.inputFingerprint).toBe(single?.findings[0]?.inputFingerprint);
	});

	it("reports a window without Werktage but with Sunday work without a percentage of its zero limit", async () => {
		const org = await onCall.organization("h");
		const sundays = await employee(org, "sundays");
		// Parental leave to the window's last Saturday; four hours on the Sunday after it.
		await onCall.absence(org, sundays, {
			type: "parental",
			startDate: "2026-06-01",
			endDate: "2026-11-28",
		});
		await onCall.work(org, sundays, { date: "2026-11-29", startTime: "10:00", endTime: "14:00" });

		const [evaluation] = await evaluateArbzgWorkingTime(db, {
			organizationId: org.id,
			employeeIds: [sundays.employeeId],
			weeks: { from: W48, toExclusive: "2026-11-30" },
		});

		expect(evaluation?.results).toEqual([
			expect.objectContaining({ eligibleDays: 0, limitMinutes: 0, workedMinutes: 240 }),
		]);
		// No percentage of a zero limit: used and limit say it all.
		expect(evaluation?.findings[0]?.summary).toEqual({
			tier: "exceeded",
			used: { unit: "minutes", value: 240 },
			limit: { unit: "minutes", value: 0 },
		});
	});

	it("acknowledges a week, goes stale when its work changes, and shows in the inbox of its organization only", async () => {
		const org = await onCall.organization("d");
		const other = await onCall.organization("e");
		const adminUser = await fx.user("d-admin");
		const long = await employee(org, "long");
		await tenHourWeekdays(org, long);
		const elsewhere = await employee(other, "elsewhere");
		await tenHourWeekdays(other, elsewhere);

		const [before] = (
			await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW })
		).filter((item) => item.finding.subjectKey === W48_KEY);
		if (!before) throw new Error("expected the W48 finding");

		const record = await acknowledgeArbzgWorkingTimeFinding(db, {
			organizationId: org.id,
			actorUserId: adminUser.userId,
			now: NOW,
			target: { employeeId: long.employeeId, weekStart: W48 },
			expectedFingerprint: before.finding.inputFingerprint,
			evidence: { reason: "Seasonal peak agreed with the works council" },
		});
		expect(record).toMatchObject({
			kind: "arbzg_working_time_average_review",
			findingKind: "arbzg_working_time_average",
			subjectKey: W48_KEY,
			inputFingerprint: before.finding.inputFingerprint,
		});

		const acknowledged = await listArbzgWorkingTimeReviewItems(db, {
			organizationId: org.id,
			now: NOW,
		});
		expect(w48Of(acknowledged, long.employeeId)?.finding.acknowledgement?.status).toBe("current");

		let inbox = await loadStatutoryReviewInbox(db, { organizationId: org.id, now: NOW, read: {} });
		expect(inbox.items.filter((item) => item.subjectKey === W48_KEY)).toEqual([]);
		inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: NOW,
			read: { includeResolved: true },
		});
		expect(inbox.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reviewDomain: "arbzg_working_time",
					employeeId: long.employeeId,
					subjectKey: W48_KEY,
					severity: "critical",
					acknowledgementStatus: "current",
					acknowledgeable: true,
					listed: "review",
				}),
			]),
		);
		expect(inbox.items.some((item) => item.employeeId === elsewhere.employeeId)).toBe(false);

		// A Saturday worked in the window changes its inputs: the acknowledgement is stale.
		await onCall.work(org, long, { date: "2026-11-28", startTime: "09:00", endTime: "12:00" });
		const changed = await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });
		expect(w48Of(changed, long.employeeId)?.finding.acknowledgement?.status).toBe("stale");
		await expect(
			acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				now: NOW,
				target: { employeeId: long.employeeId, weekStart: W48 },
				expectedFingerprint: before.finding.inputFingerprint,
				evidence: { reason: "Seasonal peak agreed with the works council" },
			}),
		).rejects.toMatchObject({
			refusal: "statutory_finding_changed",
			field: "expectedInputFingerprint",
		});

		inbox = await loadStatutoryReviewInbox(db, { organizationId: org.id, now: NOW, read: {} });
		expect(inbox.domains).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ domain: "arbzg_working_time", status: "loaded" }),
			]),
		);
		const summary = inbox.domains.find((domain) => domain.domain === "arbzg_working_time");
		expect(summary?.staleAcknowledgements).toBeGreaterThanOrEqual(1);
		expect(summary?.critical).toBeGreaterThanOrEqual(1);
	});

	it("refuses a week that does not start on Monday before reading anything, and a week without the finding", async () => {
		const org = await onCall.organization("m");
		const adminUser = await fx.user("m-admin");
		const long = await employee(org, "long");
		await tenHourWeekdays(org, long);
		const request = {
			organizationId: org.id,
			actorUserId: adminUser.userId,
			now: NOW,
			expectedFingerprint: "v1:shown",
			evidence: { reason: "Seasonal peak agreed with the works council" },
		};
		const statements: string[] = [];
		const logged = drizzle({
			client: db.$client,
			schema: db._.fullSchema,
			logger: { logQuery: (query) => statements.push(query) },
		});

		// A Tuesday and a date that does not exist: refused before any query.
		for (const weekStart of ["2026-11-24", "2026-11-31"]) {
			await expect(
				acknowledgeArbzgWorkingTimeFinding(logged, {
					...request,
					target: { employeeId: long.employeeId, weekStart },
				}),
			).rejects.toMatchObject({ refusal: "statutory_invalid_subject", field: "weekStart" });
		}
		expect(statements).toEqual([]);
		// The window of a week before any recorded work is not exceeded.
		await expect(
			acknowledgeArbzgWorkingTimeFinding(logged, {
				...request,
				target: { employeeId: long.employeeId, weekStart: "2026-06-01" },
			}),
		).rejects.toMatchObject({ refusal: "statutory_finding_not_found", field: "weekStart" });
		// The logger sees the command's queries once the week is a Monday.
		expect(statements.length).toBeGreaterThan(0);
	});

	describe("night workers (§ 6 Abs. 2 ArbZG, #2129)", () => {
		it("judges a flagged night worker over four weeks, and an unflagged employee with the same nights over 24", async () => {
			const org = await onCall.organization("n");
			const nightWorker = await employee(org, "night", { nightWorker: true });
			await tenHourNights(org, nightWorker);
			const unflagged = await employee(org, "unflagged");
			await tenHourNights(org, unflagged);

			const items = await listArbzgWorkingTimeReviewItems(db, {
				organizationId: org.id,
				now: NOW,
			});

			expect(w48Of(items, nightWorker.employeeId)?.finding).toMatchObject({
				subjectKey: W48_KEY,
				periodStart: "2026-11-02",
				periodEnd: "2026-11-30",
				legalReference: "§ 3 Satz 2, § 6 Abs. 2 ArbZG",
				summary: {
					used: { unit: "minutes", value: 12_000 },
					limit: { unit: "minutes", value: 11_520 },
				},
				adminDetail: { facts: { rule: "night_worker", windowWeeks: 4 } },
				average: {
					rule: "night_worker",
					windowWeeks: 4,
					windowStart: "2026-11-02",
					windowEnd: "2026-11-29",
					workedMinutes: 12_000,
					eligibleDays: 24,
					limitMinutes: 11_520,
				},
			});
			expect(w48Of(items, unflagged.employeeId)).toBeUndefined();
		});

		it("falls back to the standard 24-week window, history requirement included, for a window without night work", async () => {
			const org = await onCall.organization("o");
			// Two hours of night time (21:00 to 01:00) is no night work.
			const twoHours = await employee(org, "two-hours", { nightWorker: true });
			await workOn(org, twoHours, datesOf("2026-06-01", "2026-11-29", MON_FRI), "15:00", "01:00");
			const recent = await employee(org, "recent", { nightWorker: true });
			await onCall.employmentPeriod(org, recent, "2026-09-01T00:00:00Z");
			await workOn(org, recent, datesOf("2026-09-01", "2026-11-29", MON_FRI), "07:00", "17:00");

			const evaluations = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [twoHours.employeeId, recent.employeeId],
				weeks: { from: W48, toExclusive: "2026-11-30" },
			});
			const of = (id: string) => evaluations.find((evaluation) => evaluation.employeeId === id);

			expect(of(twoHours.employeeId)?.results).toEqual([
				expect.objectContaining({
					status: "judged",
					rule: "standard",
					windowWeeks: 24,
					windowStart: "2026-06-15",
					exceeded: true,
				}),
			]);
			expect(of(twoHours.employeeId)?.findings[0]?.average).toMatchObject({
				rule: "standard",
				windowWeeks: 24,
			});
			expect(of(recent.employeeId)?.results).toEqual([
				{
					status: "insufficient_history",
					subjectKey: W48_KEY,
					rule: "standard",
					windowWeeks: 24,
					windowStart: "2026-06-15",
					windowEnd: "2026-11-29",
				},
			]);
		});

		it("makes an acknowledgement stale when the night-worker status is corrected, even when the rule stays standard", async () => {
			const org = await onCall.organization("r");
			const adminUser = await fx.user("r-admin");
			const day = await employee(org, "day");
			await tenHourWeekdays(org, day);
			const [before] = (
				await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW })
			).filter(
				(item) => item.finding.employeeId === day.employeeId && item.finding.subjectKey === W48_KEY,
			);
			if (!before) throw new Error("expected the W48 finding");
			await acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				now: NOW,
				target: { employeeId: day.employeeId, weekStart: W48 },
				expectedFingerprint: before.finding.inputFingerprint,
				evidence: { reason: "Seasonal peak agreed with the works council" },
			});

			// Confirmed a night worker afterwards: no night work, so the standard rule still judges
			// the week, but the acknowledgement documented other inputs.
			await admin.query(
				`UPDATE employee_employment_history SET arbzg_night_worker = true WHERE employee_id = $1`,
				[day.employeeId],
			);
			const after = w48Of(
				await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
				day.employeeId,
			);
			expect(after?.finding.average.rule).toBe("standard");
			expect(after?.finding.acknowledgement?.status).toBe("stale");
		});

		it("judges a night worker who leaves mid-week by the status on their last employee day", async () => {
			const org = await onCall.organization("d");
			const leaver = await employee(org, "leaver", { nightWorker: true });
			// Employed from 2025 until Thursday 26 November 2026: no contract on the closing Sunday.
			const period = await onCall.employmentPeriod(
				org,
				leaver,
				"2025-01-01T00:00:00Z",
				"2026-11-26T23:00:00Z",
			);
			await admin.query(
				`UPDATE employee_employment_history SET employment_period_id = $2, valid_until = '2026-11-27',
					valid_until_date = '2026-11-27'
				 WHERE employee_id = $1`,
				[leaver.employeeId, period],
			);
			await workOn(org, leaver, datesOf("2026-11-02", "2026-11-25", MON_FRI), "21:00", "07:00");

			const [evaluation] = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [leaver.employeeId],
				weeks: { from: W48, toExclusive: "2026-11-30" },
			});

			expect(evaluation?.results).toEqual([
				expect.objectContaining({
					status: "judged",
					subjectKey: W48_KEY,
					rule: "night_worker",
					windowWeeks: 4,
					windowStart: "2026-11-02",
				}),
			]);
		});

		it("applies the night-worker status in effect on the window's closing Sunday, per organization", async () => {
			const org = await onCall.organization("p");
			const other = await onCall.organization("q");
			const who = await employee(org, "dated");
			await tenHourNights(org, who);
			// Confirmed a night worker from Sunday 29 November 2026 on.
			await admin.query(
				`UPDATE employee_employment_history SET valid_until = '2026-11-29', valid_until_date = '2026-11-29'
				 WHERE employee_id = $1`,
				[who.employeeId],
			);
			await admin.query(
				`INSERT INTO employee_employment_history (
					employee_id, organization_id, valid_from, valid_from_date, contract_type,
					weekly_contract_minutes, schedule_source, arbzg_night_worker, review_state, created_by,
					updated_at
				 ) VALUES ($1, $2, '2026-11-29', '2026-11-29', 'fixed', 2400, 'published_shifts', true,
					'confirmed', $3, now())`,
				[who.employeeId, org.id, org.plannerUserId],
			);
			// Another organization's employee with the same nights is never flagged by it.
			const elsewhere = await employee(other, "elsewhere");
			await tenHourNights(other, elsewhere);

			const [evaluation] = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [who.employeeId],
				weeks: { from: "2026-11-16", toExclusive: "2026-11-30" },
			});

			expect(
				evaluation?.results.map((result) => [result.subjectKey, result.rule, result.windowWeeks]),
			).toEqual([
				["2026-W47", "standard", 24],
				["2026-W48", "night_worker", 4],
			]);
			expect(evaluation?.findings.map((finding) => finding.subjectKey)).toEqual([W48_KEY]);
			// The other organization cannot evaluate this employee, and its own stays standard.
			expect(
				await evaluateArbzgWorkingTime(db, {
					organizationId: other.id,
					employeeIds: [who.employeeId],
					weeks: { from: W48, toExclusive: "2026-11-30" },
				}),
			).toEqual([expect.objectContaining({ results: [], findings: [] })]);
			const otherItems = await listArbzgWorkingTimeReviewItems(db, {
				organizationId: other.id,
				now: NOW,
			});
			expect(w48Of(otherItems, elsewhere.employeeId)).toBeUndefined();
		});
	});

	describe("§ 7 ArbZG averaging deviation (#2130)", () => {
		const METALL = "MTV Metall NRW, § 3 Nr. 2";

		async function deviate(
			org: OnCallOrganization,
			deviation: { standardWindowWeeks: number; nightWorkerWindowWeeks: number } | null,
			agreementReference = METALL,
		) {
			const adminUser = await fx.user(`${org.id}-deviation-admin`);
			await saveOrganizationStatutoryPreferences(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				warningThresholdPercent: 80,
				criticalThresholdPercent: 95,
				blockJarbschgShiftPublish: false,
				applyJarbschgToMinorContractors: false,
				workingStudentDaytimeStartMinute: 360,
				workingStudentDaytimeEndMinute: 1080,
				arbzgDeviation: deviation && { ...deviation, agreementReference },
			});
		}

		/** Ten-hour days Monday to Friday, 2 to 27 November 2026 only, after 20 weeks of eight. */
		async function shortPeak(org: OnCallOrganization, who: FixtureEmployee) {
			await workOn(org, who, datesOf("2026-06-01", "2026-11-01", MON_FRI), "07:00", "15:00");
			await workOn(org, who, datesOf("2026-11-02", "2026-11-27", MON_FRI), "07:00", "17:00");
		}

		it("judges the standard rule over the agreed weeks and names the agreement in the finding", async () => {
			const org = await onCall.organization("s7");
			const other = await onCall.organization("s7-other");
			const peak = await employee(org, "peak");
			await shortPeak(org, peak);
			const elsewhere = await employee(other, "elsewhere");
			await shortPeak(other, elsewhere);
			// Without a deviation the 24-week window absorbs the four long weeks.
			expect(
				w48Of(
					await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
					peak.employeeId,
				),
			).toBeUndefined();

			await deviate(org, { standardWindowWeeks: 4, nightWorkerWindowWeeks: 2 });
			const items = await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });

			expect(w48Of(items, peak.employeeId)?.finding).toMatchObject({
				periodStart: "2026-11-02",
				periodEnd: "2026-11-30",
				legalReference: "§ 3 Satz 2, § 7 ArbZG",
				summary: {
					used: { unit: "minutes", value: 12_000 },
					limit: { unit: "minutes", value: 11_520 },
				},
				adminDetail: {
					facts: { rule: "standard", windowWeeks: 4, agreementReference: METALL },
				},
				average: {
					rule: "standard",
					windowWeeks: 4,
					windowStart: "2026-11-02",
					deviation: {
						agreementReference: METALL,
						standardWindowWeeks: 4,
						nightWorkerWindowWeeks: 2,
					},
				},
			});
			// Another organization's preference never reaches this one.
			const otherItems = await listArbzgWorkingTimeReviewItems(db, {
				organizationId: other.id,
				now: NOW,
			});
			expect(w48Of(otherItems, elsewhere.employeeId)).toBeUndefined();
		});

		it("judges night workers over the agreed night-worker weeks, and the fallback over the agreed standard weeks", async () => {
			const org = await onCall.organization("s7n");
			const nightWorker = await employee(org, "night", { nightWorker: true });
			await tenHourNights(org, nightWorker);
			const dayWorker = await employee(org, "day-flagged", { nightWorker: true });
			await shortPeak(org, dayWorker);
			await deviate(org, { standardWindowWeeks: 4, nightWorkerWindowWeeks: 2 });

			const evaluations = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [nightWorker.employeeId, dayWorker.employeeId],
				weeks: { from: W48, toExclusive: "2026-11-30" },
			});
			const of = (id: string) => evaluations.find((evaluation) => evaluation.employeeId === id);

			expect(of(nightWorker.employeeId)?.findings[0]).toMatchObject({
				periodStart: "2026-11-16",
				legalReference: "§ 3 Satz 2, § 6 Abs. 2, § 7 ArbZG",
				average: {
					rule: "night_worker",
					windowWeeks: 2,
					windowStart: "2026-11-16",
					deviation: { agreementReference: METALL },
				},
			});
			// A flagged night worker without night work falls back to the agreed standard window.
			expect(of(dayWorker.employeeId)?.findings[0]?.average).toMatchObject({
				rule: "standard",
				windowWeeks: 4,
				windowStart: "2026-11-02",
				deviation: { agreementReference: METALL },
			});
		});

		it("lengthens the windows too, history requirement included", async () => {
			const org = await onCall.organization("s7l");
			const long = await employee(org, "long");
			await tenHourWeekdays(org, long);
			const recent = await employee(org, "recent");
			await onCall.employmentPeriod(org, recent, "2026-09-01T00:00:00Z");
			await deviate(org, { standardWindowWeeks: 26, nightWorkerWindowWeeks: 8 });

			const evaluations = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [long.employeeId, recent.employeeId],
				weeks: { from: W48, toExclusive: "2026-11-30" },
			});
			const of = (id: string) => evaluations.find((evaluation) => evaluation.employeeId === id);

			expect(of(long.employeeId)?.results).toEqual([
				expect.objectContaining({
					status: "judged",
					rule: "standard",
					windowWeeks: 26,
					windowStart: "2026-06-01",
				}),
			]);
			expect(of(recent.employeeId)?.results).toEqual([
				expect.objectContaining({ status: "insufficient_history", windowWeeks: 26 }),
			]);
		});

		it("shows and acknowledges the same finding of a window longer than 24 weeks", async () => {
			const org = await onCall.organization("s7w");
			const adminUser = await fx.user("s7w-admin");
			const long = await employee(org, "long");
			// Exactly 480 minutes per Werktag over the last 24 weeks (576 on five weekdays); only the
			// two ten-hour weeks before them, 1 to 14 June, exceed the average over 26.
			await workOn(org, long, datesOf("2026-06-01", "2026-06-14", MON_FRI), "07:00", "17:00");
			await workOn(org, long, datesOf("2026-06-15", "2026-11-29", MON_FRI), "07:00", "16:36");
			const listed = async () =>
				w48Of(
					await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
					long.employeeId,
				)?.finding;
			expect(await listed()).toBeUndefined();

			await deviate(org, { standardWindowWeeks: 26, nightWorkerWindowWeeks: 8 });

			const finding = await listed();
			if (!finding) throw new Error("expected the W48 finding");
			expect(finding).toMatchObject({
				periodStart: "2026-06-01",
				periodEnd: "2026-11-30",
				average: {
					rule: "standard",
					windowWeeks: 26,
					windowStart: "2026-06-01",
					workedMinutes: 75_120,
					eligibleDays: 156,
					limitMinutes: 74_880,
				},
			});
			const inboxItem = async (includeResolved: boolean) =>
				(
					await loadStatutoryReviewInbox(db, {
						organizationId: org.id,
						now: NOW,
						read: { includeResolved },
					})
				).items.find(
					(item) =>
						item.reviewDomain === "arbzg_working_time" &&
						item.employeeId === long.employeeId &&
						item.subjectKey === W48_KEY,
				);
			expect(await inboxItem(false)).toMatchObject({
				acknowledgementStatus: "none",
				periodStart: "2026-06-01",
			});

			// The inbox reads eight weeks, the acknowledgement one: both load the whole window.
			const record = await acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				now: NOW,
				target: { employeeId: long.employeeId, weekStart: W48 },
				expectedFingerprint: finding.inputFingerprint,
				evidence: { reason: "Reviewed under the agreement" },
			});

			expect(record.inputFingerprint).toBe(finding.inputFingerprint);
			expect((await listed())?.acknowledgement?.status).toBe("current");
			expect(await inboxItem(false)).toBeUndefined();
			expect(await inboxItem(true)).toMatchObject({ acknowledgementStatus: "current" });
		});

		it("judges a flagged night worker over an agreed window longer than four weeks", async () => {
			const org = await onCall.organization("s7e");
			const nightWorker = await employee(org, "night", { nightWorker: true });
			const unflagged = await employee(org, "unflagged");
			// Ten-hour nights in the first four of the eight agreed weeks, exactly 480 minutes per
			// Werktag in the last four: the statutory four weeks are not exceeded.
			for (const who of [nightWorker, unflagged]) {
				await workOn(org, who, datesOf("2026-10-05", "2026-10-30", MON_FRI), "21:00", "07:00");
				await workOn(org, who, datesOf("2026-11-02", "2026-11-27", MON_FRI), "21:00", "06:36");
			}
			const list = () => listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW });
			expect(w48Of(await list(), nightWorker.employeeId)).toBeUndefined();

			await deviate(org, { standardWindowWeeks: 26, nightWorkerWindowWeeks: 8 });

			const items = await list();
			expect(w48Of(items, nightWorker.employeeId)?.finding).toMatchObject({
				periodStart: "2026-10-05",
				periodEnd: "2026-11-30",
				legalReference: "§ 3 Satz 2, § 6 Abs. 2, § 7 ArbZG",
				adminDetail: {
					facts: { rule: "night_worker", windowWeeks: 8, agreementReference: METALL },
				},
				average: {
					rule: "night_worker",
					windowWeeks: 8,
					windowStart: "2026-10-05",
					workedMinutes: 23_520,
					eligibleDays: 48,
					limitMinutes: 23_040,
				},
			});
			expect(w48Of(items, unflagged.employeeId)).toBeUndefined();
		});

		it("loads the whole night-worker window when it is longer than the standard one", async () => {
			const org = await onCall.organization("s7h");
			const adminUser = await fx.user("s7h-admin");
			const nightWorker = await employee(org, "night", { nightWorker: true });
			// Ten-hour nights only before the four standard weeks, exactly 480 minutes per Werktag
			// within them: only the whole twelve weeks are exceeded.
			await workOn(
				org,
				nightWorker,
				datesOf("2026-09-07", "2026-10-30", MON_FRI),
				"21:00",
				"07:00",
			);
			await workOn(
				org,
				nightWorker,
				datesOf("2026-11-02", "2026-11-27", MON_FRI),
				"21:00",
				"06:36",
			);
			await deviate(org, { standardWindowWeeks: 4, nightWorkerWindowWeeks: 12 });

			// One judged week: nothing but the longest window sets how far back it reads.
			const [evaluation] = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [nightWorker.employeeId],
				weeks: { from: W48, toExclusive: "2026-11-30" },
			});

			const finding = evaluation?.findings[0];
			expect(finding?.average).toMatchObject({
				rule: "night_worker",
				windowWeeks: 12,
				windowStart: "2026-09-07",
				workedMinutes: 35_520,
				eligibleDays: 72,
				limitMinutes: 34_560,
			});
			const listed = w48Of(
				await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
				nightWorker.employeeId,
			);
			if (!listed) throw new Error("expected the W48 finding");
			expect(listed.finding.inputFingerprint).toBe(finding?.inputFingerprint);
			await expect(
				acknowledgeArbzgWorkingTimeFinding(db, {
					organizationId: org.id,
					actorUserId: adminUser.userId,
					now: NOW,
					target: { employeeId: nightWorker.employeeId, weekStart: W48 },
					expectedFingerprint: listed.finding.inputFingerprint,
					evidence: { reason: "Reviewed under the agreement" },
				}),
			).resolves.toMatchObject({ subjectKey: W48_KEY });
		});

		it("makes acknowledgements stale when the deviation changes, even only its agreement reference", async () => {
			const org = await onCall.organization("s7a");
			const adminUser = await fx.user("s7a-admin");
			const long = await employee(org, "long");
			await tenHourWeekdays(org, long);
			const before = w48Of(
				await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
				long.employeeId,
			);
			if (!before) throw new Error("expected the W48 finding");
			expect(before.finding.average.deviation).toBeNull();
			await acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				now: NOW,
				target: { employeeId: long.employeeId, weekStart: W48 },
				expectedFingerprint: before.finding.inputFingerprint,
				evidence: { reason: "Seasonal peak agreed with the works council" },
			});

			// Recording an agreement with the statutory lengths still changes the judged inputs.
			await deviate(org, { standardWindowWeeks: 24, nightWorkerWindowWeeks: 4 });
			const recorded = w48Of(
				await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
				long.employeeId,
			);
			expect(recorded?.finding.acknowledgement?.status).toBe("stale");
			if (!recorded) throw new Error("expected the W48 finding");
			await acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				now: NOW,
				target: { employeeId: long.employeeId, weekStart: W48 },
				expectedFingerprint: recorded.finding.inputFingerprint,
				evidence: { reason: "Reviewed under the agreement" },
			});
			expect(
				w48Of(
					await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
					long.employeeId,
				)?.finding.acknowledgement?.status,
			).toBe("current");

			await deviate(
				org,
				{ standardWindowWeeks: 24, nightWorkerWindowWeeks: 4 },
				"MTV Metall NRW, § 3 Nr. 3",
			);
			const renamed = w48Of(
				await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
				long.employeeId,
			);
			expect(renamed?.finding.acknowledgement?.status).toBe("stale");
			// An admin who saw the earlier figures cannot acknowledge the new ones.
			await expect(
				acknowledgeArbzgWorkingTimeFinding(db, {
					organizationId: org.id,
					actorUserId: adminUser.userId,
					now: NOW,
					target: { employeeId: long.employeeId, weekStart: W48 },
					expectedFingerprint: recorded.finding.inputFingerprint,
					evidence: { reason: "Reviewed again" },
				}),
			).rejects.toMatchObject({
				refusal: "statutory_finding_changed",
				field: "expectedInputFingerprint",
			});
		});

		it("makes an acknowledgement stale when an agreement with the statutory lengths is removed", async () => {
			const org = await onCall.organization("s7r");
			const adminUser = await fx.user("s7r-admin");
			const long = await employee(org, "long");
			await tenHourWeekdays(org, long);
			await deviate(org, { standardWindowWeeks: 24, nightWorkerWindowWeeks: 4 });
			const w48 = async () =>
				w48Of(
					await listArbzgWorkingTimeReviewItems(db, { organizationId: org.id, now: NOW }),
					long.employeeId,
				);
			const agreed = await w48();
			if (!agreed) throw new Error("expected the W48 finding");
			await acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId: org.id,
				actorUserId: adminUser.userId,
				now: NOW,
				target: { employeeId: long.employeeId, weekStart: W48 },
				expectedFingerprint: agreed.finding.inputFingerprint,
				evidence: { reason: "Reviewed under the agreement" },
			});
			expect((await w48())?.finding.acknowledgement?.status).toBe("current");

			await deviate(org, null);

			const removed = await w48();
			expect(removed?.finding.average).toMatchObject({ windowWeeks: 24, deviation: null });
			expect(removed?.finding.acknowledgement?.status).toBe("stale");
		});
	});
});
