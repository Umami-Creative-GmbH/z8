/**
 * #1994, #2225: the statutory review inbox (real PostgreSQL), read as counts or as items. It
 * aggregates every review list's open findings and pending or stale acknowledgements, re-opens an
 * acknowledgement once the work or shift it documented changes, isolates a failing domain, and
 * never mixes organizations.
 */
import { Temporal } from "temporal-polyfill";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import { type FixtureEmployee, statutoryFixture } from "@/test/statutory-fixtures";
import {
	STATUTORY_DOMAINS_NOW as now,
	type StatutoryDomainsSeed,
	statutoryDomainsFixture,
} from "./__tests__/statutory-domains-fixture";
import {
	acknowledgeMinijobShortTermAndYouth,
	invalidateMinijobShortTermAndYouth,
} from "./__tests__/statutory-domains-acknowledgements";
import { minijobExceedanceItems } from "./__tests__/monthly-review-items";
import { loadStatutoryAcknowledgementHistory } from "./acknowledgement-history";
import { ARBZG_WORKING_TIME_UNJUDGED_NOTICE } from "./arbzg-working-time/review-list";
import {
	recordMaternityLimitsPeriod,
	recordMaternityWorkBan,
} from "./maternity/protection-records";
import { acknowledgeMinijobExceedance } from "./minijob/acknowledge-minijob-exceedance";
import { acknowledgeOnCallShortNotice } from "./on-call/acknowledge";
import { loadOnCallEmployeeStatus } from "./on-call/views";
import { type StatutoryReviewDomain, statutoryReviewDomains } from "./review-domains";
import { loadStatutoryReviewInbox } from "./review-inbox";
import { reviewItemsWith } from "./review-items";
import { statutoryReviewWindow } from "./review-window";
import { evaluateStatutoryScheduleFindings } from "./scheduling/evaluate";
import { shortTermFixture } from "./short-term/__tests__/short-term-fixture";
import { shortTermScheduleContributor } from "./short-term/contributor";
import { statutoryReviewLists } from "./review-lists";
import { acknowledgeWorkingStudentFinding } from "./working-student/views";

const timezone = "Europe/Berlin";

describe("statutory review inbox (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t1994-inbox");
	const domains = statutoryDomainsFixture(admin, fx);

	/** One domain's items, as Reviews & Conflicts lists them with resolved ones. */
	const reviewsOf = async (organizationId: string, domain: StatutoryReviewDomain) =>
		(
			await loadStatutoryReviewInbox(db, {
				organizationId,
				now,
				read: { domains: [domain], includeResolved: true },
			})
		).items;
	const workingStudentWeeks = async (organizationId: string) =>
		reviewItemsWith(await reviewsOf(organizationId, "working_student"), "working_student_week");
	const onCallFindings = async (organizationId: string) =>
		reviewItemsWith(await reviewsOf(organizationId, "on_call"), "on_call_finding");

	beforeEach(async () => {
		await fx.cleanup();
		domains.reset();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});
	afterAll(fx.cleanup);

	/** A protected employee in a limits period working 19:00–22:00 on 25 November (#2119). */
	async function eveningWork(seed: StatutoryDomainsSeed): Promise<FixtureEmployee> {
		const who = await fx.employee(seed.org, "a-protected");
		await fx.membership(seed.org, who, "member");
		await recordMaternityLimitsPeriod(db, {
			organizationId: seed.org.id,
			employeeId: who.employeeId,
			actorUserId: seed.owner.userId,
			startsOn: "2026-11-01",
			endsOn: "2027-03-31",
		});
		await domains.shift(seed.org, {
			employeeId: who.employeeId,
			date: "2026-11-25",
			startTime: "19:00",
			endTime: "22:00",
		});
		return who;
	}

	it("counts and lists maternity protection: evening work to acknowledge, a work ban to act on", async () => {
		const seed = await domains.seed("a");
		const evening = await eveningWork(seed);
		const banned = await fx.employee(seed.org, "a-banned");
		await recordMaternityWorkBan(db, {
			organizationId: seed.org.id,
			employeeId: banned.employeeId,
			actorUserId: seed.owner.userId,
			banKind: "mandatory",
			startsOn: "2026-11-01",
			endsOn: "2027-03-31",
		});
		await domains.shift(seed.org, {
			employeeId: banned.employeeId,
			date: "2026-11-26",
			startTime: "08:00",
			endTime: "12:00",
		});

		const counts = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: "counts",
		});
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: { domains: ["maternity_protection"] },
		});

		// Only the evening work is pending: the ban and the missing contractual hours cannot be
		// acknowledged, so they are open but never pending.
		const summary = {
			domain: "maternity_protection",
			status: "loaded",
			critical: 2,
			warning: 1,
			pendingAcknowledgements: 1,
			staleAcknowledgements: 0,
		};
		expect(counts.domains).toContainEqual(summary);
		expect(inbox.domains).toEqual([summary]);
		expect(inbox.items).toEqual([
			expect.objectContaining({
				employeeId: evening.employeeId,
				kind: "muschg_evening_work",
				severity: "critical",
				listed: "review",
				acknowledgeable: true,
				acknowledgementKind: "maternity_evening_exception",
				acknowledgementStatus: "none",
				employeeName: expect.stringContaining("protected"),
				detail: {
					type: "maternity_evening_exception",
					minutes: 120,
					from: new Date("2026-11-25T19:00:00Z"),
					until: new Date("2026-11-25T21:00:00Z"),
					timezone,
					ended: false,
					// Today: the work is a week ahead.
					latestApplicationDay: "2026-11-18",
					acknowledgements: [],
				},
			}),
			expect.objectContaining({
				employeeId: banned.employeeId,
				kind: "muschg_work_ban",
				severity: "critical",
				listed: "monitor",
				acknowledgeable: false,
				acknowledgementStatus: null,
				employeeName: expect.stringContaining("banned"),
				detail: { type: "maternity_limit", limit: "muschg_work_ban" },
			}),
			expect.objectContaining({
				employeeId: evening.employeeId,
				kind: "muschg_weekly_hours_missing",
				severity: "warning",
				listed: "monitor",
				acknowledgeable: false,
				detail: { type: "maternity_limit", limit: "muschg_weekly_hours_missing" },
			}),
		]);
	});

	it("presents Youth & Apprentice with typed detail: the target to document, or Scheduling's warning", async () => {
		const seed = await domains.seed("a");
		const read = () =>
			loadStatutoryReviewInbox(db, {
				organizationId: seed.org.id,
				now,
				read: { domains: ["youth_apprentice"] },
			});

		const { items } = await read();

		expect(items).toEqual([
			expect.objectContaining({
				kind: "jarbschg_saturday_work",
				listed: "review",
				inputFingerprint: expect.stringMatching(/^v1:/),
				detail: {
					type: "jarbschg_sector_exception",
					target: {
						employeeId: seed.minor.employeeId,
						findingKind: "jarbschg_saturday_work",
						subjectKey: `shift:${seed.saturdayShiftId}`,
						periodStart: "2026-11-21",
					},
					used: { unit: "days", value: 1 },
				},
			}),
			expect.objectContaining({
				kind: "bbig_release_day_shift",
				listed: "monitor",
				detail: {
					type: "scheduling_limit",
					warning: expect.objectContaining({
						statutoryKind: "bbig_release_day_shift",
						releaseDay: "2026-11-24",
					}),
				},
			}),
		]);

		// Nobody's name on record: the employee id stands in.
		await admin.query(
			`UPDATE "user" SET name = '', first_name = NULL, last_name = NULL, email = '' WHERE id = $1`,
			[seed.minor.userId],
		);
		expect((await read()).items[0].employeeName).toBe(seed.minor.employeeId);
	});

	it("presents Minijob exceedances and Berufsmäßigkeit prompts with the figures judged, newest month first", async () => {
		const seed = await domains.seed("a");
		// 45 h at 15 EUR/h in March as in November, with 100 EUR from another Minijob since November.
		await domains.monthWork(seed.org, seed.mini, "2026-03", 2700);
		// Four 8-hour December shifts at 15 EUR/h: 580 EUR with the other Minijob, near the limit.
		for (const date of ["01", "02", "03", "04"]) {
			await domains.shift(seed.org, {
				employeeId: seed.mini.employeeId,
				date: `2026-12-${date}`,
				startTime: "08:00",
				endTime: "16:00",
			});
		}
		// Six of them for the seasonal worker.
		for (const date of ["01", "02", "03", "04", "07", "08"]) {
			await domains.shift(seed.org, {
				employeeId: seed.seasonal.employeeId,
				date: `2026-12-${date}`,
				startTime: "08:00",
				endTime: "16:00",
			});
		}
		await admin.query(
			`INSERT INTO employee_statutory_offset (organization_id, employee_id, offset_kind,
				valid_from_date, amount_cents, currency, note, created_by)
			 VALUES ($1, $2, 'external_minijob_monthly_earnings', '2026-11-01', 10000, 'EUR', 'Other Minijob', $3)`,
			[seed.org.id, seed.mini.employeeId, seed.owner.userId],
		);

		const { items } = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: { domains: ["minijob", "short_term"] },
		});

		expect(
			items
				.filter((item) => item.listed === "review")
				.map((item) => [item.employeeId, item.subjectKey, item.detail]),
		).toEqual([
			[
				seed.mini.employeeId,
				"2026-11",
				{
					type: "minijob_exceedance",
					exceedance: "unacknowledged",
					totalCents: 77_500,
					capCents: 60_300,
					doubleCapCents: 120_600,
					externalCents: 10_000,
					priorExceedanceMonths: ["2026-03"],
					documentedReason: null,
				},
			],
			[
				seed.mini.employeeId,
				"2026-03",
				expect.objectContaining({ totalCents: 67_500, priorExceedanceMonths: [] }),
			],
			[
				seed.seasonal.employeeId,
				"2026-12",
				expect.objectContaining({ totalCents: 72_000, earnedCents: 0, plannedCents: 72_000 }),
			],
			[
				seed.seasonal.employeeId,
				"2026-11",
				{
					type: "short_term_berufsmaessigkeit",
					currency: "EUR",
					totalCents: 67_500,
					earnedCents: 67_500,
					plannedCents: 0,
					capCents: 60_300,
					// 15 minutes at 15 EUR/h.
					materialRiseCents: 375,
					documentedReason: null,
				},
			],
		]);
		// What is to document comes before the limits to act on.
		expect(
			items
				.filter((item) => item.reviewDomain === "minijob")
				.map((item) => [item.listed, item.subjectKey]),
		).toEqual([
			["review", "2026-11"],
			["review", "2026-03"],
			["monitor", "2026-12"],
		]);
	});

	it("presents on-call and working-student findings with typed detail: what to document and the figures judged", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const read = (includeResolved = false) =>
			loadStatutoryReviewInbox(db, {
				organizationId,
				now,
				read: { domains: ["on_call", "working_student"], includeResolved },
			});

		const { items } = await read();

		const [week] = reviewItemsWith(items, "working_student_week");
		expect(week).toMatchObject({
			kind: "working_student_lecture_week",
			acknowledgeable: true,
			detail: {
				type: "working_student_week",
				target: {
					employeeId: seed.student.employeeId,
					findingKind: "working_student_lecture_week",
					weekStart: "2026-11-09",
				},
				// Five weekdays of 5.5 hours, against 20 hours.
				figures: {
					used: { unit: "minutes", value: 1650 },
					limit: { unit: "minutes", value: 1200 },
				},
				documentedReason: null,
			},
		});
		const onCall = reviewItemsWith(items, "on_call_finding");
		const notice = onCall.find((item) => item.kind === "on_call_short_notice");
		expect(notice).toMatchObject({
			acknowledgeable: true,
			detail: {
				type: "on_call_finding",
				agreement: {
					findingKind: "on_call_short_notice",
					target: { shiftId: seed.onCallShiftId },
				},
				// Announced on Wednesday for Friday: one full day, four are required.
				figures: { used: { unit: "days", value: 1 }, limit: { unit: "days", value: 4 } },
				call: { start: "2026-11-20T07:00:00Z", end: "2026-11-20T11:00:00Z", timezone },
				terms: null,
				documentedReason: null,
			},
		});
		// A finished week nobody was called in: the band's figures, nothing to agree to.
		expect(onCall.find((item) => item.subjectKey === "2026-W46")).toMatchObject({
			kind: "on_call_weekly_under_band",
			acknowledgeable: false,
			detail: {
				agreement: null,
				figures: { used: { unit: "minutes", value: 0 }, limit: { unit: "minutes", value: 240 } },
				call: null,
				terms: null,
			},
		});
		// Every on-call row, the earliest first; the notice of terms without a frame among them.
		expect(onCall.map((item) => item.periodStart)).toEqual(
			onCall.map((item) => item.periodStart).toSorted(),
		);
		expect(onCall.find((item) => item.kind === "on_call_frame_unrecorded")?.detail).toMatchObject({
			agreement: null,
			terms: { validFrom: "2026-01-01", validUntil: null },
		});
		expect(onCall.length + 1).toBe(items.length);

		await acknowledgeOnCallShortNotice(db, {
			organizationId,
			actorUserId: seed.owner.userId,
			now,
			target: { shiftId: seed.onCallShiftId },
			expectedFingerprint: notice?.inputFingerprint ?? "",
			evidence: { reason: "The employee agreed by phone" },
		});
		expect((await read()).items.map((item) => item.id)).not.toContain(notice?.id);
		expect((await read(true)).items.find((item) => item.id === notice?.id)).toMatchObject({
			acknowledgementStatus: "current",
			detail: { documentedReason: "The employee agreed by phone" },
		});
	});

	it("offers no agreement for a call deleted after it was judged: on-call is unavailable until read again", async () => {
		const seed = await domains.seed("a");
		const load = () =>
			loadStatutoryReviewInbox(db, {
				organizationId: seed.org.id,
				now,
				read: { domains: ["on_call"] },
			});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const list = statutoryReviewLists.on_call;
		const { present } = list;
		if (!present) throw new Error("on-call presents its subjects");
		vi.spyOn(list, "present").mockImplementationOnce(async (ctx, subjects) => {
			await admin.query("DELETE FROM shift WHERE id = $1", [seed.onCallShiftId]);
			return present.call(list, ctx, subjects);
		});

		expect(await load()).toMatchObject({ unpresentedDomains: ["on_call"], items: [] });

		const again = await load();
		expect(again.unpresentedDomains).toEqual([]);
		expect(again.items.length).toBeGreaterThan(0);
		expect(again.items.map((item) => item.kind)).not.toContain("on_call_short_notice");
	});

	it("lists working-student weeks most severe first, then the latest week", async () => {
		const seed = await domains.seed("a");
		// Recorded work above 20 hours is critical, as the seeded week of 9 November; planned work warns.
		await domains.workWeekdays(seed.org, seed.student, "2026-10-19", "08:00", "13:30");
		for (const date of ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]) {
			await domains.shift(seed.org, {
				employeeId: seed.student.employeeId,
				date,
				startTime: "08:00",
				endTime: "15:00",
			});
		}

		const { items } = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: { domains: ["working_student"] },
		});

		expect(items.map((item) => [item.severity, item.periodStart])).toEqual([
			["critical", "2026-11-09"],
			["critical", "2026-10-19"],
			["warning", "2026-11-30"],
		]);
	});

	it("reports a domain whose detail cannot be presented, its counts unaffected and no row dropped alone", async () => {
		const seed = await domains.seed("a");
		const read = { domains: ["minijob", "youth_apprentice"] } as const;
		const load = () => loadStatutoryReviewInbox(db, { organizationId: seed.org.id, now, read });
		const before = await load();
		expect(before.unpresentedDomains).toEqual([]);
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const youth = statutoryReviewLists.youth_apprentice;
		const { present } = youth;
		if (!present) throw new Error("Youth & Apprentice presents its subjects");

		const misses = vi
			.spyOn(youth, "present")
			.mockImplementation(async (ctx, subjects) => present.call(youth, ctx, subjects.slice(1)));
		const missed = await load();
		misses.mockRejectedValue(new Error(`employee ${seed.minor.employeeId}`));
		const failed = await load();

		for (const inbox of [missed, failed]) {
			expect(inbox.unpresentedDomains).toEqual(["youth_apprentice"]);
			expect(inbox.domains).toEqual(before.domains);
			expect(inbox.items).toEqual(before.items.filter((item) => item.reviewDomain === "minijob"));
		}
		expect(log.mock.calls).toEqual([
			["[statutory-review-inbox] A review list failed to present", { domain: "youth_apprentice" }],
			["[statutory-review-inbox] A review list failed to present", { domain: "youth_apprentice" }],
		]);
	});

	it("counts the working-time average's exceeded weeks and lists its unjudged weeks as notices only", async () => {
		const seed = await domains.seed("a");
		const org = seed.org;
		// A night worker's ten-hour nights over the four weeks through 2026-W46.
		const nights = await fx.employee(org, "a-nights", { birthday: "1990-01-01" });
		await domains.onCall.regularTerms(org, nights);
		await admin.query(
			`UPDATE employee_employment_history SET arbzg_night_worker = true WHERE employee_id = $1`,
			[nights.employeeId],
		);
		for (
			let day = parsePlainDate("2026-10-19");
			day.toString() <= "2026-11-13";
			day = day.add({ days: 1 })
		) {
			if (day.dayOfWeek > 5) continue;
			await domains.onCall.work(org, nights, {
				date: day.toString(),
				startTime: "21:00",
				endTime: "07:00",
			});
		}
		// Recorded work whose stored minutes disagree with its interval cannot be allocated to days.
		const [torn, broken] = [
			await fx.employee(org, "a-torn", { birthday: "1990-01-01" }),
			await fx.employee(org, "a-broken", { birthday: "1990-01-01" }),
		];
		for (const who of [torn, broken]) {
			await domains.onCall.regularTerms(org, who);
			await domains.onCall.work(org, who, {
				date: "2026-11-10",
				startTime: "22:00",
				endTime: "06:00",
				durationMinutes: 420,
			});
		}

		const counts = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now,
			read: "counts",
		});
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now,
			read: { domains: ["arbzg_working_time"] },
		});

		const summary = {
			domain: "arbzg_working_time",
			status: "loaded",
			critical: 1,
			warning: 0,
			pendingAcknowledgements: 1,
			staleAcknowledgements: 0,
		};
		expect(counts.domains).toContainEqual(summary);
		expect(inbox.domains).toEqual([summary]);
		expect(inbox.items).toEqual([
			expect.objectContaining({
				reviewDomain: "arbzg_working_time",
				employeeId: nights.employeeId,
				subjectKey: "2026-W46",
				acknowledgeable: true,
				acknowledgementStatus: "none",
				detail: {
					type: "arbzg_working_time_average",
					target: { employeeId: nights.employeeId, weekStart: "2026-11-09" },
					average: expect.objectContaining({
						rule: "night_worker",
						windowStart: "2026-10-19",
						windowEnd: "2026-11-15",
						workedMinutes: 12_000,
						limitMinutes: 11_520,
					}),
					acknowledgementReason: null,
				},
			}),
		]);
		// By name, whatever order their ids come in.
		expect(inbox.notices).toEqual(
			[
				{ who: broken, name: "broken" },
				{ who: torn, name: "torn" },
			].map(({ who, name }) => ({
				reviewDomain: "arbzg_working_time",
				kind: ARBZG_WORKING_TIME_UNJUDGED_NOTICE,
				employeeId: who.employeeId,
				employeeName: expect.stringContaining(name),
				subjectKeys: expect.arrayContaining(["2026-W46"]),
			})),
		);
		expect(counts.notices).toEqual([]);
	});

	it("lists Sunday rest earliest first and the working-time average newest week first, then by name", async () => {
		const org = await domains.onCall.organization("order");
		const [zoe, adam] = [
			await fx.employee(org, "zoe", { birthday: "1990-01-01" }),
			await fx.employee(org, "adam", { birthday: "1990-01-01" }),
		];
		for (const who of [zoe, adam]) {
			await domains.onCall.regularTerms(org, who);
			// Twelve hours on every day of eight months: no Sunday is replaced, every week exceeded.
			for (
				let day = parsePlainDate("2026-04-01");
				day.toString() < "2026-11-18";
				day = day.add({ days: 1 })
			) {
				await domains.onCall.work(org, who, {
					date: day.toString(),
					startTime: "07:00",
					endTime: "19:00",
				});
			}
		}

		const { items } = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now,
			read: { domains: ["sunday_holiday_rest", "arbzg_working_time"] },
		});

		const listed = (domain: string) =>
			items
				.filter((item) => item.reviewDomain === domain)
				.map((item) => [item.periodStart, item.subjectKey, item.employeeId]);
		const both = (periodStart: string, subjectKey: string) =>
			[adam, zoe].map((who) => [periodStart, subjectKey, who.employeeId]);
		expect(listed("sunday_holiday_rest").slice(0, 4)).toEqual([
			...both("2026-01-01", "2026"),
			...both("2026-11-01", "2026-11-01"),
		]);
		expect(listed("arbzg_working_time").slice(0, 4)).toEqual([
			...both("2026-06-08", "2026-W47"),
			...both("2026-06-01", "2026-W46"),
		]);
	});

	it("judges short-term allowances as Scheduling judges the horizon, from the one evaluation", async () => {
		const org = await domains.onCall.organization("allowance");
		const owner = await fx.employee(org, "allowance-owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
		const st = shortTermFixture(admin, async () => owner);
		/** Short-term since January: 63 prior days and one worked day of the 70 allowed. */
		const nearTheLimit = async (key: string) => {
			const who = await fx.employee(org, key, { contractType: "hourly" });
			await st.terms(who, { from: "2026-01-01" });
			await st.priorShortTerm(who, "prior_short_term_work_days", 2026, 63);
			await st.work(org, who, "2026-03-02");
			return who;
		};
		const shortTerm = await nearTheLimit("allowance-short-term");
		// Regular terms from July: no horizon day is short-term, so no allowance is judged.
		const moved = await nearTheLimit("allowance-moved");
		await st.terms(moved, { from: "2026-07-01", profile: "regular" });
		// Agricultural from 20 November, after the last worked day: the horizon's 90 days govern.
		const farm = await nearTheLimit("allowance-farm");
		await admin.query(
			`INSERT INTO agricultural_declaration (organization_id, employee_id, period_id, effective_from,
				establishment_number, eligible)
			 SELECT organization_id, employee_id, id, '2026-11-20', '12345678', true
			 FROM employee_employment_period WHERE organization_id = $1 AND employee_id = $2`,
			[org.id, farm.employeeId],
		);

		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now,
			read: { domains: ["short_term"] },
		});
		const scheduling = await evaluateStatutoryScheduleFindings(
			db,
			{
				organizationId: org.id,
				timezone,
				window: statutoryReviewWindow(parsePlainDate("2026-11-18")),
				employeeIds: [shortTerm, moved, farm].map((who) => who.employeeId),
				now,
			},
			[shortTermScheduleContributor],
		);

		const allowances = inbox.items.filter((item) => item.listed === "monitor");
		expect(
			allowances.map((item) => [item.employeeId, item.kind, item.severity, item.subjectKey]),
		).toEqual([[shortTerm.employeeId, "short_term_work_days", expect.any(String), "2026"]]);
		// The page words each from the warning Scheduling shows.
		expect(allowances.map((item) => item.detail)).toEqual(
			scheduling.map((warning) => ({ type: "scheduling_limit", warning })),
		);
	});

	it("reads the chosen domains only", async () => {
		const seed = await domains.seed("a");

		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: { domains: ["on_call", "working_student"] },
		});

		expect(inbox.timezone).toBe(timezone);
		expect(inbox.today).toBe("2026-11-18");
		// In the registry's order, whatever the order asked for.
		expect(inbox.domains.map((summary) => summary.domain)).toEqual(["working_student", "on_call"]);
		expect(inbox.items.length).toBeGreaterThan(0);
		expect(
			inbox.items.every((item) => ["on_call", "working_student"].includes(item.reviewDomain)),
		).toBe(true);
	});

	it("reports one failing review list unavailable, counts the others and logs the domain only", async () => {
		const seed = await domains.seed("a");
		const before = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: "counts",
		});
		const reason = new Error(`employee ${seed.caller.employeeId} could not be judged`);
		vi.spyOn(statutoryReviewLists.on_call, "judge").mockRejectedValue(reason);
		const log = vi.spyOn(console, "error").mockImplementation(() => {});

		const counts = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: "counts",
		});
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: {},
		});

		const unavailable = {
			domain: "on_call",
			status: "unavailable",
			critical: 0,
			warning: 0,
			pendingAcknowledgements: 0,
			staleAcknowledgements: 0,
		};
		expect(counts.domains).toEqual(
			before.domains.map((summary) => (summary.domain === "on_call" ? unavailable : summary)),
		);
		expect(inbox.domains).toEqual(counts.domains);
		expect(inbox.items.some((item) => item.reviewDomain === "on_call")).toBe(false);
		expect(inbox.items.some((item) => item.reviewDomain === "minijob")).toBe(true);
		expect(log.mock.calls).toEqual([
			["[statutory-review-inbox] A review list failed to load", { domain: "on_call" }],
			["[statutory-review-inbox] A review list failed to load", { domain: "on_call" }],
		]);
		expect(JSON.stringify(log.mock.calls)).not.toContain(seed.caller.employeeId);
	});

	it("reads every domain for counts", async () => {
		const seed = await domains.seed("a");
		const counts = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: "counts",
		});
		expect(counts.domains.map((summary) => summary.domain)).toEqual([...statutoryReviewDomains]);
	});

	it("aggregates open findings and pending acknowledgements of every statutory domain", async () => {
		const seed = await domains.seed("a");

		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: seed.org.id,
			now,
			read: {},
		});

		expect(inbox.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reviewDomain: "minijob",
					employeeId: seed.mini.employeeId,
					kind: "minijob_monthly_cap",
					subjectKey: "2026-11",
					severity: "critical",
					acknowledgementStatus: "none",
					acknowledgeable: true,
					listed: "review",
				}),
				expect.objectContaining({
					reviewDomain: "short_term",
					employeeId: seed.seasonal.employeeId,
					kind: "short_term_berufsmaessigkeit_check",
					subjectKey: "2026-11",
					acknowledgementStatus: "none",
					listed: "review",
				}),
				expect.objectContaining({
					reviewDomain: "working_student",
					employeeId: seed.student.employeeId,
					subjectKey: "2026-W46",
					acknowledgementStatus: "none",
					listed: "review",
				}),
				expect.objectContaining({
					reviewDomain: "on_call",
					employeeId: seed.caller.employeeId,
					kind: "on_call_short_notice",
					subjectKey: `shift:${seed.onCallShiftId}`,
					acknowledgementStatus: "none",
					listed: "review",
				}),
				expect.objectContaining({
					reviewDomain: "youth_apprentice",
					domain: "youth_protection",
					employeeId: seed.minor.employeeId,
					kind: "jarbschg_saturday_work",
					subjectKey: `shift:${seed.saturdayShiftId}`,
					severity: "critical",
					acknowledgementStatus: "none",
					listed: "review",
				}),
				expect.objectContaining({
					reviewDomain: "youth_apprentice",
					domain: "apprenticeship",
					employeeId: seed.learner.employeeId,
					kind: "bbig_release_day_shift",
					periodStart: "2026-11-24",
					// An adult apprentice's release conflict warns; it cannot be acknowledged.
					severity: "warning",
					acknowledgementStatus: null,
					acknowledgeable: false,
					listed: "monitor",
				}),
				expect.objectContaining({
					reviewDomain: "sunday_holiday_rest",
					domain: "sunday_holiday_rest",
					employeeId: seed.sundayWorker.employeeId,
					kind: "arbzg_free_sundays_annual",
					subjectKey: "2026",
					severity: "critical",
					acknowledgementStatus: "none",
					acknowledgeable: true,
					listed: "review",
					provisional: false,
				}),
			]),
		);
		const summary = Object.fromEntries(inbox.domains.map((domain) => [domain.domain, domain]));
		for (const domain of [
			"minijob",
			"short_term",
			"working_student",
			"on_call",
			"sunday_holiday_rest",
		] as const) {
			expect(summary[domain]).toMatchObject({
				status: "loaded",
				pendingAcknowledgements: 1,
				staleAcknowledgements: 0,
			});
		}
		expect(summary.minijob).toMatchObject({ critical: 1 });
		expect(summary.sunday_holiday_rest).toMatchObject({ critical: 1, warning: 0 });
		expect(summary.youth_apprentice).toMatchObject({
			status: "loaded",
			critical: 1,
			warning: 1,
			pendingAcknowledgements: 1,
			staleAcknowledgements: 0,
		});
		// Nobody without a finding appears.
		expect(inbox.items.map((item) => item.employeeId)).not.toContain(seed.owner.employeeId);
	});

	it("re-opens an acknowledgement as stale once newer work or a changed shift invalidates it", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const [week] = await workingStudentWeeks(organizationId);
		await acknowledgeWorkingStudentFinding(db, {
			organizationId,
			actorUserId: seed.owner.userId,
			now,
			target: week.detail.target,
			expectedFingerprint: week.inputFingerprint,
			evidence: { reason: "Exam-free project week confirmed by the university" },
		});
		const notice = (await onCallFindings(organizationId)).find(
			(item) => item.kind === "on_call_short_notice",
		);
		await acknowledgeOnCallShortNotice(db, {
			organizationId,
			actorUserId: seed.owner.userId,
			now,
			target: { shiftId: seed.onCallShiftId },
			expectedFingerprint: notice?.inputFingerprint ?? "",
			evidence: { reason: "The employee agreed by phone" },
		});

		const documented = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		const ids = (inbox: typeof documented) => inbox.items.map((item) => item.id);
		expect(ids(documented)).not.toContain(week.id);
		expect(ids(documented)).not.toContain(notice?.id);
		expect(documented.domains).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					domain: "working_student",
					pendingAcknowledgements: 0,
					staleAcknowledgements: 0,
				}),
				expect.objectContaining({
					domain: "on_call",
					pendingAcknowledgements: 0,
					staleAcknowledgements: 0,
				}),
			]),
		);
		// "Show resolved" still lists them, as documented.
		const resolved = await loadStatutoryReviewInbox(db, {
			organizationId,
			now,
			read: { includeResolved: true },
		});
		expect(resolved.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: week.id, acknowledgementStatus: "current" }),
				expect.objectContaining({ id: notice?.id, acknowledgementStatus: "current" }),
			]),
		);

		// Newer work in the documented week, and the planner moves the call-in's end.
		await domains.workWeekdays(seed.org, seed.student, "2026-11-09", "14:00", "16:00");
		await admin.query(
			`UPDATE shift SET end_time = '13:00', assignment_changed_at = $2 WHERE id = $1`,
			[seed.onCallShiftId, new Date("2026-11-18T09:00:00Z")],
		);

		const reopened = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		expect(reopened.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: week.id, acknowledgementStatus: "stale" }),
				expect.objectContaining({ id: notice?.id, acknowledgementStatus: "stale" }),
			]),
		);
		expect(reopened.domains).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ domain: "working_student", staleAcknowledgements: 1 }),
				expect.objectContaining({ domain: "on_call", staleAcknowledgements: 1 }),
			]),
		);
	});

	it("re-opens Minijob, short-term and JArbSchG acknowledgements as stale once newer work or a changed shift invalidates them", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const { saturdayFindingId } = await acknowledgeMinijobShortTermAndYouth(seed);
		const itemOf = (inbox: Awaited<ReturnType<typeof loadStatutoryReviewInbox>>) => ({
			minijob: inbox.items.find(
				(item) => item.employeeId === seed.mini.employeeId && item.subjectKey === "2026-11",
			),
			shortTerm: inbox.items.find(
				(item) =>
					item.employeeId === seed.seasonal.employeeId &&
					item.kind === "short_term_berufsmaessigkeit_check",
			),
			youth: inbox.items.find((item) => item.id === saturdayFindingId),
		});

		const documented = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		expect(itemOf(documented)).toEqual({
			minijob: undefined,
			shortTerm: undefined,
			youth: undefined,
		});
		for (const domain of ["minijob", "short_term", "youth_apprentice"] as const) {
			expect(documented.domains).toContainEqual(
				expect.objectContaining({ domain, pendingAcknowledgements: 0, staleAcknowledgements: 0 }),
			);
		}

		await invalidateMinijobShortTermAndYouth(admin, domains, seed);

		const reopened = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		expect(itemOf(reopened)).toEqual({
			minijob: expect.objectContaining({
				reviewDomain: "minijob",
				acknowledgeable: true,
				acknowledgementStatus: "stale",
			}),
			shortTerm: expect.objectContaining({
				reviewDomain: "short_term",
				acknowledgementStatus: "stale",
			}),
			youth: expect.objectContaining({
				reviewDomain: "youth_apprentice",
				acknowledgementStatus: "stale",
			}),
		});
		for (const domain of ["minijob", "short_term", "youth_apprentice"] as const) {
			expect(reopened.domains).toContainEqual(
				expect.objectContaining({ domain, pendingAcknowledgements: 0, staleAcknowledgements: 1 }),
			);
		}
	});

	it("reports a Minijob acknowledgement as no longer applying, not stale, once the month went above twice the limit", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const employeeId = seed.mini.employeeId;
		await acknowledgeMinijobShortTermAndYouth(seed);
		// 40 more hours: 85 h at 15 EUR/h is 1,275 EUR, above twice the 603 EUR limit.
		for (const date of ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12"]) {
			await domains.work(seed.org, seed.mini, date, 600);
		}

		const [november] = (
			await minijobExceedanceItems({ organizationId, now, includeResolved: true })
		).filter((review) => review.employeeId === employeeId && review.subjectKey === "2026-11");
		expect(november).toMatchObject({
			acknowledgeable: false,
			acknowledgementStatus: "no_longer_applies",
			detail: {
				exceedance: "over_double_cap",
				totalCents: 127_500,
				documentedReason: "Covered a sick colleague",
			},
		});
		const inbox = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		expect(inbox.items).toContainEqual(
			expect.objectContaining({
				reviewDomain: "minijob",
				employeeId,
				subjectKey: "2026-11",
				severity: "critical",
				acknowledgeable: false,
				acknowledgementStatus: "no_longer_applies",
			}),
		);
		expect(inbox.domains).toContainEqual(
			expect.objectContaining({
				domain: "minijob",
				critical: 1,
				pendingAcknowledgements: 0,
				staleAcknowledgements: 0,
			}),
		);
		// The history marks the recorded acknowledgement as no longer applying, not invalidated.
		const history = await loadStatutoryAcknowledgementHistory(db, {
			organizationId,
			subject: {
				employeeId,
				kind: "minijob_unforeseeable_exceedance",
				findingKind: "minijob_monthly_cap",
				subjectKey: "2026-11",
			},
			currentInputFingerprint: november.inputFingerprint,
			currentStatus: november.acknowledgementStatus ?? "none",
		});
		expect(history).toEqual([
			expect.objectContaining({ reason: "Covered a sick colleague", state: "no_longer_applies" }),
		]);
	});

	it("shows an acknowledgement's audited history: who, when, why, legal note, current or invalidated", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const weekOf = async () => (await workingStudentWeeks(organizationId))[0];
		const first = await weekOf();
		const acknowledge = (finding: typeof first, reason: string, legalNote: string | null) =>
			acknowledgeWorkingStudentFinding(db, {
				organizationId,
				actorUserId: seed.owner.userId,
				now,
				target: finding.detail.target,
				expectedFingerprint: finding.inputFingerprint,
				evidence: { reason, legalNote },
			});
		await acknowledge(first, "Project week", "§ 8 SGB IV");
		await domains.workWeekdays(seed.org, seed.student, "2026-11-09", "14:00", "15:00");
		const second = await weekOf();
		await acknowledge(second, "Project week, extended", null);
		const subject = {
			employeeId: seed.student.employeeId,
			kind: "working_student_over_20h_week" as const,
			findingKind: second.kind,
			subjectKey: second.subjectKey,
		};

		const current = await loadStatutoryAcknowledgementHistory(db, {
			organizationId,
			subject,
			currentInputFingerprint: second.inputFingerprint,
			currentStatus: "current",
		});
		expect(current).toEqual([
			expect.objectContaining({
				reason: "Project week, extended",
				legalNote: null,
				acknowledgedByName: "a-owner",
				state: "current",
			}),
			expect.objectContaining({
				reason: "Project week",
				legalNote: "§ 8 SGB IV",
				acknowledgedByName: "a-owner",
				state: "superseded",
			}),
		]);
		expect(current[0].acknowledgedAt.getTime()).toBeGreaterThanOrEqual(
			current[1].acknowledgedAt.getTime(),
		);

		// More work after the second acknowledgement: the newest one is invalidated.
		await domains.workWeekdays(seed.org, seed.student, "2026-11-09", "15:00", "16:00");
		const third = await weekOf();
		expect(third.acknowledgementStatus).toBe("stale");
		const stale = await loadStatutoryAcknowledgementHistory(db, {
			organizationId,
			subject,
			currentInputFingerprint: third.inputFingerprint,
			currentStatus: "stale",
		});
		expect(stale.map((row) => row.state)).toEqual(["stale", "superseded"]);
		// Never the fingerprint itself: it is not needed to read the history.
		expect(JSON.stringify(stale)).not.toContain(second.inputFingerprint);

		// Another organization's admin reads nothing of it.
		const other = await fx.organization("other");
		expect(
			await loadStatutoryAcknowledgementHistory(db, {
				organizationId: other.id,
				subject,
				currentInputFingerprint: third.inputFingerprint,
				currentStatus: "stale",
			}),
		).toEqual([]);
	});

	it("keeps an acknowledged Minijob month open and critical once it became a third exceedance", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const employeeId = seed.mini.employeeId;
		// 45 h at 15 EUR/h: March 2026 is the first exceedance, so it can be acknowledged.
		await domains.monthWork(seed.org, seed.mini, "2026-03", 2700);
		const marchOf = async () =>
			(await minijobExceedanceItems({ organizationId, now, includeResolved: true })).find(
				(review) => review.employeeId === employeeId && review.subjectKey === "2026-03",
			);
		const shown = await marchOf();
		await acknowledgeMinijobExceedance(db, {
			organizationId,
			actorUserId: seed.owner.userId,
			now,
			target: { employeeId, month: "2026-03" },
			expectedFingerprint: shown?.inputFingerprint ?? "",
			evidence: {
				reason: "Covered a sick colleague",
				shownTotalCents: shown?.detail.totalCents ?? 0,
			},
		});
		const documented = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		expect(documented.items.map((item) => item.subjectKey)).not.toContain("2026-03");

		// Exceedances recorded later in January and February make March the third in 12 months.
		await domains.monthWork(seed.org, seed.mini, "2026-01", 2700);
		await domains.monthWork(seed.org, seed.mini, "2026-02", 2700);

		const march = await marchOf();
		expect(march).toMatchObject({
			severity: "critical",
			detail: { exceedance: "too_many_exceedances" },
		});
		// The acknowledgement still matches March's own figures, but it no longer documents it.
		expect(march?.acknowledgementStatus).toBe("no_longer_applies");
		const inbox = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });
		expect(inbox.items).toContainEqual(
			expect.objectContaining({
				reviewDomain: "minijob",
				employeeId,
				subjectKey: "2026-03",
				severity: "critical",
				acknowledgeable: false,
				acknowledgementStatus: "no_longer_applies",
			}),
		);
		// January, February, March and November exceed the cap; none is documented.
		expect(inbox.domains).toContainEqual(
			expect.objectContaining({
				domain: "minijob",
				critical: 4,
				pendingAcknowledgements: 2,
				staleAcknowledgements: 0,
			}),
		);

		const history = await loadStatutoryAcknowledgementHistory(db, {
			organizationId,
			subject: {
				employeeId,
				kind: "minijob_unforeseeable_exceedance",
				findingKind: "minijob_monthly_cap",
				subjectKey: "2026-03",
			},
			currentInputFingerprint: march?.inputFingerprint ?? "",
			currentStatus: march?.acknowledgementStatus ?? "none",
		});
		expect(history).toEqual([
			expect.objectContaining({ reason: "Covered a sick colleague", state: "no_longer_applies" }),
		]);
	});

	it("lists a Minijob exceedance planned in the last month of the planning horizon", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		// 18 November + 8 weeks reaches 13 January 2027: six 8-hour January shifts, 720 EUR.
		for (const date of ["04", "05", "06", "07", "08", "11"]) {
			await domains.shift(seed.org, {
				employeeId: seed.mini.employeeId,
				date: `2027-01-${date}`,
				startTime: "08:00",
				endTime: "16:00",
			});
		}

		const inbox = await loadStatutoryReviewInbox(db, { organizationId, now, read: {} });

		expect(inbox.items).toContainEqual(
			expect.objectContaining({
				reviewDomain: "minijob",
				employeeId: seed.mini.employeeId,
				kind: "minijob_monthly_cap",
				subjectKey: "2027-01",
				severity: "critical",
				acknowledgeable: true,
				acknowledgementStatus: "none",
			}),
		);
		expect(inbox.domains).toContainEqual(
			expect.objectContaining({ domain: "minijob", critical: 2, pendingAcknowledgements: 2 }),
		);
	});

	it("lists and counts an on-call call outside the frame up to the planning horizon's last day (#2195)", async () => {
		const org = await domains.onCall.organization("horizon");
		const worker = await fx.employee(org, "horizon-worker", { contractType: "hourly" });
		// Mondays 08:00–12:00 only; from next week on, so the calls below are the only findings.
		await domains.onCall.onCallTerms(org, worker, {
			kind: "unspecified",
			from: "2026-11-23",
			frame: [{ weekday: 1, startMinute: 8 * 60, endMinute: 12 * 60 }],
		});
		const call = (date: string) =>
			domains.shift(org, {
				employeeId: worker.employeeId,
				date,
				startTime: "18:00",
				endTime: "22:00",
				publishedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
				assignmentChangedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
			});
		// Today is Wednesday 18 November 2026 in Berlin: + 28 days is 16 December, + 29 the 17th,
		// + 56 days is 13 January 2027, + 57 the 14th.
		const fourWeeks = await call("2026-12-16");
		const pastFourWeeks = await call("2026-12-17");
		const lastDay = await call("2027-01-13");
		await call("2027-01-14");

		const reviews = await onCallFindings(org.id);
		expect(reviews.map((item) => [item.kind, item.subjectKey])).toEqual([
			["on_call_outside_frame", `shift:${fourWeeks}`],
			["on_call_outside_frame", `shift:${pastFourWeeks}`],
			["on_call_outside_frame", `shift:${lastDay}`],
		]);

		for (const countsOnly of [false, true]) {
			const inbox = await loadStatutoryReviewInbox(db, {
				organizationId: org.id,
				now,
				read: countsOnly ? "counts" : {},
			});
			expect(inbox.domains).toContainEqual(
				expect.objectContaining({
					domain: "on_call",
					status: "loaded",
					pendingAcknowledgements: 3,
				}),
			);
			if (!countsOnly) {
				expect(inbox.items.map((item) => item.subjectKey).toSorted()).toEqual(
					[`shift:${fourWeeks}`, `shift:${pastFourWeeks}`, `shift:${lastDay}`].toSorted(),
				);
			}
		}

		// The employee's own status card still covers the next four weeks only.
		const status = await loadOnCallEmployeeStatus(db, {
			organizationId: org.id,
			employeeId: worker.employeeId,
			timezone,
			now,
			audience: "restricted",
			selfView: true,
			method: "three_months",
		});
		expect(
			status.findings
				.filter((finding) => finding.kind === "on_call_outside_frame")
				.map((finding) => finding.periodStart),
		).toEqual(["2026-12-16"]);
	});

	it("lists terms with no on-call frame for review without counting them as open (#2133)", async () => {
		const org = await domains.onCall.organization("frames");
		const worker = await fx.employee(org, "frames-worker", { contractType: "hourly" });
		// From next week on, so the notice is the only finding.
		const terms = await domains.onCall.onCallTerms(org, worker, {
			kind: "unspecified",
			from: "2026-11-23",
		});
		const notice = expect.objectContaining({
			kind: "on_call_frame_unrecorded",
			severity: "info",
			subjectKey: `terms:${terms}`,
			acknowledgementKind: null,
			acknowledgementStatus: null,
			acknowledgeable: false,
		});
		const reviews = await onCallFindings(org.id);
		expect(reviews.map((item) => item.subjectKey)).toEqual([`terms:${terms}`]);

		const nothingOpen = {
			domain: "on_call",
			status: "loaded",
			critical: 0,
			warning: 0,
			pendingAcknowledgements: 0,
			staleAcknowledgements: 0,
		};
		const counts = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now,
			read: "counts",
		});
		expect(counts.domains).toContainEqual(nothingOpen);
		// Shown on the page as Reviews & Conflicts shows it, resolved findings hidden or not.
		for (const includeResolved of [false, true]) {
			const inbox = await loadStatutoryReviewInbox(db, {
				organizationId: org.id,
				now,
				read: { includeResolved },
			});
			expect(inbox.items).toEqual([notice]);
			expect(inbox.domains).toContainEqual(nothingOpen);
		}
	});

	it("never shows one organization's findings or acknowledgements in another's inbox", async () => {
		const a = await domains.seed("a");
		domains.reset();
		const b = await domains.seed("b");
		const [bWeek] = await workingStudentWeeks(b.org.id);
		await acknowledgeWorkingStudentFinding(db, {
			organizationId: b.org.id,
			actorUserId: b.owner.userId,
			now,
			target: bWeek.detail.target,
			expectedFingerprint: bWeek.inputFingerprint,
			evidence: { reason: "Documented in organization B" },
		});
		// An org admin of A cannot acknowledge B's finding through A.
		await expect(
			acknowledgeWorkingStudentFinding(db, {
				organizationId: a.org.id,
				actorUserId: a.owner.userId,
				now,
				target: bWeek.detail.target,
				expectedFingerprint: bWeek.inputFingerprint,
				evidence: { reason: "Cross-tenant attempt" },
			}),
		).rejects.toThrow();

		const inboxA = await loadStatutoryReviewInbox(db, { organizationId: a.org.id, now, read: {} });
		const inboxB = await loadStatutoryReviewInbox(db, { organizationId: b.org.id, now, read: {} });
		const employeesOf = (seed: typeof a) =>
			new Set(
				[
					seed.mini,
					seed.seasonal,
					seed.student,
					seed.caller,
					seed.minor,
					seed.learner,
					seed.sundayWorker,
				].map((who) => who.employeeId),
			);
		const aEmployees = employeesOf(a);
		const bEmployees = employeesOf(b);
		expect(inboxA.items.length).toBeGreaterThan(0);
		expect(inboxA.items.every((item) => aEmployees.has(item.employeeId))).toBe(true);
		expect(inboxB.items.every((item) => bEmployees.has(item.employeeId))).toBe(true);
		// B's acknowledgement documents B's week only: A's student week is still pending.
		expect(inboxA.domains).toContainEqual(
			expect.objectContaining({ domain: "working_student", pendingAcknowledgements: 1 }),
		);
		expect(inboxB.domains).toContainEqual(
			expect.objectContaining({ domain: "working_student", pendingAcknowledgements: 0 }),
		);
		for (const summary of inboxA.domains) {
			expect(summary.status).toBe("loaded");
		}
	});
});
