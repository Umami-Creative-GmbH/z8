/**
 * #1992: the § 12 TzBfG on-call monitor against real PostgreSQL: 4-full-day call-in notice,
 * weekly call-off bands, the 3-hour minimum call and short-notice acknowledgements.
 */
import { Temporal } from "temporal-polyfill";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";
import { statutoryAcknowledgementSubjectOf } from "../acknowledgements";
import { acknowledgeOnCallShortNotice } from "./acknowledge";
import { evaluateOnCallFindings } from "./monitor";
import { localInstant, onCallFixture } from "./__tests__/on-call-fixture";
import { listOnCallReviewItems, loadOnCallEmployeeStatus } from "./views";

describe("§ 12 TzBfG on-call monitor (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t1992-monitor");
	const onCall = onCallFixture(admin, fx);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	async function onCallWorker(
		kind: "unspecified" | "minimum" | "maximum" | "exact" = "unspecified",
	) {
		const org = await onCall.organization("a");
		const worker = await fx.employee(org, "worker", { contractType: "hourly" });
		await onCall.onCallTerms(org, worker, { kind, weeklyMinutes: 600 });
		return { org, worker };
	}

	describe("4-full-day call-in notice (§ 12 Abs. 3 TzBfG)", () => {
		// Saturday 2026-03-07: Monday's notice leaves Tue–Fri (4 full days), Tuesday's leaves 3.
		it("passes a call published on Monday for Saturday and warns one published on Tuesday", async () => {
			const { org, worker } = await onCallWorker();
			const onTime = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-07",
				startTime: "09:00",
				endTime: "13:00",
				publishedAt: localInstant("2026-03-02", "23:59", org.timezone),
			});
			const late = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-07",
				startTime: "14:00",
				endTime: "18:00",
				publishedAt: localInstant("2026-03-03", "00:01", org.timezone),
			});

			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-07", endExclusive: "2026-03-08" },
				employeeIds: [worker.employeeId],
				now: Temporal.Instant.from("2026-03-04T12:00:00Z"),
			});

			const notice = findings.filter((f) => f.kind === "on_call_short_notice");
			expect(notice.map((f) => f.subjectKey)).toEqual([`shift:${late}`]);
			expect(notice[0]).toMatchObject({
				domain: "on_call",
				severity: "warning",
				legalReference: "§ 12 Abs. 3 TzBfG",
				acknowledgementKind: "on_call_short_notice_agreement",
				summary: { used: { unit: "days", value: 3 }, limit: { unit: "days", value: 4 } },
				adminDetail: null,
			});
			expect(findings.some((f) => f.subjectKey === `shift:${onTime}`)).toBe(false);
		});

		it.each([
			// Spring forward: Sunday 2026-03-29 has 23 hours and is still one full day.
			{
				shiftDate: "2026-03-30",
				onTime: "2026-03-25T22:30:00Z", // Wed 23:30 CET → Thu–Sun
				late: "2026-03-25T23:30:00Z", // Thu 00:30 CET (still Wednesday in UTC) → Fri–Sun
			},
			// Fall back: Sunday 2026-10-25 has 25 hours.
			{
				shiftDate: "2026-10-26",
				onTime: "2026-10-21T21:30:00Z", // Wed 23:30 CEST → Thu–Sun
				late: "2026-10-21T22:30:00Z", // Thu 00:30 CEST → Fri–Sun
			},
		])("counts organization-local calendar days across DST ($shiftDate)", async (input) => {
			const { org, worker } = await onCallWorker();
			const onTime = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: input.shiftDate,
				startTime: "08:00",
				endTime: "12:00",
				publishedAt: Temporal.Instant.from(input.onTime),
			});
			const late = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: input.shiftDate,
				startTime: "13:00",
				endTime: "17:00",
				publishedAt: Temporal.Instant.from(input.late),
			});

			const notice = (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: {
						start: input.shiftDate,
						endExclusive: Temporal.PlainDate.from(input.shiftDate).add({ days: 1 }).toString(),
					},
					employeeIds: [worker.employeeId],
					now: Temporal.Instant.from("2026-12-01T00:00:00Z"),
				})
			).filter((f) => f.kind === "on_call_short_notice");

			expect(notice.map((f) => [f.subjectKey, f.summary.used?.value])).toEqual([
				[`shift:${late}`, 3],
			]);
			expect(notice.some((f) => f.subjectKey === `shift:${onTime}`)).toBe(false);
		});

		it("announces a draft when it is published, and a moved shift when it moved", async () => {
			const { org, worker } = await onCallWorker();
			const draft = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-07",
				startTime: "09:00",
				endTime: "13:00",
				status: "draft",
			});
			// Published well ahead on 2026-02-20, then moved on Thursday 2026-03-05.
			const moved = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-07",
				startTime: "14:00",
				endTime: "18:00",
				publishedAt: Temporal.Instant.from("2026-02-20T09:00:00Z"),
				assignmentChangedAt: Temporal.Instant.from("2026-03-05T09:00:00Z"),
			});
			const evaluate = (now: string) =>
				evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: { start: "2026-03-07", endExclusive: "2026-03-08" },
					employeeIds: [worker.employeeId],
					now: Temporal.Instant.from(now),
				}).then((findings) =>
					findings
						.filter((f) => f.kind === "on_call_short_notice")
						.map((f) => [f.subjectKey, f.summary.used?.value]),
				);

			// Publishing the draft on Monday gives 4 full days; on Wednesday only 2.
			expect(await evaluate("2026-03-02T10:00:00Z")).toEqual([[`shift:${moved}`, 1]]);
			expect(await evaluate("2026-03-04T10:00:00Z")).toEqual([
				[`shift:${draft}`, 2],
				[`shift:${moved}`, 1],
			]);
		});

		it("ignores employees who are not on call that day", async () => {
			const org = await onCall.organization("a");
			const regular = await fx.employee(org, "regular");
			await onCall.regularTerms(org, regular);
			const later = await fx.employee(org, "later");
			await onCall.onCallTerms(org, later, { kind: "unspecified", from: "2026-03-08" });
			for (const who of [regular, later]) {
				await onCall.shift(org, {
					employeeId: who.employeeId,
					date: "2026-03-07",
					startTime: "09:00",
					endTime: "10:00",
					publishedAt: Temporal.Instant.from("2026-03-06T09:00:00Z"),
				});
			}

			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-07", endExclusive: "2026-03-08" },
				now: Temporal.Instant.from("2026-03-06T10:00:00Z"),
			});

			expect(findings.filter((f) => f.employeeId === regular.employeeId)).toEqual([]);
			expect(findings.filter((f) => f.periodStart === "2026-03-07")).toEqual([]);
		});
	});

	describe("minimum call (§ 12 Abs. 1 Satz 4 TzBfG)", () => {
		it("flags shifts and finished work days shorter than 3 hours or the agreed call", async () => {
			const org = await onCall.organization("a");
			const statutory = await fx.employee(org, "statutory");
			await onCall.onCallTerms(org, statutory, { kind: "unspecified" });
			const agreed = await fx.employee(org, "agreed");
			await onCall.onCallTerms(org, agreed, {
				kind: "exact",
				weeklyMinutes: 600,
				dailyMinutes: 240,
			});
			const shift = (who: { employeeId: string }, startTime: string, endTime: string) =>
				onCall.shift(org, {
					employeeId: who.employeeId,
					date: "2026-03-12",
					startTime,
					endTime,
					publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
				});
			const twoHours59 = await shift(statutory, "09:00", "11:59");
			await shift(statutory, "13:00", "16:00");
			const threeHours = await shift(agreed, "09:00", "12:00");
			// More than a break later: a call of its own.
			await shift(agreed, "13:30", "17:30");
			await onCall.work(org, statutory, {
				date: "2026-03-10",
				startTime: "09:00",
				endTime: "11:00",
			});
			await onCall.work(org, statutory, {
				date: "2026-03-11",
				startTime: "09:00",
				endTime: "12:00",
			});
			await onCall.work(org, agreed, { date: "2026-03-10", startTime: "22:00", endTime: "01:00" });

			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-09", endExclusive: "2026-03-16" },
				now: Temporal.Instant.from("2026-03-11T23:30:00Z"),
			});
			const short = findings
				.filter((f) => f.kind === "on_call_short_call" || f.kind === "on_call_short_work_call")
				.map((f) => [f.employeeId, f.subjectKey, f.summary.used?.value, f.summary.limit?.value])
				.toSorted((a, b) => String(a).localeCompare(String(b)));

			expect(short).toEqual(
				[
					[statutory.employeeId, `shift:${twoHours59}`, 179, 180],
					[statutory.employeeId, "work:2026-03-10T09:00", 120, 180],
					[agreed.employeeId, `shift:${threeHours}`, 180, 240],
					[agreed.employeeId, "work:2026-03-10T22:00", 180, 240],
				].toSorted((a, b) => String(a).localeCompare(String(b))),
			);
			expect(findings.find((f) => f.kind === "on_call_short_call")?.legalReference).toBe(
				"§ 12 Abs. 1 Satz 4 TzBfG",
			);
		});

		it("judges each call separately: two short calls on one day are two violations", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			// Two calls on Tuesday, 6 hours apart: 4 h worked that day, but each call is 2 h.
			await onCall.work(org, worker, { date: "2026-03-10", startTime: "08:00", endTime: "10:00" });
			await onCall.work(org, worker, { date: "2026-03-10", startTime: "16:00", endTime: "18:00" });
			// Wednesday: unplanned work, 1.5 h, an hour off, 1.5 h: two calls of 90 minutes.
			await onCall.work(org, worker, { date: "2026-03-11", startTime: "08:00", endTime: "09:30" });
			await onCall.work(org, worker, { date: "2026-03-11", startTime: "10:30", endTime: "12:00" });
			// Friday: unplanned work periods that touch are one 3-hour call.
			await onCall.work(org, worker, { date: "2026-03-13", startTime: "08:00", endTime: "09:30" });
			await onCall.work(org, worker, { date: "2026-03-13", startTime: "09:30", endTime: "11:00" });
			// Thursday: one planned call, worked with a long break inside the shift.
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-12",
				startTime: "08:00",
				endTime: "17:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});
			await onCall.work(org, worker, { date: "2026-03-12", startTime: "08:00", endTime: "10:00" });
			await onCall.work(org, worker, { date: "2026-03-12", startTime: "12:00", endTime: "13:30" });

			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-09", endExclusive: "2026-03-16" },
				employeeIds: [worker.employeeId],
				now: Temporal.Instant.from("2026-03-14T12:00:00Z"),
			});

			expect(
				findings
					.filter((f) => f.kind === "on_call_short_work_call")
					.map((f) => [f.subjectKey, f.periodStart, f.summary.used?.value])
					.toSorted((a, b) => String(a).localeCompare(String(b))),
			).toEqual([
				["work:2026-03-10T08:00", "2026-03-10", 120],
				["work:2026-03-10T16:00", "2026-03-10", 120],
				["work:2026-03-11T08:00", "2026-03-11", 90],
				["work:2026-03-11T10:30", "2026-03-11", 90],
			]);
		});

		it("joins only touching or overlapping planned shifts into one call", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			const shift = (date: string, startTime: string, endTime: string) =>
				onCall.shift(org, {
					employeeId: worker.employeeId,
					date,
					startTime,
					endTime,
					publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
				});
			// Tuesday: 08–10 and 10–12 touch: one 4-hour call.
			await shift("2026-03-10", "08:00", "10:00");
			await shift("2026-03-10", "10:00", "12:00");
			// Wednesday: 1.5 h, an hour off, 1.5 h: two calls, neither 3 consecutive hours.
			const early = await shift("2026-03-11", "08:00", "09:30");
			const late = await shift("2026-03-11", "10:30", "12:00");
			// Thursday: two 2-hour calls 4 hours apart are two short calls.
			const morning = await shift("2026-03-12", "08:00", "10:00");
			const afternoon = await shift("2026-03-12", "14:00", "16:00");

			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-09", endExclusive: "2026-03-16" },
				employeeIds: [worker.employeeId],
				now: Temporal.Instant.from("2026-03-01T12:00:00Z"),
			});

			expect(
				findings
					.filter((f) => f.kind === "on_call_short_call")
					.map((f) => [f.subjectKey, f.summary.used?.value])
					.toSorted((a, b) => String(a).localeCompare(String(b))),
			).toEqual(
				[
					[`shift:${early}`, 90],
					[`shift:${late}`, 90],
					[`shift:${morning}`, 120],
					[`shift:${afternoon}`, 120],
				].toSorted((a, b) => String(a).localeCompare(String(b))),
			);
		});

		it("does not judge a call that is still running", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			// Started yesterday evening on the planned call, back from a break and still clocked in.
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-10",
				startTime: "20:00",
				endTime: "02:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});
			await onCall.work(org, worker, { date: "2026-03-10", startTime: "20:00", endTime: "21:30" });
			await onCall.openWork(org, worker, { date: "2026-03-10", startTime: "22:00" });

			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-09", endExclusive: "2026-03-16" },
				employeeIds: [worker.employeeId],
				now: Temporal.Instant.from("2026-03-11T00:30:00Z"),
			});

			expect(findings.filter((f) => f.kind === "on_call_short_work_call")).toEqual([]);
		});
	});

	describe("weekly call-off band (§ 12 Abs. 2 TzBfG)", () => {
		/** Week 2026-W11 (Mon 2026-03-09 … Sun 03-15), judged after it ended. */
		const WEEK = { start: "2026-03-09", endExclusive: "2026-03-16" };
		const AFTER_WEEK = Temporal.Instant.from("2026-03-20T12:00:00Z");

		async function workerWorking(
			kind: "unspecified" | "minimum" | "maximum" | "exact",
			weeklyMinutes: number | null,
			workedHours: readonly number[],
		) {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind, weeklyMinutes });
			for (const [index, hours] of workedHours.entries()) {
				const date = Temporal.PlainDate.from(WEEK.start).add({ days: index }).toString();
				const end = `${String(8 + Math.floor(hours)).padStart(2, "0")}:${String(Math.round((hours % 1) * 60)).padStart(2, "0")}`;
				await onCall.work(org, worker, { date, startTime: "08:00", endTime: end });
			}
			const findings = await evaluateOnCallFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				window: WEEK,
				employeeIds: [worker.employeeId],
				now: AFTER_WEEK,
			});
			return findings
				.filter((f) => f.kind.startsWith("on_call_weekly"))
				.map((f) => ({
					kind: f.kind,
					severity: f.severity,
					subjectKey: f.subjectKey,
					tier: f.summary.tier,
					used: f.summary.used?.value,
					limit: f.summary.limit?.value,
				}));
		}

		it("minimum: the band is the agreed minutes up to +25 %", async () => {
			// 10 h agreed → at least 10 h, at most 12.5 h (750 min).
			expect(await workerWorking("minimum", 600, [5, 5])).toEqual([]);
			await fx.cleanup();
			// 30 of the 150 headroom minutes used: below the 80 % warning tier.
			expect(await workerWorking("minimum", 600, [5, 5.5])).toEqual([]);
			await fx.cleanup();
			// 120 of 150 headroom minutes: approaching the ceiling.
			expect(await workerWorking("minimum", 600, [4, 4, 4])).toEqual([
				{
					kind: "on_call_weekly_over_band",
					severity: "warning",
					subjectKey: "2026-W11",
					tier: "warning",
					used: 720,
					limit: 750,
				},
			]);
			await fx.cleanup();
			// Exactly at the ceiling is lawful: approaching, never critical.
			expect(await workerWorking("minimum", 600, [4, 4, 4.5])).toEqual([
				expect.objectContaining({ tier: "critical", used: 750, limit: 750, severity: "warning" }),
			]);
			await fx.cleanup();
			expect(await workerWorking("minimum", 600, [4, 4, 4.5, 3])).toEqual([
				{
					kind: "on_call_weekly_over_band",
					severity: "critical",
					subjectKey: "2026-W11",
					tier: "exceeded",
					used: 930,
					limit: 750,
				},
			]);
			await fx.cleanup();
			// A finished week called for 4 h falls short of the agreed 10 h minimum.
			expect(await workerWorking("minimum", 600, [4])).toEqual([
				{
					kind: "on_call_weekly_under_band",
					severity: "warning",
					subjectKey: "2026-W11",
					tier: undefined,
					used: 240,
					limit: 600,
				},
			]);
		});

		it("maximum: the band is the agreed minutes down to −20 %", async () => {
			// 10 h agreed → at least 8 h (480 min), at most 10 h.
			expect(await workerWorking("maximum", 600, [4, 4])).toEqual([]);
			await fx.cleanup();
			expect(await workerWorking("maximum", 600, [5, 5])).toEqual([]);
			await fx.cleanup();
			expect(await workerWorking("maximum", 600, [4, 3.5])).toEqual([
				{
					kind: "on_call_weekly_under_band",
					severity: "warning",
					subjectKey: "2026-W11",
					tier: undefined,
					used: 450,
					limit: 480,
				},
			]);
			await fx.cleanup();
			// 14 h against a 10 h maximum is above the band.
			expect(await workerWorking("maximum", 600, [7, 7])).toEqual([
				{
					kind: "on_call_weekly_over_band",
					severity: "warning",
					subjectKey: "2026-W11",
					tier: "exceeded",
					used: 840,
					limit: 600,
				},
			]);
		});

		it("exact: flags any variance from the agreed minutes", async () => {
			expect(await workerWorking("exact", 600, [5, 5])).toEqual([]);
			await fx.cleanup();
			expect(await workerWorking("exact", 600, [5, 5.5])).toEqual([
				expect.objectContaining({ kind: "on_call_weekly_over_band", used: 630, limit: 600 }),
			]);
			await fx.cleanup();
			expect(await workerWorking("exact", 600, [5, 4.5])).toEqual([
				expect.objectContaining({ kind: "on_call_weekly_under_band", used: 570, limit: 600 }),
			]);
		});

		it("unspecified: judges the statutory 20-hour week from statutory_threshold", async () => {
			expect(await workerWorking("unspecified", null, [4, 4, 4, 4, 4])).toEqual([]);
			await fx.cleanup();
			expect(await workerWorking("unspecified", null, [4, 4, 4, 4, 3])).toEqual([
				expect.objectContaining({
					kind: "on_call_weekly_under_band",
					used: 1140,
					limit: 1200,
					severity: "warning",
				}),
			]);
		});

		it("adds planned shifts of the running week and only informs while it can still be called", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "maximum", weeklyMinutes: 600 });
			await onCall.work(org, worker, { date: "2026-03-09", startTime: "08:00", endTime: "12:00" });
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-12",
				startTime: "08:00",
				endTime: "11:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});
			const evaluate = () =>
				evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [worker.employeeId],
					now: Temporal.Instant.from("2026-03-10T12:00:00Z"),
				}).then((findings) => findings.filter((f) => f.kind.startsWith("on_call_weekly")));

			expect((await evaluate()).map((f) => [f.severity, f.summary.used?.value])).toEqual([
				["info", 420],
			]);
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-13",
				startTime: "08:00",
				endTime: "09:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});
			expect(await evaluate()).toEqual([]);
		});

		describe("absence and public holidays (§ 12 Abs. 4–5 TzBfG: paid, not called)", () => {
			async function worker(kind: "exact" | "maximum") {
				const org = await onCall.organization("a");
				const who = await fx.employee(org, "worker");
				await onCall.onCallTerms(org, who, { kind, weeklyMinutes: 600 });
				return { org, who };
			}
			const bandFindings = (org: { id: string; timezone: string }, employeeId: string) =>
				evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [employeeId],
					now: AFTER_WEEK,
				}).then((findings) =>
					findings
						.filter((f) => f.kind.startsWith("on_call_weekly"))
						.map((f) => [f.kind, f.summary.used?.value, f.summary.limit?.value]),
				);

			it("leaves a week of approved vacation out of an exact agreement", async () => {
				const { org, who } = await worker("exact");
				await onCall.absence(org, who, {
					type: "vacation",
					startDate: "2026-03-09",
					endDate: "2026-03-15",
				});

				expect(await bandFindings(org, who.employeeId)).toEqual([]);
			});

			it("prorates a maximum agreement for three sick days", async () => {
				const { org, who } = await worker("maximum");
				await onCall.absence(org, who, {
					type: "sick",
					startDate: "2026-03-09",
					endDate: "2026-03-11",
				});
				// Four callable days: at least 480 × 4/7 = 274, at most 600 × 4/7 = 343 minutes.
				await onCall.work(org, who, { date: "2026-03-12", startTime: "08:00", endTime: "13:00" });

				expect(await bandFindings(org, who.employeeId)).toEqual([]);
			});

			it("prorates the band for a public holiday, and still flags a week short of it", async () => {
				const { org, who } = await worker("maximum");
				await onCall.holiday(org, who, "2026-03-09");
				// Six callable days: at least 480 × 6/7 = 411 minutes.
				await onCall.work(org, who, { date: "2026-03-10", startTime: "08:00", endTime: "12:00" });
				await onCall.work(org, who, { date: "2026-03-11", startTime: "08:00", endTime: "11:00" });
				expect(await bandFindings(org, who.employeeId)).toEqual([]);

				await fx.cleanup();
				const again = await worker("maximum");
				await onCall.holiday(again.org, again.who, "2026-03-09");
				await onCall.work(again.org, again.who, {
					date: "2026-03-10",
					startTime: "08:00",
					endTime: "14:00",
				});
				expect(await bandFindings(again.org, again.who.employeeId)).toEqual([
					["on_call_weekly_under_band", 360, 411],
				]);
			});

			it("counts a holiday that was worked like any other day", async () => {
				const { org, who } = await worker("exact");
				await onCall.holiday(org, who, "2026-03-09");
				await onCall.work(org, who, { date: "2026-03-09", startTime: "08:00", endTime: "13:00" });
				await onCall.work(org, who, { date: "2026-03-10", startTime: "08:00", endTime: "13:00" });

				expect(await bandFindings(org, who.employeeId)).toEqual([]);
			});

			it("counts a call planned on a holiday, and still releases a holiday neither planned nor worked", async () => {
				const { org, who } = await worker("maximum");
				await onCall.holiday(org, who, "2026-03-09");
				await onCall.holiday(org, who, "2026-03-11");
				const publishedAt = Temporal.Instant.from("2026-02-01T09:00:00Z");
				await onCall.shift(org, {
					employeeId: who.employeeId,
					date: "2026-03-09",
					startTime: "08:00",
					endTime: "16:00",
					publishedAt,
				});
				await onCall.shift(org, {
					employeeId: who.employeeId,
					date: "2026-03-10",
					startTime: "08:00",
					endTime: "11:00",
					publishedAt,
				});

				const findings = await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [who.employeeId],
					now: Temporal.Instant.from("2026-03-02T12:00:00Z"),
				});

				// Wednesday is released, Monday is called: six callable days, at most 600 × 6/7 = 514
				// minutes, and 480 + 180 = 660 planned.
				expect(
					findings
						.filter((f) => f.kind.startsWith("on_call_weekly"))
						.map((f) => [f.kind, f.summary.used?.value, f.summary.limit?.value]),
				).toEqual([["on_call_weekly_over_band", 660, 514]]);
			});
		});

		it("adds today's unplanned call to the shift still to come", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "exact", weeklyMinutes: 600 });
			await onCall.work(org, worker, { date: "2026-03-09", startTime: "08:00", endTime: "12:00" });
			// Tuesday: called in 06:00–08:00 unplanned, and planned 14:00–18:00 later the same day.
			await onCall.work(org, worker, { date: "2026-03-10", startTime: "06:00", endTime: "08:00" });
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-10",
				startTime: "14:00",
				endTime: "18:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});

			const band = (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [worker.employeeId],
					now: localInstant("2026-03-10", "12:00", org.timezone),
				})
			).filter((f) => f.kind.startsWith("on_call_weekly"));

			expect(band).toEqual([]);
		});

		it("counts a running call on a planned shift once: up to now, then the rest of the shift", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "exact", weeklyMinutes: 600 });
			await onCall.work(org, worker, { date: "2026-03-09", startTime: "08:00", endTime: "12:00" });
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-10",
				startTime: "08:00",
				endTime: "14:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});
			await onCall.openWork(org, worker, { date: "2026-03-10", startTime: "08:00" });

			const band = (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [worker.employeeId],
					now: localInstant("2026-03-10", "11:00", org.timezone),
				})
			).filter((f) => f.kind.startsWith("on_call_weekly"));

			expect(band).toEqual([]);
		});

		it("counts a running clock-in up to now", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "maximum", weeklyMinutes: 600 });
			await onCall.work(org, worker, { date: "2026-03-09", startTime: "08:00", endTime: "12:00" });
			// Clocked in since Thursday 08:00 and never clocked out: 32 hours by Friday 16:00.
			await onCall.openWork(org, worker, { date: "2026-03-12", startTime: "08:00" });

			const band = (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [worker.employeeId],
					now: Temporal.Instant.from("2026-03-13T15:00:00Z"),
				})
			).filter((f) => f.kind.startsWith("on_call_weekly"));

			expect(band.map((f) => [f.kind, f.summary.used?.value])).toEqual([
				["on_call_weekly_over_band", 240 + 32 * 60],
			]);
		});

		/** Band findings of week 2026-W11 for an exact 600-minute worker, judged at `now`. */
		async function exactWeek(
			now: (timezone: string) => Temporal.Instant,
			seed: (
				org: Awaited<ReturnType<typeof onCall.organization>>,
				worker: Awaited<ReturnType<typeof fx.employee>>,
			) => Promise<void>,
		) {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, { kind: "exact", weeklyMinutes: 600 });
			await seed(org, worker);
			return async (at = now(org.timezone)) =>
				(
					await evaluateOnCallFindings(db, {
						organizationId: org.id,
						timezone: org.timezone,
						window: WEEK,
						employeeIds: [worker.employeeId],
						now: at,
					})
				)
					.filter((f) => f.kind.startsWith("on_call_weekly"))
					.map((f) => [f.kind, f.severity, f.summary.used?.value]);
		}

		it("does not count today's shift that ended unworked as still planned", async () => {
			const band = await exactWeek(
				(timezone) => localInstant("2026-03-10", "20:00", timezone),
				async (org, worker) => {
					await onCall.work(org, worker, {
						date: "2026-03-09",
						startTime: "08:00",
						endTime: "12:00",
					});
					// A no-show on Tuesday's 08:00–16:00 shift.
					await onCall.shift(org, {
						employeeId: worker.employeeId,
						date: "2026-03-10",
						startTime: "08:00",
						endTime: "16:00",
						publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
					});
				},
			);

			expect(await band()).toEqual([["on_call_weekly_under_band", "info", 240]]);
		});

		it("keeps counting the rest of a running shift during a clocked-out break", async () => {
			const band = await exactWeek(
				(timezone) => localInstant("2026-03-10", "10:30", timezone),
				async (org, worker) => {
					await onCall.work(org, worker, {
						date: "2026-03-09",
						startTime: "08:00",
						endTime: "12:00",
					});
					await onCall.shift(org, {
						employeeId: worker.employeeId,
						date: "2026-03-10",
						startTime: "08:00",
						endTime: "14:00",
						publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
					});
					// Worked 08:00–10:00, on a break since: 240 + 120 + the 240 minutes from 10:00, still
					// planned until the clock-in that resumes the shift.
					await onCall.work(org, worker, {
						date: "2026-03-10",
						startTime: "08:00",
						endTime: "10:00",
					});
				},
			);

			expect(await band()).toEqual([]);
		});

		it("counts a running call with a clock-in at seconds steadily within the minute", async () => {
			const band = await exactWeek(
				(timezone) => localInstant("2026-03-10", "11:00:10", timezone),
				async (org, worker) => {
					await onCall.work(org, worker, {
						date: "2026-03-09",
						startTime: "08:00",
						endTime: "12:00",
					});
					await onCall.shift(org, {
						employeeId: worker.employeeId,
						date: "2026-03-10",
						startTime: "08:00",
						endTime: "14:00",
						publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
					});
					// Clocked in at seconds, just before the shift: 360 minutes in all at any second.
					await onCall.openWork(org, worker, { date: "2026-03-10", startTime: "07:59:42" });
				},
			);

			for (const second of ["11:00:10", "11:00:35", "11:00:50"]) {
				expect(await band(localInstant("2026-03-10", second, "Europe/Berlin"))).toEqual([]);
			}
		});

		it("counts time shared by overlapping shifts once, before and while a call runs on them", async () => {
			const seedOverlap =
				(clockIn: string | null) =>
				async (
					org: Awaited<ReturnType<typeof onCall.organization>>,
					worker: Awaited<ReturnType<typeof fx.employee>>,
				) => {
					await onCall.work(org, worker, {
						date: "2026-03-09",
						startTime: "08:00",
						endTime: "14:00",
					});
					// Tuesday 09:00–13:00, and a draft 11:00–15:00 next to it: 09:00–15:00, 360 minutes.
					await onCall.shift(org, {
						employeeId: worker.employeeId,
						date: "2026-03-10",
						startTime: "09:00",
						endTime: "13:00",
						publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
					});
					await onCall.shift(org, {
						employeeId: worker.employeeId,
						date: "2026-03-10",
						startTime: "11:00",
						endTime: "15:00",
						status: "draft",
						publishedAt: null,
					});
					if (clockIn) {
						await onCall.openWork(org, worker, { date: "2026-03-10", startTime: clockIn });
					}
				};

			// Monday evening, before Tuesday: 360 worked + 360 planned, not 360 + 480.
			const planned = await exactWeek(
				(timezone) => localInstant("2026-03-09", "20:00", timezone),
				seedOverlap(null),
			);
			expect(await planned()).toEqual([["on_call_weekly_over_band", "warning", 720]]);
			await fx.cleanup();

			// Tuesday, clocked in across both shifts: worked up to now plus the rest of 09:00–15:00 once.
			const running = await exactWeek(
				(timezone) => localInstant("2026-03-10", "12:00:10", timezone),
				seedOverlap("08:59:42"),
			);
			for (const second of ["12:00:10", "12:00:35", "12:00:50"]) {
				expect(await running(localInstant("2026-03-10", second, "Europe/Berlin"))).toEqual([
					["on_call_weekly_over_band", "warning", 720],
				]);
			}
		});

		it("keeps the rest of yesterday's overnight shift still running past midnight", async () => {
			const seedOvernight =
				(clockIn: string | null) =>
				async (
					org: Awaited<ReturnType<typeof onCall.organization>>,
					worker: Awaited<ReturnType<typeof fx.employee>>,
				) => {
					await onCall.work(org, worker, {
						date: "2026-03-09",
						startTime: "08:00",
						endTime: "10:00",
					});
					// Tuesday's 22:00–06:00 night shift, judged at Wednesday 02:00: 120 + 480 = 600.
					await onCall.shift(org, {
						employeeId: worker.employeeId,
						date: "2026-03-10",
						startTime: "22:00",
						endTime: "06:00",
						publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
					});
					if (clockIn) {
						await onCall.openWork(org, worker, { date: "2026-03-10", startTime: clockIn });
					}
				};

			// Clocked in at seconds: worked up to now plus the rest of the shift, steady in the minute.
			const clockedIn = await exactWeek(
				(timezone) => localInstant("2026-03-11", "02:00:10", timezone),
				seedOvernight("21:59:42"),
			);
			for (const second of ["02:00:10", "02:00:35", "02:00:50"]) {
				expect(await clockedIn(localInstant("2026-03-11", second, "Europe/Berlin"))).toEqual([]);
			}
			await fx.cleanup();

			// Not clocked in yet: the whole shift is still planned until it ends (120 + 480), then it
			// adds nothing.
			const late = await exactWeek(
				(timezone) => localInstant("2026-03-11", "02:00", timezone),
				seedOvernight(null),
			);
			expect(await late()).toEqual([]);
			expect(await late(localInstant("2026-03-11", "06:00:10", "Europe/Berlin"))).toEqual([
				["on_call_weekly_under_band", "info", 120],
			]);
		});

		it("judges a week whose terms change mid-week by each day's terms", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker");
			await onCall.onCallTerms(org, worker, {
				kind: "exact",
				weeklyMinutes: 600,
				until: "2026-03-12",
			});
			await onCall.onCallTerms(org, worker, {
				kind: "exact",
				weeklyMinutes: 1200,
				from: "2026-03-12",
			});
			await onCall.work(org, worker, { date: "2026-03-09", startTime: "08:00", endTime: "16:00" });
			await onCall.work(org, worker, { date: "2026-03-10", startTime: "08:00", endTime: "15:00" });

			const band = (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WEEK,
					employeeIds: [worker.employeeId],
					now: AFTER_WEEK,
				})
			).filter((f) => f.kind.startsWith("on_call_weekly"));

			// Mon–Wed 600 × 3/7 + Thu–Sun 1200 × 4/7 = 257.1 + 685.7 ≈ 943 minutes.
			expect(band.map((f) => [f.kind, f.summary.used?.value, f.summary.limit?.value])).toEqual([
				["on_call_weekly_under_band", 900, 943],
			]);
		});
	});

	describe("work counts in the same week while the clock runs and once it is finished", () => {
		const BOTH_WEEKS = { start: "2026-03-09", endExclusive: "2026-03-23" };

		/** Each week's band finding as [kind, severity, summary, stable used]. */
		async function bands(
			org: { id: string; timezone: string },
			employeeId: string,
			now: Temporal.Instant,
			window: { start: string; endExclusive: string } = BOTH_WEEKS,
		) {
			return Object.fromEntries(
				(
					await evaluateOnCallFindings(db, {
						organizationId: org.id,
						timezone: org.timezone,
						window,
						employeeIds: [employeeId],
						now,
					})
				)
					.filter((f) => f.kind.startsWith("on_call_weekly_"))
					.map((f) => [f.subjectKey, [f.kind, f.severity, f.summary, f.stableDepth ?? null]]),
			);
		}

		it("keeps both weeks' figures when a Sunday clock-in for Monday's shift clocks out", async () => {
			// At least 20 h a week, at most 25 h; 2026-W11 called 1300 minutes Tuesday to Thursday. A
			// clock-in at Sunday 23:45 works Monday's 00:00–06:00 shift and clocks out at 06:00.
			async function worker(key: string) {
				const org = await onCall.organization(key);
				const worker = await fx.employee(org, `${key}-worker`, { contractType: "hourly" });
				await onCall.onCallTerms(org, worker, { kind: "minimum", weeklyMinutes: 1200 });
				await onCall.work(org, worker, {
					date: "2026-03-10",
					startTime: "09:00",
					endTime: "17:00",
				});
				await onCall.work(org, worker, {
					date: "2026-03-11",
					startTime: "09:00",
					endTime: "17:00",
				});
				await onCall.work(org, worker, {
					date: "2026-03-12",
					startTime: "09:00",
					endTime: "14:40",
				});
				await onCall.shift(org, {
					employeeId: worker.employeeId,
					date: "2026-03-16",
					startTime: "00:00",
					endTime: "06:00",
					publishedAt: localInstant("2026-03-01", "10:00", org.timezone),
				});
				return { org, worker };
			}
			const running = await worker("a");
			await onCall.openWork(running.org, running.worker, {
				date: "2026-03-15",
				startTime: "23:45",
			});
			const finished = await worker("b");
			await onCall.work(finished.org, finished.worker, {
				date: "2026-03-15",
				startTime: "23:45",
				endTime: "06:00",
			});

			const before = await bands(
				running.org,
				running.worker.employeeId,
				localInstant("2026-03-16", "05:59:30", running.org.timezone),
			);
			// W11: 1300 + the 15 minutes before the shift, inside the band. W12: the shift's 360 minutes
			// (359 worked, 1 still planned), under the 1200-minute minimum of a week still running.
			expect(before).toEqual({
				"2026-W12": [
					"on_call_weekly_under_band",
					"info",
					{
						used: { unit: "minutes", value: 360 },
						limit: { unit: "minutes", value: 1200 },
						limitDirection: "floor",
						remaining: { unit: "minutes", value: 840 },
					},
					null,
				],
			});
			expect(
				await bands(
					finished.org,
					finished.worker.employeeId,
					localInstant("2026-03-16", "06:00:30", finished.org.timezone),
				),
			).toEqual(before);
		});

		it("counts a finished night's minutes inside a shift in the shift's week, the rest on its start day", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-16",
				startTime: "00:00",
				endTime: "06:00",
				publishedAt: localInstant("2026-03-01", "10:00", org.timezone),
			});
			// Clocked in two hours before the shift, on Sunday of 2026-W11.
			await onCall.work(org, worker, { date: "2026-03-15", startTime: "22:00", endTime: "06:00" });

			const found = await bands(
				org,
				worker.employeeId,
				localInstant("2026-03-17", "12:00", org.timezone),
			);
			expect(
				Object.fromEntries(
					Object.entries(found).map(([week, [kind, severity, summary]]) => [
						week,
						[kind, severity, (summary as { used?: { value: number } }).used?.value],
					]),
				),
			).toEqual({
				"2026-W11": ["on_call_weekly_under_band", "warning", 120],
				"2026-W12": ["on_call_weekly_under_band", "info", 360],
			});
		});
	});

	describe("reading work", () => {
		interface RecordedQuery {
			readonly sql: string;
			readonly params: unknown[];
		}

		/** `db`, recording the SQL of every query builder it awaits. */
		function recordingReader<T extends object>(target: T, recorded: RecordedQuery[]): T {
			return new Proxy(target, {
				get(object, property) {
					const value = Reflect.get(object, property, object);
					if (typeof value !== "function") return value;
					if (property === "then" && "toSQL" in object) {
						recorded.push((object as { toSQL(): RecordedQuery }).toSQL());
						return value.bind(object);
					}
					return (...args: unknown[]) => {
						const result = value.apply(object, args);
						return result && typeof result === "object" && !(result instanceof Promise)
							? recordingReader(result, recorded)
							: result;
					};
				},
			});
		}

		/**
		 * Rows of `work_period` the query's plan examines, planned with fresh statistics and sequential
		 * scans disabled, as on a large table.
		 */
		async function workRowsExamined(query: RecordedQuery): Promise<number> {
			const client = await admin.connect();
			try {
				await client.query("BEGIN");
				await client.query("SET LOCAL enable_seqscan = off");
				await client.query("ANALYZE work_period");
				const { rows } = await client.query<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(
					`EXPLAIN (ANALYZE, FORMAT JSON) ${query.sql}`,
					query.params,
				);
				let examined = 0;
				const visit = (node: PlanNode) => {
					if (node["Relation Name"] === "work_period") {
						examined +=
							(node["Actual Rows"] +
								(node["Rows Removed by Filter"] ?? 0) +
								(node["Rows Removed by Index Recheck"] ?? 0)) *
							node["Actual Loops"];
					}
					for (const child of node.Plans ?? []) visit(child);
				};
				visit(rows[0]["QUERY PLAN"][0].Plan);
				return examined;
			} finally {
				await client.query("ROLLBACK");
				client.release();
			}
		}
		interface PlanNode {
			readonly "Relation Name"?: string;
			readonly "Actual Rows": number;
			readonly "Actual Loops": number;
			readonly "Rows Removed by Filter"?: number;
			readonly "Rows Removed by Index Recheck"?: number;
			readonly Plans?: readonly PlanNode[];
		}

		it("reads finished work from shortly before the window, not the employee's whole history", async () => {
			const { org, worker } = await onCallWorker();
			const OLD_PERIODS = 30;
			for (let day = 0; day < OLD_PERIODS; day++) {
				const date = Temporal.PlainDate.from("2025-06-02").add({ days: day }).toString();
				await onCall.work(org, worker, { date, startTime: "08:00", endTime: "12:00" });
			}
			await onCall.work(org, worker, { date: "2026-03-10", startTime: "08:00", endTime: "12:00" });

			const recorded: RecordedQuery[] = [];
			await evaluateOnCallFindings(recordingReader(db, recorded), {
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-03-09", endExclusive: "2026-03-16" },
				employeeIds: [worker.employeeId],
				now: Temporal.Instant.from("2026-03-20T12:00:00Z"),
			});

			// The read of finished work: bounded by its end, unlike the read of running clock-ins.
			const finishedWork = recorded.filter(
				(query) => query.sql.includes('from "work_period"') && query.sql.includes('"end_time" >'),
			);
			expect(finishedWork).toHaveLength(1);
			expect(await workRowsExamined(finishedWork[0])).toBeLessThan(OLD_PERIODS);
		});
	});

	describe("a week's figures depend neither on the window nor on other employees", () => {
		const published = (timezone: string) => localInstant("2026-03-01", "10:00", timezone);

		async function findingsOf(
			org: { id: string; timezone: string },
			employeeIds: string[] | null,
			window: { start: string; endExclusive: string },
			now: Temporal.Instant,
		) {
			return (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window,
					employeeIds,
					now,
				})
			).map((f) => [f.employeeId, f.kind, f.subjectKey, f.summary.used?.value ?? null]);
		}

		it("gives Monday's week the same figures in a Monday-only window as in a two-week one", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			// Sunday's night shift overlaps Monday's 04:00–08:00 shift until 06:00; the shared time
			// counts once, on Sunday, whose shift starts first.
			for (const [date, startTime, endTime] of [
				["2026-03-15", "22:00", "06:00"],
				["2026-03-16", "04:00", "08:00"],
			]) {
				await onCall.shift(org, {
					employeeId: worker.employeeId,
					date,
					startTime,
					endTime,
					publishedAt: published(org.timezone),
				});
			}
			await onCall.openWork(org, worker, { date: "2026-03-16", startTime: "04:00" });
			const now = localInstant("2026-03-16", "05:00:10", org.timezone);
			const week12 = async (window: { start: string; endExclusive: string }) =>
				(await findingsOf(org, [worker.employeeId], window, now)).filter(
					([, kind, subject]) => kind === "on_call_weekly_under_band" && subject === "2026-W12",
				);

			// Monday: only its 06:00–08:00 is its own; the work until now fills Sunday's shift.
			const monday = await week12({ start: "2026-03-16", endExclusive: "2026-03-17" });
			expect(monday).toEqual([[worker.employeeId, "on_call_weekly_under_band", "2026-W12", 120]]);
			expect(await week12({ start: "2026-03-09", endExclusive: "2026-03-23" })).toEqual(monday);
		});

		it("joins a Sunday-to-Monday planned call the same way in every window", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			// Sunday 22:00–24:00 and Monday 00:00–01:00 touch: one three-hour call, not two short ones.
			for (const [date, startTime, endTime] of [
				["2026-03-15", "22:00", "00:00"],
				["2026-03-16", "00:00", "01:00"],
			]) {
				await onCall.shift(org, {
					employeeId: worker.employeeId,
					date,
					startTime,
					endTime,
					publishedAt: published(org.timezone),
				});
			}
			const now = localInstant("2026-03-02", "12:00", org.timezone);
			const calls = async (window: { start: string; endExclusive: string }) =>
				(await findingsOf(org, [worker.employeeId], window, now)).filter(
					([, kind]) => kind === "on_call_short_call",
				);

			expect(await calls({ start: "2026-03-09", endExclusive: "2026-03-23" })).toEqual([]);
			expect(await calls({ start: "2026-03-09", endExclusive: "2026-03-16" })).toEqual([]);
			expect(await calls({ start: "2026-03-16", endExclusive: "2026-03-17" })).toEqual([]);
		});

		it("does not change a past window's findings when another employee clocks in", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			const colleague = await fx.employee(org, "colleague", { contractType: "hourly" });
			for (const who of [worker, colleague]) {
				await onCall.onCallTerms(org, who, { kind: "unspecified" });
			}
			for (const [date, startTime, endTime] of [
				["2026-03-15", "22:00", "00:00"],
				["2026-03-16", "00:00", "01:00"],
			]) {
				await onCall.shift(org, {
					employeeId: worker.employeeId,
					date,
					startTime,
					endTime,
					publishedAt: published(org.timezone),
				});
			}
			await onCall.work(org, worker, { date: "2026-03-15", startTime: "22:00", endTime: "01:00" });
			const now = localInstant("2026-03-25", "12:00", org.timezone);
			const week11 = { start: "2026-03-09", endExclusive: "2026-03-16" };
			const workersFindings = async () =>
				(await findingsOf(org, null, week11, now)).filter(
					([employeeId, kind]) =>
						employeeId === worker.employeeId && kind !== "on_call_frame_unrecorded",
				);
			const before = await workersFindings();
			// Sunday's two planned hours are in 2026-W11; Monday's hour, worked too, is in 2026-W12.
			expect(before).toEqual([[worker.employeeId, "on_call_weekly_under_band", "2026-W11", 120]]);

			await onCall.openWork(org, colleague, { date: "2026-03-25", startTime: "08:00" });
			expect(await workersFindings()).toEqual(before);
		});
	});

	describe("on-call frame not recorded (§ 12 Abs. 3 TzBfG)", () => {
		/** Two weeks, 2026-W10 and W11, judged on Wednesday of the first. */
		const WINDOW = { start: "2026-03-02", endExclusive: "2026-03-16" };
		const NOW = Temporal.Instant.from("2026-03-04T10:00:00Z");
		const FRAME = [{ weekday: 1, startMinute: 8 * 60, endMinute: 18 * 60 }];

		async function unrecorded(organizationId: string, window = WINDOW) {
			return (
				await evaluateOnCallFindings(db, {
					organizationId,
					timezone: "Europe/Berlin",
					window,
					now: NOW,
				})
			)
				.filter((f) => f.kind === "on_call_frame_unrecorded")
				.map((f) => ({
					employeeId: f.employeeId,
					subjectKey: f.subjectKey,
					periodStart: f.periodStart,
					periodEnd: f.periodEnd,
				}));
		}

		it("raises one informational notice per unrecorded terms period, with or without shifts", async () => {
			const org = await onCall.organization("a");
			const planned = await fx.employee(org, "planned", { contractType: "hourly" });
			const idle = await fx.employee(org, "idle", { contractType: "hourly" });
			const plannedTerms = await onCall.onCallTerms(org, planned, { kind: "unspecified" });
			const idleTerms = await onCall.onCallTerms(org, idle, { kind: "unspecified" });
			for (const date of ["2026-03-03", "2026-03-07", "2026-03-12"]) {
				await onCall.shift(org, {
					employeeId: planned.employeeId,
					date,
					startTime: "09:00",
					endTime: "13:00",
					publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
				});
			}

			const findings = (
				await evaluateOnCallFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					window: WINDOW,
					now: NOW,
				})
			).filter((f) => f.kind === "on_call_frame_unrecorded");

			expect(findings.map((f) => [f.employeeId, f.subjectKey]).toSorted()).toEqual(
				[
					[planned.employeeId, `terms:${plannedTerms}`],
					[idle.employeeId, `terms:${idleTerms}`],
				].toSorted(),
			);
			for (const finding of findings) {
				expect(finding).toMatchObject({
					domain: "on_call",
					severity: "info",
					legalReference: "§ 12 Abs. 3 TzBfG",
					periodStart: "2026-03-02",
					periodEnd: "2026-03-16",
					acknowledgementKind: null,
					adminDetail: null,
				});
			}
		});
		it("raises one notice for each successive unrecorded period, none for recorded terms", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			const first = await onCall.onCallTerms(org, worker, {
				kind: "unspecified",
				until: "2026-03-05",
			});
			await onCall.onCallTerms(org, worker, {
				kind: "unspecified",
				from: "2026-03-05",
				until: "2026-03-10",
				frame: FRAME,
			});
			const third = await onCall.onCallTerms(org, worker, {
				kind: "minimum",
				weeklyMinutes: 600,
				from: "2026-03-10",
			});
			await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-11",
				startTime: "09:00",
				endTime: "13:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});

			expect(await unrecorded(org.id)).toEqual([
				{
					employeeId: worker.employeeId,
					subjectKey: `terms:${first}`,
					periodStart: "2026-03-02",
					periodEnd: "2026-03-05",
				},
				{
					employeeId: worker.employeeId,
					subjectKey: `terms:${third}`,
					periodStart: "2026-03-10",
					periodEnd: "2026-03-16",
				},
			]);
		});

		it("raises no notice for a contractor on on-call terms", async () => {
			const org = await onCall.organization("a");
			const contractor = await fx.employee(org, "contractor", { contractType: "hourly" });
			await fx.stint(contractor, "contractor", "2024-12-31T23:00:00Z");
			await onCall.onCallTerms(org, contractor, { kind: "unspecified" });
			const employee = await fx.employee(org, "employee", { contractType: "hourly" });
			const employeeTerms = await onCall.onCallTerms(org, employee, { kind: "unspecified" });

			expect((await unrecorded(org.id)).map((f) => f.subjectKey)).toEqual([
				`terms:${employeeTerms}`,
			]);
		});

		it("clears once a frame is recorded or the period leaves the window", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			const ended = await onCall.onCallTerms(org, worker, {
				kind: "unspecified",
				until: "2026-03-09",
			});
			const current = await onCall.onCallTerms(org, worker, {
				kind: "unspecified",
				from: "2026-03-09",
			});
			expect((await unrecorded(org.id)).map((f) => f.subjectKey)).toEqual([
				`terms:${ended}`,
				`terms:${current}`,
			]);

			// A later window no longer reaches the ended terms.
			expect(
				(await unrecorded(org.id, { start: "2026-03-09", endExclusive: "2026-03-23" })).map(
					(f) => f.subjectKey,
				),
			).toEqual([`terms:${current}`]);

			await admin.query(`UPDATE employee_employment_history SET on_call_frame = $2 WHERE id = $1`, [
				current,
				JSON.stringify(FRAME),
			]);
			expect((await unrecorded(org.id)).map((f) => f.subjectKey)).toEqual([`terms:${ended}`]);
		});

		it("ends the notice's period at a mid-window conversion to a contractor", async () => {
			const org = await onCall.organization("a");
			const converted = await fx.employee(org, "converted", { contractType: "hourly" });
			const employeeStint = await fx.stint(converted, "employee", "2024-12-31T23:00:00Z");
			const conversion = localInstant("2026-03-10", "00:00", org.timezone).toString();
			await fx.endStint(employeeStint, conversion);
			await fx.stint(converted, "contractor", conversion);
			const terms = await onCall.onCallTerms(org, converted, { kind: "unspecified" });

			expect(await unrecorded(org.id)).toEqual([
				{
					employeeId: converted.employeeId,
					subjectKey: `terms:${terms}`,
					periodStart: "2026-03-02",
					periodEnd: "2026-03-10",
				},
			]);
			// Once only contractor days are left in the window, nothing is missing any more.
			expect(await unrecorded(org.id, { start: "2026-03-10", endExclusive: "2026-03-23" })).toEqual(
				[],
			);
		});

		it("ends the notice's period when the employment ends inside the window", async () => {
			const org = await onCall.organization("a");
			const leaver = await fx.employee(org, "leaver", { contractType: "hourly" });
			const employmentPeriodId = await fx.stint(
				leaver,
				"employee",
				"2024-12-31T23:00:00Z",
				localInstant("2026-03-07", "00:00", org.timezone).toString(),
			);
			const terms = await onCall.onCallTerms(org, leaver, {
				kind: "unspecified",
				employmentPeriodId,
			});

			expect(await unrecorded(org.id)).toEqual([
				{
					employeeId: leaver.employeeId,
					subjectKey: `terms:${terms}`,
					periodStart: "2026-03-02",
					periodEnd: "2026-03-07",
				},
			]);
		});

		it("takes no acknowledgement: the server refuses while only the notice is open", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			// From next week on, so no week below the band is judged yet.
			await onCall.onCallTerms(org, worker, { kind: "unspecified", from: "2026-03-09" });
			const shiftId = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-12",
				startTime: "09:00",
				endTime: "13:00",
				publishedAt: Temporal.Instant.from("2026-02-01T09:00:00Z"),
			});
			const items = await listOnCallReviewItems(db, {
				organizationId: org.id,
				timezone: org.timezone,
				now: NOW,
			});
			expect(items.map((item) => item.finding.kind)).toEqual(["on_call_frame_unrecorded"]);
			const [{ finding: notice }] = items;

			expect(statutoryAcknowledgementSubjectOf(notice)).toBeNull();
			await expect(
				acknowledgeOnCallShortNotice(db, {
					organizationId: org.id,
					actorUserId: org.plannerUserId,
					now: NOW,
					target: { shiftId },
					expectedFingerprint: notice.inputFingerprint,
					evidence: { reason: "Dismiss the notice" },
				}),
			).rejects.toMatchObject({ refusal: "statutory_finding_not_found" });
			const { rows } = await admin.query(
				`SELECT id FROM contract_review_acknowledgement WHERE employee_id = $1`,
				[worker.employeeId],
			);
			expect(rows).toEqual([]);
		});

		it("gives reviewers the terms' own dates, which do not move with the window", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			await onCall.onCallTerms(org, worker, { kind: "unspecified", until: "2026-03-09" });
			await onCall.onCallTerms(org, worker, { kind: "unspecified", from: "2026-03-09" });
			const notices = async (now: Temporal.Instant) =>
				(
					await listOnCallReviewItems(db, {
						organizationId: org.id,
						timezone: org.timezone,
						now,
					})
				).filter((item) => item.finding.kind === "on_call_frame_unrecorded");

			const today = await notices(NOW);
			const tomorrow = await notices(NOW.add({ hours: 24 }));

			expect(today.map((item) => item.terms)).toEqual([
				{ validFrom: "2025-01-01", validUntil: "2026-03-09" },
				{ validFrom: "2026-03-09", validUntil: null },
			]);
			const stable = (items: typeof today) =>
				items.map(({ terms, finding }) => [finding.id, finding.inputFingerprint, terms]);
			expect(stable(tomorrow)).toEqual(stable(today));
			// Findings on weeks and shifts carry no terms.
			const others = (
				await listOnCallReviewItems(db, {
					organizationId: org.id,
					timezone: org.timezone,
					now: NOW,
				})
			).filter((item) => item.finding.kind !== "on_call_frame_unrecorded");
			expect(others.length).toBeGreaterThan(0);
			expect(others.every((item) => item.terms === null)).toBe(true);
		});

		it("lists the notice for review without an acknowledgement until a frame is recorded", async () => {
			const org = await onCall.organization("a");
			const worker = await fx.employee(org, "worker", { contractType: "hourly" });
			const terms = await onCall.onCallTerms(org, worker, { kind: "unspecified" });
			const notices = async () =>
				(
					await listOnCallReviewItems(db, {
						organizationId: org.id,
						timezone: org.timezone,
						now: NOW,
					})
				)
					.filter((item) => item.finding.kind === "on_call_frame_unrecorded")
					.map((item) => ({
						employeeId: item.employeeId,
						subjectKey: item.finding.subjectKey,
						severity: item.finding.severity,
						acknowledgementKind: item.finding.acknowledgementKind,
					}));

			expect(await notices()).toEqual([
				{
					employeeId: worker.employeeId,
					subjectKey: `terms:${terms}`,
					severity: "info",
					acknowledgementKind: null,
				},
			]);

			await admin.query(`UPDATE employee_employment_history SET on_call_frame = $2 WHERE id = $1`, [
				terms,
				JSON.stringify(FRAME),
			]);
			expect(await notices()).toEqual([]);
		});
	});

	describe("calls outside the on-call frame (§ 12 Abs. 3 Satz 2 TzBfG)", () => {
		const NOW = Temporal.Instant.from("2026-03-04T10:00:00Z");
		const ANNOUNCED = Temporal.Instant.from("2026-02-01T09:00:00Z");
		const slot = (weekday: number, start: number, end: number) => ({
			weekday,
			startMinute: start * 60,
			endMinute: end * 60,
		});
		/** Saturday 08:00–14:00; 2026-03-07 is a Saturday. */
		const SATURDAY = [slot(6, 8, 14)];

		async function evaluate(
			organizationId: string,
			window = { start: "2026-03-02", endExclusive: "2026-03-16" },
		) {
			return evaluateOnCallFindings(db, {
				organizationId,
				timezone: "Europe/Berlin",
				window,
				now: NOW,
			});
		}
		async function outsideFrame(...args: Parameters<typeof evaluate>) {
			return (await evaluate(...args)).filter((f) => f.kind === "on_call_outside_frame");
		}
		async function worker(frame?: readonly ReturnType<typeof slot>[]) {
			const org = await onCall.organization("a");
			const who = await fx.employee(org, "worker", { contractType: "hourly" });
			await onCall.onCallTerms(org, who, { kind: "unspecified", frame });
			return { org, who };
		}
		const shiftOf = (
			org: Awaited<ReturnType<typeof onCall.organization>>,
			employeeId: string,
			date: string,
			startTime: string,
			endTime: string,
			more: { status?: "draft" | "published"; assignmentChangedAt?: Temporal.Instant } = {},
		) =>
			onCall.shift(org, {
				employeeId,
				date,
				startTime,
				endTime,
				publishedAt: more.status === "draft" ? null : ANNOUNCED,
				...more,
			});

		it("warns of the elapsed minutes outside the frame, for draft and published shifts", async () => {
			const { org, who } = await worker([...SATURDAY, slot(1, 8, 14)]);
			await shiftOf(org, who.employeeId, "2026-03-07", "08:00", "14:00");
			const partly = await shiftOf(org, who.employeeId, "2026-03-14", "12:00", "15:30");
			const draft = await shiftOf(org, who.employeeId, "2026-03-09", "14:00", "18:00", {
				status: "draft",
			});

			const findings = await outsideFrame(org.id);

			expect(
				findings
					.map((f) => [f.subjectKey, f.summary, f.acknowledgementKind] as const)
					.toSorted((a, b) => (a[1].used?.value ?? 0) - (b[1].used?.value ?? 0)),
			).toEqual([
				[
					`shift:${partly}`,
					{
						used: { unit: "minutes", value: 90 },
						limit: { unit: "minutes", value: 0 },
						limitDirection: "ceiling",
					},
					"on_call_outside_frame_agreement",
				],
				[
					`shift:${draft}`,
					{
						used: { unit: "minutes", value: 240 },
						limit: { unit: "minutes", value: 0 },
						limitDirection: "ceiling",
					},
					// A draft announces nothing the employee could have agreed to.
					null,
				],
			]);
			expect(findings.find((f) => f.subjectKey === `shift:${partly}`)).toMatchObject({
				organizationId: org.id,
				employeeId: who.employeeId,
				domain: "on_call",
				severity: "warning",
				periodStart: "2026-03-14",
				periodEnd: "2026-03-15",
				legalReference: "§ 12 Abs. 3 TzBfG",
				adminDetail: null,
			});
			expect(findings.some((f) => f.blocksPublication)).toBe(false);
		});

		it("raises both findings for a call announced late and placed outside the frame", async () => {
			const { org, who } = await worker(SATURDAY);
			const shiftId = await shiftOf(org, who.employeeId, "2026-03-07", "13:00", "17:00", {
				assignmentChangedAt: Temporal.Instant.from("2026-03-04T09:00:00Z"),
			});

			expect(
				(await evaluate(org.id))
					.filter((f) => f.subjectKey === `shift:${shiftId}`)
					.map((f) => [f.kind, f.summary.used, f.acknowledgementKind])
					.toSorted(),
			).toEqual([
				[
					"on_call_outside_frame",
					{ unit: "minutes", value: 180 },
					"on_call_outside_frame_agreement",
				],
				["on_call_short_notice", { unit: "days", value: 2 }, "on_call_short_notice_agreement"],
			]);
		});

		it("judges a call across midnight by the terms of its shift day, Sunday into Monday", async () => {
			const org = await onCall.organization("a");
			const who = await fx.employee(org, "worker", { contractType: "hourly" });
			// Sunday night to Monday morning, until Monday 2026-03-09; then no such slots.
			await onCall.onCallTerms(org, who, {
				kind: "unspecified",
				until: "2026-03-09",
				frame: [slot(7, 22, 24), slot(1, 0, 6)],
			});
			await onCall.onCallTerms(org, who, {
				kind: "unspecified",
				from: "2026-03-09",
				frame: [slot(3, 8, 12)],
			});
			await shiftOf(org, who.employeeId, "2026-03-08", "22:00", "06:00");
			const later = await shiftOf(org, who.employeeId, "2026-03-15", "22:00", "06:00");

			expect(
				(await outsideFrame(org.id)).map((f) => [f.subjectKey, f.summary.used?.value]),
			).toEqual([[`shift:${later}`, 480]]);
		});

		it("measures a DST-change day in elapsed minutes of the organization timezone", async () => {
			const { org, who } = await worker([slot(7, 1, 4)]);
			// 02:00–03:00 does not exist on 2026-03-29.
			await shiftOf(org, who.employeeId, "2026-03-29", "00:00", "05:00");

			expect(
				(await outsideFrame(org.id, { start: "2026-03-29", endExclusive: "2026-03-30" })).map(
					(f) => f.summary.used?.value,
				),
			).toEqual([120]);
		});

		it("judges no call while the terms have no frame recorded", async () => {
			const { org, who } = await worker();
			await shiftOf(org, who.employeeId, "2026-03-07", "20:00", "23:00");

			const findings = await evaluate(org.id);
			expect(findings.some((f) => f.kind === "on_call_outside_frame")).toBe(false);
			expect(findings.some((f) => f.kind === "on_call_frame_unrecorded")).toBe(true);
		});

		it("judges no contractor, and only the requested organization", async () => {
			const { org, who } = await worker(SATURDAY);
			const contractor = await fx.employee(org, "contractor", { contractType: "hourly" });
			await fx.stint(contractor, "contractor", "2024-12-31T23:00:00Z");
			await onCall.onCallTerms(org, contractor, { kind: "unspecified", frame: SATURDAY });
			const otherOrg = await onCall.organization("b");
			const stranger = await fx.employee(otherOrg, "stranger", { contractType: "hourly" });
			await onCall.onCallTerms(otherOrg, stranger, { kind: "unspecified", frame: SATURDAY });
			const own = await shiftOf(org, who.employeeId, "2026-03-07", "18:00", "22:00");
			await shiftOf(org, contractor.employeeId, "2026-03-07", "18:00", "22:00");
			await shiftOf(otherOrg, stranger.employeeId, "2026-03-07", "18:00", "22:00");

			expect((await outsideFrame(org.id)).map((f) => f.subjectKey)).toEqual([`shift:${own}`]);
		});

		it("raises nothing for recorded work, with or without a shift", async () => {
			const { org, who } = await worker([slot(1, 8, 14), slot(2, 8, 14)]);
			// Unplanned work on Monday night, and Tuesday's planned call worked past its end.
			await onCall.work(org, who, { date: "2026-03-02", startTime: "18:00", endTime: "22:00" });
			await shiftOf(org, who.employeeId, "2026-03-03", "10:00", "14:00");
			await onCall.work(org, who, { date: "2026-03-03", startTime: "10:00", endTime: "16:00" });

			expect(await outsideFrame(org.id)).toEqual([]);
		});

		it("judges a planned shift that has ended, however late it was entered", async () => {
			const { org, who } = await worker(SATURDAY);
			const day = { start: "2026-02-28", endExclusive: "2026-03-01" };
			const announced = await shiftOf(org, who.employeeId, "2026-02-28", "18:00", "22:00");
			const entered = await shiftOf(org, who.employeeId, "2026-02-28", "16:00", "17:00", {
				assignmentChangedAt: Temporal.Instant.from("2026-03-01T09:00:00Z"),
			});
			const draft = await shiftOf(org, who.employeeId, "2026-02-28", "22:00", "23:30", {
				status: "draft",
				assignmentChangedAt: ANNOUNCED,
			});

			const findings = await evaluate(org.id, day);
			expect(
				findings
					.filter((f) => f.kind === "on_call_outside_frame")
					.map((f) => [f.subjectKey, f.summary.used?.value, f.acknowledgementKind])
					.toSorted((a, b) => Number(a[1]) - Number(b[1])),
			).toEqual([
				[`shift:${entered}`, 60, "on_call_outside_frame_agreement"],
				[`shift:${draft}`, 90, null],
				[`shift:${announced}`, 240, "on_call_outside_frame_agreement"],
			]);
			// A shift entered after it ended called nobody in: its notice is still not judged.
			expect(findings.some((f) => f.kind === "on_call_short_notice")).toBe(false);
		});

		it("shows the employee published calls only, with the minutes but no fingerprint", async () => {
			const { org, who } = await worker(SATURDAY);
			await shiftOf(org, who.employeeId, "2026-03-07", "18:00", "22:00");
			await shiftOf(org, who.employeeId, "2026-03-14", "18:00", "22:00", { status: "draft" });

			const status = await loadOnCallEmployeeStatus(db, {
				organizationId: org.id,
				employeeId: who.employeeId,
				timezone: org.timezone,
				now: NOW,
				audience: "restricted",
				selfView: true,
				method: "three_months",
			});

			expect(
				status.findings
					.filter((f) => f.kind === "on_call_outside_frame")
					.map((f) => [f.periodStart, f.summary.used?.value, f.inputFingerprint]),
			).toEqual([["2026-03-07", 240, null]]);
		});

		it("lists the finding for review with its agreement state", async () => {
			const { org, who } = await worker(SATURDAY);
			const shiftId = await shiftOf(org, who.employeeId, "2026-03-07", "18:00", "22:00");

			const items = await listOnCallReviewItems(db, {
				organizationId: org.id,
				timezone: org.timezone,
				now: NOW,
			});
			expect(
				items
					.filter((item) => item.finding.kind === "on_call_outside_frame")
					.map((item) => [
						item.finding.subjectKey,
						item.finding.acknowledgement?.status,
						item.terms,
					]),
			).toEqual([[`shift:${shiftId}`, "none", null]]);
		});

		it("lists each call's start and end for review, without changing what the agreement covers", async () => {
			const { org, who } = await worker(SATURDAY);
			const morning = await shiftOf(org, who.employeeId, "2026-03-07", "05:00", "07:00");
			const night = await shiftOf(org, who.employeeId, "2026-03-07", "22:00", "02:00");
			const list = (withNames?: boolean) =>
				listOnCallReviewItems(db, {
					organizationId: org.id,
					timezone: org.timezone,
					now: NOW,
					withNames,
				});

			const items = (await list()).filter((item) => item.finding.kind === "on_call_outside_frame");
			expect(new Map(items.map((item) => [item.finding.subjectKey, item.call]))).toEqual(
				new Map([
					[
						`shift:${morning}`,
						{
							start: "2026-03-07T04:00:00Z",
							end: "2026-03-07T06:00:00Z",
							timezone: "Europe/Berlin",
						},
					],
					[
						`shift:${night}`,
						{
							start: "2026-03-07T21:00:00Z",
							end: "2026-03-08T01:00:00Z",
							timezone: "Europe/Berlin",
						},
					],
				]),
			);
			expect(new Set(items.map((item) => item.finding.inputFingerprint))).toEqual(
				new Set((await outsideFrame(org.id)).map((finding) => finding.inputFingerprint)),
			);
			// Findings judged as a whole week or call carry no call of their own.
			expect(
				(await list())
					.filter((item) => item.finding.kind !== "on_call_outside_frame")
					.every((item) => item.call === null),
			).toBe(true);
			expect((await list(false)).every((item) => item.call === null)).toBe(true);
		});
	});

	describe("employee status: drafts stay with the planners", () => {
		// Wednesday of ISO week 2026-W10; the draft call is on Saturday 2026-03-07.
		const NOW = Temporal.Instant.from("2026-03-04T10:00:00Z");

		it("shows the employee no finding and no band minutes of a draft call until it is published", async () => {
			const { org, worker } = await onCallWorker();
			const draft = await onCall.shift(org, {
				employeeId: worker.employeeId,
				date: "2026-03-07",
				startTime: "09:00",
				endTime: "11:00",
				status: "draft",
			});
			const statusOf = (viewer: { audience: "full" | "restricted"; selfView: boolean }) =>
				loadOnCallEmployeeStatus(db, {
					organizationId: org.id,
					employeeId: worker.employeeId,
					timezone: org.timezone,
					now: NOW,
					method: "three_months",
					...viewer,
				}).then((status) =>
					status.findings
						.filter((f) => f.periodStart <= "2026-03-07" && f.periodEnd > "2026-03-07")
						// The terms have no frame recorded; that notice is covered above.
						.filter((f) => f.kind !== "on_call_frame_unrecorded")
						.map((f) => [f.kind, f.summary.used?.value])
						.toSorted(),
				);
			const self = { audience: "restricted", selfView: true } as const;

			// The employee sees an empty planned week: 0 of the statutory 20 hours, nothing short.
			expect(await statusOf(self)).toEqual([["on_call_weekly_under_band", 0]]);
			// Org admins and planners still judge the draft.
			const planned = [
				["on_call_short_call", 120],
				["on_call_short_notice", 2],
				["on_call_weekly_under_band", 120],
			];
			expect(await statusOf({ audience: "full", selfView: false })).toEqual(planned);
			expect(await statusOf({ audience: "restricted", selfView: false })).toEqual(planned);

			await admin.query(`UPDATE shift SET status = 'published', published_at = $2 WHERE id = $1`, [
				draft,
				new Date(NOW.epochMilliseconds),
			]);
			expect(await statusOf(self)).toEqual(planned);
		});
	});
});
