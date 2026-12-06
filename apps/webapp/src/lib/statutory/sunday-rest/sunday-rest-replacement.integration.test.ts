/**
 * #2124: replacement rest days (§ 11 Abs. 3 ArbZG) through both projections of the Sunday and
 * holiday rest monitor. Scheduling judges recorded work plus draft and published shifts; the review
 * inbox recorded work (also unscheduled) and published shifts only. Public holidays only, approved
 * absences are no replacement days, findings advisory, acknowledgeable and wage-free.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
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
import { sundayRestSeed } from "./testing/sunday-rest-seed";
import { listSundayRestReviewItems } from "./views";

// Wednesday 2026-11-18, 11:00 in Berlin. Scheduling judges the two weeks from Monday 2026-11-16.
const NOW = localInstant("2026-11-18", "11:00", "Europe/Berlin");
const WINDOW = { start: "2026-11-16", endExclusive: "2026-11-30" };

const REPLACEMENT_KINDS = new Set([
	"arbzg_sunday_replacement_missing",
	"arbzg_holiday_replacement_missing",
]);

interface ScheduleOptions {
	readonly window?: { readonly start: string; readonly endExclusive: string };
	readonly now?: Instant;
	readonly reader?: typeof db;
}

describe("ArbZG § 11 replacement rest days (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2124-replacement");
	const seed = youthSeed(admin);
	const rest = sundayRestSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	/** Four hours of recorded work on every day `[from, until)`. */
	async function workEveryDay(
		org: FixtureOrganization,
		who: FixtureEmployee,
		from: string,
		until: string,
	) {
		for (let day = parsePlainDate(from); day.toString() < until; day = day.add({ days: 1 })) {
			await seed.work(org, who, day.toString(), "10:00", 240);
		}
	}

	async function schedule(
		org: FixtureOrganization,
		employeeIds: string[],
		{ window = WINDOW, now = NOW, reader = db }: ScheduleOptions = {},
	) {
		const result = await evaluateStatutoryScheduleWindow(
			reader,
			{ organizationId: org.id, timezone: org.timezone, window, employeeIds, now },
			[sundayRestScheduleContributor],
		);
		return result.findings.filter((finding) => REPLACEMENT_KINDS.has(finding.statutoryKind));
	}

	/** The schedule findings of `day` alone, judged once all of it is past. */
	async function onDay(org: FixtureOrganization, who: FixtureEmployee, day: string) {
		const endExclusive = parsePlainDate(day).add({ days: 1 }).toString();
		return (
			await schedule(org, [who.employeeId], {
				window: { start: day, endExclusive },
				now: localInstant("2026-12-31", "09:00", org.timezone),
			})
		).map((finding) => [finding.subjectKey, finding.severity]);
	}

	/**
	 * Every Sunday `first` … `last` worked; the Monday after each one but the last the only days
	 * that could replace any of them (approved absences cover every other day around). One Monday
	 * fewer than Sundays, so the last one misses its day, and only the whole chain shows it.
	 */
	async function chainOfSundays(
		org: FixtureOrganization,
		who: FixtureEmployee,
		first: string,
		last: string,
	) {
		const sundays: string[] = [];
		const absent = (startDate: string, endDate: string) =>
			rest.absence(org, who, { type: "unpaid", startDate, endDate });
		const start = parsePlainDate(first);
		const end = parsePlainDate(last);
		await absent(start.subtract({ days: 20 }).toString(), first);
		for (let sunday = start; sunday.until(end).sign >= 0; sunday = sunday.add({ days: 7 })) {
			sundays.push(sunday.toString());
			await seed.work(org, who, sunday.toString(), "10:00", 240);
			// Tuesday to the next Sunday.
			await absent(sunday.add({ days: 2 }).toString(), sunday.add({ days: 7 }).toString());
		}
		await absent(end.add({ days: 1 }).toString(), end.add({ days: 20 }).toString());
		return sundays;
	}

	/** A reader that counts the reads of recorded work. */
	function countingReader() {
		let reads = 0;
		const reader = drizzle({
			client: db.$client,
			schema: db._.fullSchema,
			logger: {
				logQuery: (query) => {
					if (query.includes("sunday_rest_clock_in")) reads += 1;
				},
			},
		}) as typeof db;
		return { reader, reads: () => reads };
	}

	async function reviewItems(org: FixtureOrganization, now: Instant = NOW) {
		const items = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now,
		});
		return items.filter((item) => REPLACEMENT_KINDS.has(item.finding.kind));
	}

	it("judges planned drafts in Scheduling and only recorded and published work in the inbox", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const other = await fx.organization("b");
		const elsewhere = await fx.employee(other, "elsewhere");
		const subareaId = await seed.subarea(org, planner);
		// Recorded work every day 2026-11-02 … 2026-11-17, Sunday the 15th included, without any
		// shift. Sunday the 8th keeps the free week before it; the 15th's window is 2026-11-02 … 28.
		for (const who of [
			[org, worker],
			[other, elsewhere],
		] as const) {
			await workEveryDay(who[0], who[1], "2026-11-02", "2026-11-18");
		}
		// Drafts on every remaining Werktag of the 15th's window.
		for (const date of [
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
			await seed.shift(org, worker, {
				subareaId,
				creatorUserId: planner.userId,
				date,
				startTime: "08:00",
				endTime: "12:00",
			});
		}

		expect(await schedule(org, [worker.employeeId])).toEqual([
			expect.objectContaining({
				employeeId: worker.employeeId,
				domain: "sunday_holiday_rest",
				statutoryKind: "arbzg_sunday_replacement_missing",
				subjectKey: "2026-11-15",
				severity: "critical",
				legalReference: "§ 11 Abs. 3 Satz 1 ArbZG",
				provisional: false,
				evidence: { start: "2026-11-02", endExclusive: "2026-11-29" },
				acknowledgementStatus: "none",
				blocksPublication: false,
			}),
		]);

		// The inbox ignores the drafts: no roster is published, so the days from today are unknown
		// and could still hold the replacement day.
		const items = await reviewItems(org);
		expect(items.map((item) => item.finding)).toEqual([
			expect.objectContaining({
				organizationId: org.id,
				employeeId: worker.employeeId,
				kind: "arbzg_sunday_replacement_missing",
				subjectKey: "2026-11-15",
				severity: "warning",
				provisional: true,
				evidence: { start: "2026-11-02", endExclusive: "2026-11-18" },
				acknowledgementKind: "arbzg_sunday_rest_review",
			}),
		]);
		expect(items[0]?.finding.blocksPublication).toBeFalsy();
	});

	it("needs a replacement day after a Saturday holiday and a Sunday holiday, never after a company holiday", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const worker = await fx.employee(org, "worker");
		// Saturday 2026-10-03 (window 2026-08-09 … 2026-11-27), Sunday 2026-11-01 (2026-10-19 …
		// 2026-11-14), and a company holiday on Wednesday 2026-10-14.
		await rest.holiday(org, owner, "2026-10-03");
		await rest.holiday(org, owner, "2026-11-01");
		await rest.holiday(org, owner, "2026-10-14", "company_holiday");
		for (const date of ["2026-10-03", "2026-11-01", "2026-10-14"]) {
			await seed.work(org, worker, date, "10:00", 240);
		}
		// Approved vacation and sick leave cover every other day of both windows; a pending absence
		// would not.
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2026-08-01",
			endDate: "2026-10-15",
		});
		await rest.absence(org, worker, {
			type: "sick",
			startDate: "2026-10-16",
			endDate: "2026-12-31",
		});

		const items = await reviewItems(org);
		expect(
			items.map(({ finding }) => [
				finding.kind,
				finding.subjectKey,
				finding.severity,
				finding.legalReference,
			]),
		).toEqual([
			["arbzg_holiday_replacement_missing", "2026-10-03", "critical", "§ 11 Abs. 3 Satz 2 ArbZG"],
			["arbzg_sunday_replacement_missing", "2026-11-01", "critical", "§ 11 Abs. 3 Satz 1 ArbZG"],
		]);
	});

	it("documents a review with a reason, which never counts as a replacement day, and stays wage-free", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		await seed.work(org, worker, "2026-11-08", "10:00", 240);
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2026-10-26",
			endDate: "2026-11-21",
		});
		const [shown] = await reviewItems(org);
		expect(shown?.finding).toMatchObject({ subjectKey: "2026-11-08", severity: "critical" });
		if (!shown) return;

		const redacted = redactStatutoryFinding(shown.finding, "restricted");
		expect(redacted).toMatchObject({
			adminDetail: null,
			inputFingerprint: null,
			provisional: false,
			evidence: { start: "2026-10-26", endExclusive: "2026-11-22" },
		});
		expect(JSON.stringify(redacted)).not.toMatch(/cents|wage|hourly/i);

		await acknowledgeSundayRestFinding(db, {
			organizationId: org.id,
			actorUserId: hr.userId,
			now: NOW,
			target: {
				employeeId: worker.employeeId,
				findingKind: "arbzg_sunday_replacement_missing",
				subjectKey: "2026-11-08",
			},
			expectedFingerprint: shown.finding.inputFingerprint,
			evidence: { reason: "Replacement day agreed for December with the employee" },
		});
		const [documented] = await reviewItems(org);
		expect(documented?.finding).toMatchObject({
			subjectKey: "2026-11-08",
			severity: "critical",
			acknowledgement: { status: "current" },
		});

		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: NOW,
			read: {},
		});
		expect(inbox.items.filter((item) => item.kind === "arbzg_sunday_replacement_missing")).toEqual(
			[],
		);
	});

	it("makes a documented provisional finding stale once the rest of its window is published", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		// Every day 2026-11-02 … 2026-11-17 worked; the window of Sunday the 15th ends on the 28th.
		await workEveryDay(org, worker, "2026-11-02", "2026-11-18");
		const [provisional] = await reviewItems(org);
		expect(provisional?.finding).toMatchObject({
			subjectKey: "2026-11-15",
			severity: "warning",
			provisional: true,
			evidence: { start: "2026-11-02", endExclusive: "2026-11-18" },
		});
		if (!provisional) return;
		await acknowledgeSundayRestFinding(db, {
			organizationId: org.id,
			actorUserId: hr.userId,
			now: NOW,
			target: {
				employeeId: worker.employeeId,
				findingKind: "arbzg_sunday_replacement_missing",
				subjectKey: "2026-11-15",
			},
			expectedFingerprint: provisional.finding.inputFingerprint,
			evidence: { reason: "The roster of the coming week will hold the replacement day" },
		});
		const publish = async (dates: readonly string[]) => {
			for (const date of dates) {
				await seed.shift(org, worker, {
					subareaId,
					creatorUserId: planner.userId,
					date,
					startTime: "08:00",
					endTime: "12:00",
					status: "published",
				});
			}
		};
		// Published for the first week only: still provisional, the review still current.
		await publish(["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"]);
		expect((await reviewItems(org)).map(({ finding }) => finding)).toEqual([
			expect.objectContaining({
				subjectKey: "2026-11-15",
				severity: "warning",
				provisional: true,
				// Sunday the 22nd could not replace it.
				evidence: { start: "2026-11-02", endExclusive: "2026-11-23" },
				acknowledgement: expect.objectContaining({ status: "current" }),
			}),
		]);

		await publish([
			"2026-11-23",
			"2026-11-24",
			"2026-11-25",
			"2026-11-26",
			"2026-11-27",
			"2026-11-28",
		]);
		expect((await reviewItems(org)).map(({ finding }) => finding)).toEqual([
			expect.objectContaining({
				subjectKey: "2026-11-15",
				severity: "critical",
				provisional: false,
				evidence: { start: "2026-11-02", endExclusive: "2026-11-29" },
				acknowledgement: expect.objectContaining({ status: "stale" }),
			}),
		]);
	});

	it("is provisional in Scheduling while a window reaches past the judged schedule", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		await workEveryDay(org, worker, "2026-11-09", "2026-11-18");
		// Drafts from today to Saturday 2026-11-28, Sunday the 22nd included: its window (2026-11-09 …
		// 2026-12-05) reaches past the schedule. Sunday the 15th has the free week before the 9th.
		for (let date = parsePlainDate("2026-11-18"); date.toString() < "2026-11-29";) {
			await seed.shift(org, worker, {
				subareaId,
				creatorUserId: planner.userId,
				date: date.toString(),
				startTime: "08:00",
				endTime: "12:00",
			});
			date = date.add({ days: 1 });
		}
		expect(await schedule(org, [worker.employeeId])).toEqual([
			expect.objectContaining({
				statutoryKind: "arbzg_sunday_replacement_missing",
				subjectKey: "2026-11-22",
				severity: "warning",
				provisional: true,
				evidence: { start: "2026-11-09", endExclusive: "2026-11-30" },
				acknowledgementStatus: "none",
				blocksPublication: false,
			}),
		]);

		// The schedule judged one week longer covers the window, whose last week is free.
		expect(
			await schedule(org, [worker.employeeId], {
				window: { start: "2026-11-16", endExclusive: "2026-12-07" },
			}),
		).toEqual([]);
	});

	it("names in Scheduling the days without a roster before a later judged schedule", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		// Thursday 2026-11-26: 23 to 25 November worked, no roster to Saturday the 28th, every day of
		// the schedule to 2026-12-27 planned except Wednesday 2 December, which Sunday the 6th takes.
		// Sunday the 13th has a day only if the 6th gets one of 26 to 28 November instead.
		await workEveryDay(org, worker, "2026-11-23", "2026-11-26");
		for (let date = parsePlainDate("2026-11-30"); date.toString() < "2026-12-28";) {
			if (date.toString() !== "2026-12-02") {
				await seed.shift(org, worker, {
					subareaId,
					creatorUserId: planner.userId,
					date: date.toString(),
					startTime: "08:00",
					endTime: "12:00",
				});
			}
			date = date.add({ days: 1 });
		}
		expect(
			await schedule(org, [worker.employeeId], {
				window: { start: "2026-11-30", endExclusive: "2027-01-11" },
				now: localInstant("2026-11-26", "11:00", org.timezone),
			}),
		).toEqual([
			expect.objectContaining({
				subjectKey: "2026-12-13",
				severity: "warning",
				provisional: true,
				evidence: { start: "2026-11-23", endExclusive: "2026-11-26" },
			}),
		]);
	});

	it("judges replacement days across New Year by the horizon, without last year's grace", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// Sunday 2026-12-27: its window reaches Saturday 2027-01-09. Sunday 2026-06-14 is long closed.
		for (const date of ["2026-06-14", "2026-12-27"]) {
			await seed.work(org, worker, date, "10:00", 240);
		}
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2026-06-01",
			endDate: "2026-06-27",
		});
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2026-12-14",
			endDate: "2027-01-09",
		});

		const items = await reviewItems(org, localInstant("2027-01-12", "09:00", org.timezone));
		expect(items.map(({ finding }) => [finding.subjectKey, finding.severity])).toEqual([
			["2026-12-27", "critical"],
		]);
	});

	it("owes no replacement day for executive-exempt, minor or External Contractor work", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const exempt = await fx.employee(org, "exempt");
		await seed.terms(exempt, {
			from: "2020-01-01",
			createdBy: hr.userId,
			arbzgScope: "executive_exempt",
		});
		const minor = await fx.employee(org, "minor", { birthday: "2010-03-01" });
		const contractor = await fx.employee(org, "contractor");
		await fx.stint(contractor, "contractor", "2025-12-31T23:00:00Z");
		const adult = await fx.employee(org, "adult");
		for (const who of [exempt, minor, contractor, adult]) {
			await seed.work(org, who, "2026-11-08", "10:00", 240);
			await rest.absence(org, who, {
				type: "vacation",
				startDate: "2026-10-26",
				endDate: "2026-11-21",
			});
		}

		const items = await reviewItems(org);
		expect(items.map((item) => item.employeeId)).toEqual([adult.employeeId]);
	});

	it("counts published shifts in the inbox and proposals in Staffing, nothing twice", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		const plan = (date: string, status: "draft" | "published") =>
			seed.shift(org, worker, {
				subareaId,
				creatorUserId: planner.userId,
				date,
				startTime: "10:00",
				endTime: "14:00",
				status,
			});
		await workEveryDay(org, worker, "2026-11-02", "2026-11-18");
		// Sunday the 15th is recorded and has a published shift: one worked day. Every Werktag left
		// in its window is published, except Tuesday the 24th.
		for (const date of [
			"2026-11-15",
			"2026-11-18",
			"2026-11-19",
			"2026-11-20",
			"2026-11-21",
			"2026-11-23",
			"2026-11-25",
			"2026-11-26",
			"2026-11-27",
			"2026-11-28",
		]) {
			await plan(date, "published");
		}
		expect(await schedule(org, [worker.employeeId])).toEqual([]);
		expect(await reviewItems(org)).toEqual([]);

		// Proposing the last free Werktag leaves the Sunday without a replacement day.
		const added = await addedStatutoryScheduleFindings(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: WINDOW,
				employeeIds: [worker.employeeId],
				now: NOW,
				replacesShiftId: null,
				proposedShift: { date: "2026-11-24", startTime: "08:00", endTime: "12:00" },
			},
			[sundayRestScheduleContributor],
		);
		expect(added.get(worker.employeeId)).toEqual([
			expect.objectContaining({ subjectKey: "2026-11-15", severity: "critical" }),
		]);

		// As a draft it counts in Scheduling only, once published in the inbox too.
		const draftId = await plan("2026-11-24", "draft");
		expect((await schedule(org, [worker.employeeId])).map((f) => f.subjectKey)).toEqual([
			"2026-11-15",
		]);
		expect(await reviewItems(org)).toEqual([]);
		await admin.query("update shift set status = 'published' where id = $1", [draftId]);
		expect((await reviewItems(org)).map(({ finding }) => finding)).toEqual([
			expect.objectContaining({
				subjectKey: "2026-11-15",
				severity: "critical",
				provisional: false,
			}),
		]);
	});

	it("judges a worked Sunday by the whole chain of Sundays competing for its days, in a one-day window too", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// 23 worked Sundays, 22 free Mondays: the first 22 Sundays take one each.
		const sundays = await chainOfSundays(org, worker, "2026-06-28", "2026-11-29");
		expect(sundays).toHaveLength(23);

		const whole = await schedule(org, [worker.employeeId], {
			window: { start: "2026-06-01", endExclusive: "2026-12-20" },
			now: localInstant("2026-12-31", "09:00", org.timezone),
		});
		expect(whole.map((finding) => [finding.subjectKey, finding.severity])).toEqual([
			["2026-11-29", "critical"],
		]);
		// A window of one day shows the same finding where the Sunday's days reach it, else none: the
		// Sundays before 2026-11-29 keep their days whatever competes for them later.
		expect(await onDay(org, worker, "2026-11-29")).toEqual([["2026-11-29", "critical"]]);
		expect(await onDay(org, worker, "2026-11-16")).toEqual([["2026-11-29", "critical"]]);
		expect(await onDay(org, worker, "2026-11-15")).toEqual([]);
		expect(await onDay(org, worker, "2026-06-28")).toEqual([]);
	});

	it("follows a chain of more than a year, reading once more for everyone it concerns", async () => {
		const org = await fx.organization("a");
		const chained: FixtureEmployee[] = [];
		for (const name of ["one", "two", "three"]) {
			const who = await fx.employee(org, name);
			const sundays = await chainOfSundays(org, who, "2025-06-01", "2026-11-29");
			expect(sundays).toHaveLength(79);
			chained.push(who);
		}
		const [one] = chained as [FixtureEmployee];
		expect(await onDay(org, one, "2026-11-29")).toEqual([["2026-11-29", "critical"]]);
		expect(await onDay(org, one, "2026-11-15")).toEqual([]);

		/** The Sunday rest work reads of judging 2026-11-29 for `who`, with the findings expected. */
		const workReads = async (who: FixtureEmployee[], missing: FixtureEmployee[]) => {
			const { reader, reads } = countingReader();
			const findings = await schedule(
				org,
				who.map(({ employeeId }) => employeeId),
				{
					window: { start: "2026-11-29", endExclusive: "2026-11-30" },
					now: localInstant("2026-12-31", "09:00", org.timezone),
					reader,
				},
			);
			expect(findings.map((finding) => finding.employeeId).toSorted()).toEqual(
				missing.map(({ employeeId }) => employeeId).toSorted(),
			);
			return reads();
		};
		// Batched over the employees: the year 2026, then the days before, to where the chain starts.
		expect(await workReads([one], [one])).toBe(2);
		expect(await workReads(chained, chained)).toBe(2);

		// Someone whose days nobody else competes for is settled by the first read.
		const other = await fx.employee(org, "other");
		await seed.work(org, other, "2026-11-29", "10:00", 240);
		expect(await workReads([other], [])).toBe(1);
	});

	it("reads work once in the inbox though more days are worked than free, all along", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const worker = await fx.employee(org, "worker");
		// Every Sunday from 2025-03-02 to 2026-11-15 worked, the Mondays the only days that could replace
		// one, and five worked holidays of 2026 for whom there is none.
		for (const date of ["2026-03-03", "2026-04-07", "2026-05-05", "2026-06-02", "2026-07-07"]) {
			await rest.holiday(org, owner, date);
			await seed.work(org, worker, date, "10:00", 240);
		}
		const absent = (startDate: string, endDate: string) =>
			rest.absence(org, worker, { type: "unpaid", startDate, endDate });
		await absent("2025-01-01", "2025-03-01");
		const last = parsePlainDate("2026-11-15");
		for (
			let sunday = parsePlainDate("2025-03-02");
			sunday.until(last).sign >= 0;
			sunday = sunday.add({ days: 7 })
		) {
			await seed.work(org, worker, sunday.toString(), "10:00", 240);
			if (sunday.equals(last)) break;
			await absent(sunday.add({ days: 2 }).toString(), sunday.add({ days: 6 }).toString());
		}
		await absent("2026-11-16", "2026-11-17");

		const { reader, reads } = countingReader();
		const items = await listSundayRestReviewItems(reader, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		// No roster from today, Wednesday 2026-11-18: what the last Sundays rest on is the same however
		// many Sundays came before 2026.
		expect(
			items
				.map(({ finding }) => finding)
				.filter(({ kind }) => kind === "arbzg_sunday_replacement_missing")
				.map(({ subjectKey, provisional, evidence }) => [subjectKey, provisional, evidence]),
		).toEqual([
			["2026-11-08", true, { start: "2026-10-26", endExclusive: "2026-11-18" }],
			["2026-11-15", true, { start: "2026-10-26", endExclusive: "2026-11-18" }],
		]);
		expect(reads()).toBe(1);
	});
});
