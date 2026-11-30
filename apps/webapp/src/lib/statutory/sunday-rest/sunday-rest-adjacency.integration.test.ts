/**
 * #2126: the uninterrupted § 5 rest directly before or after a replacement rest day (§ 11 Abs. 4
 * ArbZG) through both projections of the Sunday and holiday rest monitor, its rest length per covering
 * policy, and the acknowledgement that records the employer's technical or organizational reason.
 */
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { statutoryThreshold, workPolicyRegulation } from "@/db/schema";
import type { Instant } from "@/lib/datetime/temporal-core";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { redactStatutoryFinding } from "../redaction";
import { loadStatutoryReviewInbox } from "../review-inbox";
import {
	addedStatutoryScheduleFindings,
	evaluateStatutoryScheduleWindow,
} from "../scheduling/evaluate";
import { localInstant, youthSeed } from "../youth/testing/youth-seed";
import { acknowledgeSundayRestFinding } from "./acknowledge";
import { sundayRestScheduleContributor } from "./contributor";
import { sundayRestReplacementRestDaysOf } from "./monitor";
import { sundayRestSeed } from "./testing/sunday-rest-seed";
import { listSundayRestReviewItems, listSundayRestReviews } from "./views";

const ADJACENCY = "arbzg_replacement_rest_adjacency";
// Sunday 2026-11-15 is worked; its window is 2026-11-02 … 28. Tuesday 2026-12-01: all of it is past.
const SUNDAY = "2026-11-15";
const WINDOW = { start: "2026-11-02", endExclusive: "2026-11-29" };
const NOW = localInstant("2026-12-01", "09:00", "Europe/Berlin");

describe("ArbZG § 11 Abs. 4 rest beside a replacement day (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2126-adjacency");
	const seed = youthSeed(admin);
	const rest = sundayRestSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	/**
	 * Work from 10:00 to 20:00 on every day of the Sunday's window but the other Sundays and `free`:
	 * 4 hours of rest before a free day between two worked ones, 10 after.
	 */
	async function workWindow(
		org: FixtureOrganization,
		who: FixtureEmployee,
		free: readonly string[],
		until = WINDOW.endExclusive,
	) {
		const start = parsePlainDate(WINDOW.start);
		for (let day = start; day.toString() < until; day = day.add({ days: 1 })) {
			const date = day.toString();
			if (free.includes(date) || (day.dayOfWeek === 7 && date !== SUNDAY)) continue;
			await seed.work(org, who, date, "10:00", 600);
		}
	}

	/** No day after the Sunday's window replaces anything. */
	const absentAfter = (org: FixtureOrganization, who: FixtureEmployee) =>
		rest.absence(org, who, { type: "unpaid", startDate: "2026-11-29", endDate: "2026-12-31" });

	async function scheduled(
		org: FixtureOrganization,
		who: readonly FixtureEmployee[],
		options: { window?: typeof WINDOW; now?: Instant; reader?: typeof db } = {},
	) {
		const { findings } = await evaluateStatutoryScheduleWindow(
			options.reader ?? db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: options.window ?? WINDOW,
				employeeIds: who.map(({ employeeId }) => employeeId),
				now: options.now ?? NOW,
			},
			[sundayRestScheduleContributor],
		);
		return findings.filter(({ statutoryKind }) => statutoryKind !== "arbzg_free_sundays_annual");
	}

	async function review(org: FixtureOrganization, now: Instant = NOW) {
		const items = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now,
		});
		return items
			.map(({ finding }) => finding)
			.filter(({ kind }) => kind !== "arbzg_free_sundays_annual");
	}

	const acknowledge = (
		org: FixtureOrganization,
		actor: { userId: string },
		finding: Awaited<ReturnType<typeof review>>[number],
		overrides: Partial<Parameters<typeof acknowledgeSundayRestFinding>[1]> = {},
	) =>
		acknowledgeSundayRestFinding(db, {
			organizationId: org.id,
			timezone: org.timezone,
			actorUserId: actor.userId,
			employeeId: finding.employeeId,
			findingKind: finding.kind,
			subjectKey: finding.subjectKey,
			expectedFingerprint: finding.inputFingerprint,
			reason: "Continuous furnace: the crew changes at 20:00",
			now: NOW,
			...overrides,
		});

	it("reports a replacement day without enough rest on either side, in both projections, wage-free and advisory", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		const other = await fx.organization("b");
		const elsewhere = await fx.employee(other, "elsewhere");
		// Recorded without any shift: unscheduled work counts.
		await workWindow(org, worker, ["2026-11-10"]);
		await workWindow(other, elsewhere, ["2026-11-10"]);

		expect(await scheduled(org, [worker])).toEqual([
			expect.objectContaining({
				employeeId: worker.employeeId,
				statutoryKind: ADJACENCY,
				subjectKey: SUNDAY,
				severity: "warning",
				legalReference: "§ 11 Abs. 4 ArbZG",
				summary: expect.objectContaining({
					tier: "exceeded",
					limit: { unit: "minutes", value: 660 },
				}),
				provisional: false,
				evidence: WINDOW,
				acknowledgementStatus: "none",
				blocksPublication: false,
			}),
		]);
		const [finding, ...more] = await review(org);
		expect(more).toEqual([]);
		if (!finding) throw new Error("no finding");
		expect(finding).toMatchObject({
			organizationId: org.id,
			employeeId: worker.employeeId,
			kind: ADJACENCY,
			subjectKey: SUNDAY,
			provisional: false,
			acknowledgementKind: "arbzg_sunday_rest_review",
		});
		expect(sundayRestReplacementRestDaysOf(finding)).toEqual([
			{ date: "2026-11-10", requiredMinutes: 660, before: 240, after: 600 },
		]);
		expect(
			await listSundayRestReviews(db, { organizationId: org.id, timezone: org.timezone, now: NOW }),
		).toEqual([
			expect.objectContaining({
				kind: ADJACENCY,
				workedSundays: 0,
				workableSundays: 0,
				requiredRestMinutes: 660,
				window: WINDOW,
			}),
		]);

		const restricted = JSON.stringify([
			redactStatutoryFinding(finding, "restricted"),
			await scheduled(org, [worker]),
		]);
		expect(restricted).not.toMatch(/cents|wage|hourly|2026-11-10/i);
		// The other organization's employee is never judged here.
		expect(await scheduled(org, [elsewhere])).toEqual([]);
	});

	it.each([
		["before it", "2026-11-09", "10:00", 180],
		["after it", "2026-11-11", "11:00", 540],
	])("is satisfied by 11 hours directly %s", async (_side, date, time, minutes) => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		await workWindow(org, worker, ["2026-11-10", date]);
		const { id } = await seed.work(org, worker, date, time, minutes);
		expect(await review(org)).toEqual([]);
		// A short spell of work inside those hours interrupts the rest.
		await admin.query("update work_period set deleted_at = now() where id = $1", [id]);
		await seed.work(org, worker, date, date < "2026-11-10" ? "10:00" : "10:59", 30);
		await seed.work(org, worker, date, date < "2026-11-10" ? "13:30" : "11:30", 480);
		expect((await review(org)).map(({ subjectKey }) => subjectKey)).toEqual([SUNDAY]);
	});

	it("needs any allocation with rest, whichever day is matched first, and one each for two Sundays", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// The 4th comes first but has no rest; the 13th has Saturday the 14th free after it.
		await workWindow(org, worker, ["2026-11-04", "2026-11-13", "2026-11-14"]);
		await absentAfter(org, worker);
		expect(await review(org)).toEqual([]);

		// Sunday the 22nd needs one too: the 13th and the 14th have rest, and one is left for each.
		await seed.work(org, worker, "2026-11-22", "10:00", 600);
		expect(await review(org)).toEqual([]);
		// With Saturday the 14th worked early, the 13th has none after it, and none before it.
		await seed.work(org, worker, "2026-11-14", "06:00", 480);
		expect((await review(org)).map(({ kind, subjectKey }) => [kind, subjectKey])).toEqual([
			[ADJACENCY, SUNDAY],
			[ADJACENCY, "2026-11-22"],
		]);
	});

	it("replaces every worked day first, and follows later ones that need the day with rest", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// Every second Sunday from 2026-03-01, twelve of them, and a free Thursday with rest after each but
		// the last: it lies in the windows of the Sundays around it. Wednesday 2026-02-18, without rest,
		// replaces the first alone.
		const first = parsePlainDate("2026-03-01");
		const sundays = Array.from({ length: 12 }, (_, index) => first.add({ days: 14 * index }));
		const last = sundays.at(-1) as (typeof sundays)[number];
		const worked = new Set(sundays.map(String));
		const free = new Set(sundays.slice(0, -1).map((sunday) => sunday.add({ days: 4 }).toString()));
		const dayAfterFree = new Set(
			sundays.slice(0, -1).map((sunday) => sunday.add({ days: 5 }).toString()),
		);
		for (
			let day = first.subtract({ days: 13 });
			day.toString() < last.add({ days: 14 }).toString();
			day = day.add({ days: 1 })
		) {
			const date = day.toString();
			if (date === "2026-02-18" || free.has(date)) continue;
			if (day.dayOfWeek === 7 && !worked.has(date)) continue;
			const late = dayAfterFree.has(date);
			await seed.work(org, worker, date, late ? "11:00" : "10:00", late ? 540 : 600);
		}
		const adjacency = async (window: typeof WINDOW) => {
			const reads = { work: 0 };
			const reader = drizzle({
				client: db.$client,
				schema: db._.fullSchema,
				logger: {
					logQuery: (query) => {
						if (query.includes("sunday_rest_clock_in")) reads.work += 1;
					},
				},
			}) as typeof db;
			const findings = await scheduled(org, [worker], { window, reader });
			const subjects = findings.map((f) => [f.statutoryKind, f.subjectKey, f.provisional]);
			return { reads: reads.work, subjects };
		};
		const week = { start: "2026-03-01", endExclusive: "2026-03-02" };
		const all = { start: "2026-03-01", endExclusive: "2026-08-03" };
		// The last Sunday has the Thursday before it alone, so every one gives up the one after it.
		const findings = [[ADJACENCY, "2026-03-01", false]];
		// Followed over days of the year, which were read for its Sundays: work is read once.
		expect(await adjacency(week)).toEqual({ reads: 1, subjects: findings });
		expect((await adjacency(all)).subjects).toEqual(findings);
		// Not worked: the first Sunday keeps the Thursday after it.
		await admin.query(
			"update work_period set deleted_at = now() where employee_id = $1 and start_time = $2",
			[worker.employeeId, new Date(`${last}T08:00:00Z`)],
		);
		expect((await adjacency(week)).subjects).toEqual([]);
		expect((await adjacency(all)).subjects).toEqual([]);
	});

	it("measures by the covering policy's rest period on the day, else the statute's", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const names = ["plain", "shorter", "longer", "disabled", "exempt", "later"] as const;
		const who = {} as Record<(typeof names)[number], FixtureEmployee>;
		for (const name of names) {
			who[name] = await fx.employee(org, name);
			await workWindow(org, who[name], ["2026-11-10"]);
		}
		const policy = (
			employee: FixtureEmployee,
			versions: { from: string; minRestPeriodMinutes?: number; regulationEnabled?: boolean }[],
		) =>
			rest.policy(
				org,
				hr,
				employee,
				versions.map((version) => ({ arrangement: null, ...version })),
			);
		// 10 hours lie after the 10th.
		await policy(who.shorter, [{ from: "1970-01-01", minRestPeriodMinutes: 600 }]);
		await policy(who.longer, [{ from: "1970-01-01", minRestPeriodMinutes: 720 }]);
		await policy(who.disabled, [
			{ from: "1970-01-01", minRestPeriodMinutes: 600, regulationEnabled: false },
		]);
		// Not yet in force on the 10th, however soon after.
		await policy(who.later, [
			{ from: "1970-01-01" },
			{ from: "2026-11-11", minRestPeriodMinutes: 600 },
		]);
		// Executive-exempt: not judged at all.
		await seed.terms(who.exempt, {
			from: "2020-01-01",
			createdBy: hr.userId,
			arbzgScope: "executive_exempt",
		});

		const required = new Map(
			(await scheduled(org, Object.values(who))).map((finding) => [
				finding.employeeId,
				finding.summary.limit?.value,
			]),
		);
		expect(
			Object.fromEntries(names.map((name) => [name, required.get(who[name].employeeId)])),
		).toEqual({
			plain: 660,
			shorter: undefined,
			longer: 720,
			disabled: 660,
			exempt: undefined,
			later: 660,
		});
	});

	it("measures everyone by their own policy where no baseline is in force, and nobody without one", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const names = ["plain", "longer", "shorter", "disabled"] as const;
		const who = {} as Record<(typeof names)[number], FixtureEmployee>;
		for (const name of names) {
			who[name] = await fx.employee(org, name);
			await workWindow(org, who[name], ["2026-11-10"]);
		}
		// 10 hours lie after the 10th.
		for (const [name, minRestPeriodMinutes, regulationEnabled] of [
			["longer", 720, true],
			["shorter", 600, true],
			["disabled", 720, false],
		] as const) {
			await rest.policy(org, hr, who[name], [
				{ from: "1970-01-01", arrangement: null, minRestPeriodMinutes, regulationEnabled },
			]);
		}
		const judgedBy = async (reader: typeof db) =>
			(await scheduled(org, Object.values(who), { reader })).map((finding) => [
				finding.employeeId,
				finding.summary.limit?.value,
			]);
		const expected = [[who.longer.employeeId, 720]];
		const rolledBack = new Error("rolled back");
		await expect(
			db.transaction(async (tx) => {
				// Baseline rows are kept by a trigger; nobody else sees this transaction without them.
				await tx.execute(sql`set local session_replication_role = replica`);
				await tx
					.delete(statutoryThreshold)
					.where(eq(statutoryThreshold.thresholdKey, "de_arbzg_min_daily_rest_minutes"));
				expect(await judgedBy(tx as unknown as typeof db)).toEqual(expected);
				// One policy length alone for the whole organization is no baseline either.
				await tx
					.update(workPolicyRegulation)
					.set({ minRestPeriodMinutes: 720 })
					.where(eq(workPolicyRegulation.minRestPeriodMinutes, 600));
				expect(new Map((await judgedBy(tx as unknown as typeof db)) as [string, number][])).toEqual(
					new Map([
						[who.longer.employeeId, 720],
						[who.shorter.employeeId, 720],
					]),
				);
				throw rolledBack;
			}),
		).rejects.toBe(rolledBack);
	});

	it("documents the technical or organizational reason for that finding alone, until the day or its rest changes", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		const lone = await fx.employee(org, "lone");
		await workWindow(org, worker, ["2026-11-10"]);
		await workWindow(org, lone, []);
		await absentAfter(org, worker);
		const status = async () =>
			(await review(org))
				.filter(({ employeeId }) => employeeId === worker.employeeId)
				.map(({ kind, subjectKey, acknowledgement }) => [
					kind,
					subjectKey,
					acknowledgement?.status,
				]);
		const [shown] = (await review(org)).filter(
			({ employeeId }) => employeeId === worker.employeeId,
		);
		if (!shown) throw new Error("no finding");
		await expect(
			acknowledge(org, hr, shown, { expectedFingerprint: "v1:other" }),
		).rejects.toMatchObject({ refusal: "sunday_rest_finding_changed" });
		await expect(acknowledge(org, hr, shown, { reason: "  " })).rejects.toMatchObject({
			refusal: "statutory_reason_required",
		});
		const record = await acknowledge(org, hr, shown);
		expect(record).toMatchObject({
			findingKind: ADJACENCY,
			subjectKey: SUNDAY,
			reason: "Continuous furnace: the crew changes at 20:00",
			metadata: {
				legalReference: "§ 11 Abs. 4 ArbZG",
				replacementDays: [{ date: "2026-11-10", requiredMinutes: 660, before: 240, after: 600 }],
			},
		});
		expect(await status()).toEqual([[ADJACENCY, SUNDAY, "current"]]);
		const inbox = await loadStatutoryReviewInbox(db, { organizationId: org.id, now: NOW });
		expect(inbox.items.map(({ kind }) => kind)).not.toContain(ADJACENCY);
		// Never a replacement day: the other employee's missing one, on the same Sunday, stays open.
		expect(inbox.items.map(({ kind }) => kind)).toContain("arbzg_sunday_replacement_missing");

		// Another Sunday competes for the one free day: the missing day is its own open finding.
		const { id: competing } = await seed.work(org, worker, "2026-11-22", "10:00", 600);
		expect(await status()).toEqual([
			[ADJACENCY, SUNDAY, "current"],
			["arbzg_sunday_replacement_missing", "2026-11-22", "none"],
		]);
		await admin.query("update work_period set deleted_at = now() where id = $1", [competing]);

		// Less rest beside the same day: another decision.
		const { id: late } = await seed.work(org, worker, "2026-11-09", "20:30", 60);
		expect(await status()).toEqual([[ADJACENCY, SUNDAY, "stale"]]);
		await admin.query("update work_period set deleted_at = now() where id = $1", [late]);
		expect(await status()).toEqual([[ADJACENCY, SUNDAY, "current"]]);

		// Another replacement day with the same rest: another decision too.
		await seed.work(org, worker, "2026-11-10", "10:00", 600);
		await admin.query(
			"update work_period set deleted_at = now() where employee_id = $1 and start_time = $2",
			[worker.employeeId, new Date("2026-11-17T09:00:00Z")],
		);
		expect(await status()).toEqual([[ADJACENCY, SUNDAY, "stale"]]);

		// A worked day left without any replacement day is missing one, whatever was documented.
		await seed.work(org, worker, "2026-11-17", "10:00", 600);
		expect(await status()).toEqual([["arbzg_sunday_replacement_missing", SUNDAY, "none"]]);
	});

	it("plans with drafts and proposals in Scheduling, with published shifts only in the inbox, nothing twice", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		// Thursday 2026-11-12, 12:00: worked so far; the rest of the window is planned.
		const now = localInstant("2026-11-12", "12:00", org.timezone);
		const plan = (
			date: string,
			startTime: string,
			endTime: string,
			status: "draft" | "published",
		) =>
			seed.shift(org, worker, {
				subareaId,
				creatorUserId: planner.userId,
				date,
				startTime,
				endTime,
				status,
			});
		await workWindow(org, worker, [], "2026-11-12");
		// Recorded 10:00–11:30 of a shift that runs to 20:00: the shift ends the rest, once.
		await seed.work(org, worker, "2026-11-12", "10:00", 90);
		for (const date of [
			"2026-11-12",
			"2026-11-14",
			SUNDAY,
			"2026-11-16",
			"2026-11-17",
			"2026-11-18",
			"2026-11-19",
			"2026-11-20",
			"2026-11-21",
			"2026-11-23",
			"2026-11-24",
			"2026-11-25",
			"2026-11-26",
			"2026-11-27",
			"2026-11-28",
		]) {
			// Friday the 13th stays free; on Saturday the 14th work starts at 12:00.
			await plan(date, date === "2026-11-14" ? "12:00" : "10:00", "20:00", "published");
		}
		expect(await scheduled(org, [worker], { now })).toEqual([]);
		expect(await review(org, now)).toEqual([]);

		// Proposing an earlier shift on the Saturday takes the rest after the free day.
		const added = await addedStatutoryScheduleFindings(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: WINDOW,
				employeeIds: [worker.employeeId],
				now,
				replacesShiftId: null,
				proposedShift: { date: "2026-11-14", startTime: "06:00", endTime: "09:00" },
			},
			[sundayRestScheduleContributor],
		);
		expect(added.get(worker.employeeId)).toEqual([
			expect.objectContaining({ statutoryKind: ADJACENCY, subjectKey: SUNDAY, provisional: false }),
		]);
		// As a draft it counts in Scheduling only, once published in the inbox too.
		const draftId = await plan("2026-11-14", "06:00", "09:00", "draft");
		expect((await scheduled(org, [worker], { now })).map((f) => f.statutoryKind)).toEqual([
			ADJACENCY,
		]);
		expect(await review(org, now)).toEqual([]);
		await admin.query("update shift set status = 'published' where id = $1", [draftId]);
		const [finding] = await review(org, now);
		if (!finding) throw new Error("no finding");
		expect(sundayRestReplacementRestDaysOf(finding)).toEqual([
			{ date: "2026-11-13", requiredMinutes: 660, before: 240, after: 360 },
		]);
	});

	it("is provisional while a neighbouring day has no roster, the same whatever later days are judged", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// Saturday the 28th is the only free day, the last one the Sunday's window holds.
		await workWindow(org, worker, ["2026-11-28"]);
		const now = localInstant("2026-11-28", "12:00", org.timezone);
		const through = (endExclusive: string) =>
			scheduled(org, [worker], { now, window: { start: "2026-11-16", endExclusive } });
		expect(await through("2026-11-29")).toEqual([
			expect.objectContaining({
				statutoryKind: ADJACENCY,
				severity: "warning",
				summary: expect.objectContaining({ tier: "warning" }),
				provisional: true,
				evidence: { start: "2026-11-02", endExclusive: "2026-11-29" },
			}),
		]);
		// Covered and free: it has its rest. Planned work early that Sunday, past the window: it has not.
		expect(await through("2026-12-07")).toEqual([]);
		const planner = await fx.user("planner");
		await seed.shift(org, worker, {
			subareaId: await seed.subarea(org, planner),
			creatorUserId: planner.userId,
			date: "2026-11-29",
			startTime: "09:00",
			endTime: "12:00",
		});
		for (const endExclusive of ["2026-11-29", "2026-11-30"]) {
			expect(
				(await through(endExclusive)).filter(({ subjectKey }) => subjectKey === SUNDAY),
			).toEqual([
				expect.objectContaining({
					statutoryKind: ADJACENCY,
					provisional: false,
					summary: expect.objectContaining({ tier: "exceeded" }),
				}),
			]);
		}
	});

	it("keeps a review current in Scheduling whichever days it judges", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		const now = localInstant("2026-11-12", "09:00", org.timezone);
		// Tuesday the 10th was free, and Friday the 20th will be: neither has rest beside it.
		await workWindow(org, worker, ["2026-11-10"], "2026-11-12");
		for (let day = parsePlainDate("2026-11-12"); day.toString() < "2026-11-29";) {
			const date = day.toString();
			if (date !== "2026-11-20" && date !== "2026-11-22") {
				await seed.shift(org, worker, {
					subareaId,
					creatorUserId: planner.userId,
					date,
					startTime: "10:00",
					endTime: "20:00",
					status: "published",
				});
			}
			day = day.add({ days: 1 });
		}
		const [finding] = await review(org, now);
		if (!finding) throw new Error("no finding");
		expect(
			sundayRestReplacementRestDaysOf(finding).map(({ date, before, after }) => [
				date,
				before,
				after,
			]),
		).toEqual([
			["2026-11-10", 240, 600],
			["2026-11-20", 240, 600],
		]);
		await acknowledge(org, hr, finding, { now });
		// A schedule of one week leaves the 20th without a roster: planned around, it has no rest either way.
		for (const window of [WINDOW, { start: "2026-11-09", endExclusive: "2026-11-16" }]) {
			expect(
				(await scheduled(org, [worker], { now, window })).map((each) => [
					each.statutoryKind,
					each.provisional,
					each.acknowledgementStatus,
				]),
			).toEqual([[ADJACENCY, false, "current"]]);
		}
	});

	it("keeps a review current while a free day's open side is still without a roster", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const other = await fx.employee(org, "other");
		const subareaId = await seed.subarea(org, planner);
		const publish = (who: FixtureEmployee, date: string) =>
			seed.shift(org, who, {
				subareaId,
				creatorUserId: planner.userId,
				date,
				startTime: "10:00",
				endTime: "20:00",
				status: "published",
			});
		const now = localInstant("2026-11-12", "09:00", org.timezone);
		// Wednesday the 4th was free without rest. Thursday the 26th will be, before an absence: whatever it
		// turns out to have after it, Sunday the 22nd needs it, so Sunday the 15th has none.
		await workWindow(org, worker, ["2026-11-04"], "2026-11-12");
		for (let day = parsePlainDate("2026-11-12"); day.toString() < "2026-11-26";) {
			await publish(worker, day.toString());
			day = day.add({ days: 1 });
		}
		await rest.absence(org, worker, {
			type: "unpaid",
			startDate: "2026-11-27",
			endDate: "2026-12-31",
		});
		await publish(other, "2026-11-26");
		const judged = async (window: typeof WINDOW) =>
			(await scheduled(org, [worker], { now, window }))
				.filter(({ subjectKey }) => subjectKey === SUNDAY)
				.map((each) => [each.statutoryKind, each.provisional, each.acknowledgementStatus]);
		const reviewed = async () =>
			(await review(org, now)).filter(({ subjectKey }) => subjectKey === SUNDAY);
		const daysOf = (finding: Awaited<ReturnType<typeof review>>[number]) =>
			sundayRestReplacementRestDaysOf(finding).map((day) => [day.date, day.before, day.after]);
		const narrow = { start: "2026-11-16", endExclusive: "2026-11-27" };
		const wide = { start: "2026-11-16", endExclusive: "2026-12-07" };

		const [finding] = await reviewed();
		if (!finding) throw new Error("no finding");
		expect(daysOf(finding)).toEqual([
			["2026-11-04", 240, 600],
			["2026-11-26", 240, null],
		]);
		await acknowledge(org, hr, finding, { now });
		for (const window of [narrow, wide]) {
			expect(await judged(window)).toEqual([[ADJACENCY, false, "current"]]);
		}

		// Further weeks are published: the 26th is covered, and has its rest.
		await publish(other, "2026-12-04");
		const [covered] = await reviewed();
		if (!covered) throw new Error("no finding");
		expect(daysOf(covered)).toEqual([
			["2026-11-04", 240, 600],
			["2026-11-26", 240, 660],
		]);
		expect(covered.acknowledgement?.status).toBe("current");
	});

	it("leaves minors, External Contractors and company holidays alone, and judges a worked public holiday", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const minor = await fx.employee(org, "minor", { birthday: "2010-03-01" });
		const contractor = await fx.employee(org, "contractor");
		await fx.stint(contractor, "contractor", "2025-12-31T23:00:00Z");
		const adult = await fx.employee(org, "adult");
		await rest.holiday(org, owner, "2026-11-18");
		await rest.holiday(org, owner, "2026-11-05", "company_holiday");
		for (const who of [minor, contractor, adult]) await workWindow(org, who, ["2026-11-10"]);
		// Every other day of the holiday's window is an absence.
		for (const [startDate, endDate] of [
			["2026-09-20", "2026-11-01"],
			["2026-11-29", "2027-01-20"],
		] as const) {
			await rest.absence(org, adult, { type: "unpaid", startDate, endDate });
		}
		expect(
			(await review(org)).map(({ employeeId, kind, subjectKey }) => [employeeId, kind, subjectKey]),
		).toEqual([
			[adult.employeeId, ADJACENCY, SUNDAY],
			[adult.employeeId, "arbzg_holiday_replacement_missing", "2026-11-18"],
		]);
	});

	it("reads work once though no replacement day all along has rest beside it", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const who = [await fx.employee(org, "one"), await fx.employee(org, "two")];
		// Every day since 2025-03-03 worked 10:00–20:00 but Wednesdays: one free day a week, all Sundays
		// worked. Which Wednesday replaces which Sunday goes back to the first; that none has rest does not.
		for (const employee of who) {
			for (
				let day = parsePlainDate("2025-03-03");
				day.toString() < "2026-11-29";
				day = day.add({ days: 1 })
			) {
				if (day.dayOfWeek !== 3) await seed.work(org, employee, day.toString(), "10:00", 600);
			}
		}
		const counted = async () => {
			const reads = { work: 0, contracts: 0 };
			const reader = drizzle({
				client: db.$client,
				schema: db._.fullSchema,
				logger: {
					logQuery: (query) => {
						if (query.includes("sunday_rest_clock_in")) reads.work += 1;
						if (query.includes('min("work_policy_regulation"')) reads.contracts += 1;
					},
				},
			}) as typeof db;
			const findings = await scheduled(org, who, { reader });
			return { reads, subjects: findings.map((f) => [f.statutoryKind, f.subjectKey]) };
		};
		const plain = await counted();
		expect(plain.reads).toEqual({ work: 1, contracts: 1 });
		expect(new Set(plain.subjects.map(([kind]) => kind))).toEqual(new Set([ADJACENCY]));
		expect(plain.subjects).toContainEqual([ADJACENCY, SUNDAY]);
		// A policy with its own length reads contracts, never the work again.
		await rest.policy(org, hr, null, [
			{ from: "1970-01-01", arrangement: null, minRestPeriodMinutes: 600 },
		]);
		const covered = await counted();
		expect(covered.reads.work).toBe(1);
		expect(covered.subjects).toEqual([]);
	});
});
