/**
 * #2125: § 12 ArbZG collective arrangements in both projections of the Sunday and holiday rest
 * monitor: coverage through the effective contract of each judged day, the pro-rated minimum of free
 * Sundays, and the holiday rule (own window or no replacement day) of the worked holiday.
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
import { sundaysOfYear } from "./annual";
import { sundayRestScheduleContributor } from "./contributor";
import { reviewedSundayRestFindings } from "./testing/reviewed-findings";
import { hospitalArrangement, sundayRestSeed } from "./testing/sunday-rest-seed";

// Wednesday 2026-11-18, 11:00 in Berlin: 46 Sundays of 2026 have passed. Scheduling judges the two
// weeks from Monday 2026-11-16.
const NOW = localInstant("2026-11-18", "11:00", "Europe/Berlin");
const WINDOW = { start: "2026-11-16", endExclusive: "2026-11-30" };
const ANNUAL = "arbzg_free_sundays_annual";
const HOLIDAY = "arbzg_holiday_replacement_missing";

describe("ArbZG § 12 collective arrangements (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2125-arrangement");
	const seed = youthSeed(admin);
	const rest = sundayRestSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	/** Four hours of recorded work, unscheduled, on each of the first `count` Sundays of 2026. */
	async function workSundays(org: FixtureOrganization, who: FixtureEmployee, count: number) {
		for (const sunday of sundaysOfYear(2026).slice(0, count)) {
			await seed.work(org, who, sunday.toString(), "10:00", 240);
		}
	}

	async function schedule(
		org: FixtureOrganization,
		kind: string,
		who: readonly FixtureEmployee[],
		window: { start: string; endExclusive: string } = WINDOW,
		now: Instant = NOW,
	) {
		const { findings } = await evaluateStatutoryScheduleWindow(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window,
				employeeIds: who.map((employee) => employee.employeeId),
				now,
			},
			[sundayRestScheduleContributor],
		);
		return findings.filter((finding) => finding.statutoryKind === kind);
	}

	async function review(org: FixtureOrganization, kind: string, now: Instant = NOW) {
		const findings = await reviewedSundayRestFindings(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now,
		});
		return findings.filter((finding) => finding.kind === kind);
	}

	const acknowledge = async (
		org: FixtureOrganization,
		hr: { userId: string },
		finding: { employeeId: string; kind: string; subjectKey: string; inputFingerprint: string },
	) =>
		acknowledgeSundayRestFinding(db, {
			organizationId: org.id,
			actorUserId: hr.userId,
			now: NOW,
			target: {
				employeeId: finding.employeeId,
				findingKind: finding.kind,
				subjectKey: finding.subjectKey,
			},
			expectedFingerprint: finding.inputFingerprint,
			evidence: { reason: "Reviewed with the works council" },
		});

	it("judges a covered employee against 10 and another, also on a policy with regulations disabled, against 15", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const covered = await fx.employee(org, "covered");
		const uncovered = await fx.employee(org, "uncovered");
		const disabled = await fx.employee(org, "disabled");
		const exempt = await fx.employee(org, "exempt");
		const other = await fx.organization("b");
		const elsewhere = await fx.employee(other, "elsewhere");
		const versions = [{ from: "1970-01-01", arrangement: hospitalArrangement() }];
		await rest.policy(org, hr, covered, versions);
		await rest.policy(org, hr, disabled, [
			{ from: "1970-01-01", arrangement: hospitalArrangement(), regulationEnabled: false },
		]);
		await seed.terms(exempt, {
			from: "2020-01-01",
			createdBy: hr.userId,
			arbzgScope: "executive_exempt",
		});
		await rest.policy(org, hr, exempt, versions);
		const everyone = [covered, uncovered, disabled, exempt];
		for (const who of everyone) await workSundays(org, who, 42);
		await workSundays(other, elsewhere, 42);

		const byName = (
			findings: readonly {
				employeeId: string;
				severity: string;
				legalReference: string;
				summary: { limit?: { value: number } };
			}[],
		) =>
			findings
				.map((finding) => [
					everyone.indexOf(
						everyone.find((who) => who.employeeId === finding.employeeId) as FixtureEmployee,
					),
					finding.severity,
					finding.summary.limit?.value,
					finding.legalReference,
				])
				.toSorted();
		// 42 worked: 10 Sundays can still stay free, 15 cannot.
		const expected = [
			[0, "warning", 42, "§ 11 Abs. 1 ArbZG i. V. m. § 12 Satz 1 Nr. 1 ArbZG"],
			[1, "critical", 37, "§ 11 Abs. 1 ArbZG"],
			[2, "critical", 37, "§ 11 Abs. 1 ArbZG"],
		];
		const scheduled = await schedule(org, ANNUAL, everyone);
		expect(byName(scheduled)).toEqual(expected);
		expect(scheduled.every((finding) => !finding.blocksPublication)).toBe(true);
		expect(byName(await review(org, ANNUAL))).toEqual(expected);
		expect((await review(other, ANNUAL)).map((finding) => finding.severity)).toEqual(["critical"]);
	});

	it("counts drafts and proposals under the arrangement in Scheduling, never in the inbox, and nothing twice", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		await rest.policy(org, planner, null, [
			{ from: "1970-01-01", arrangement: hospitalArrangement() },
		]);
		const subareaId = await seed.subarea(org, planner);
		const shiftOn = (date: string, status: "draft" | "published") =>
			seed.shift(org, worker, {
				subareaId,
				creatorUserId: planner.userId,
				date,
				startTime: "10:00",
				endTime: "14:00",
				status,
			});
		await workSundays(org, worker, 41);
		// A published shift on a recorded Sunday counts once; the one on the 22nd is the 42nd.
		await shiftOn("2026-01-04", "published");
		await shiftOn("2026-11-22", "published");
		expect((await review(org, ANNUAL))[0]).toMatchObject({
			severity: "warning",
			summary: { used: { value: 42 }, limit: { value: 42 } },
		});

		const added = await addedStatutoryScheduleFindings(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: WINDOW,
				employeeIds: [worker.employeeId],
				now: NOW,
				replacesShiftId: null,
				proposedShift: { date: "2026-11-29", startTime: "10:00", endTime: "14:00" },
			},
			[sundayRestScheduleContributor],
		);
		expect(added.get(worker.employeeId)).toEqual([
			expect.objectContaining({
				severity: "critical",
				summary: expect.objectContaining({ used: { unit: "days", value: 43 } }),
			}),
		]);
		await shiftOn("2026-11-29", "draft");
		expect((await schedule(org, ANNUAL, [worker]))[0]).toMatchObject({ severity: "critical" });
		expect((await review(org, ANNUAL))[0]).toMatchObject({ severity: "warning" });
	});

	it("pro-rates a policy change and a mid-year start per Sunday, never retroactively", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		const starter = await fx.employee(org, "starter");
		await fx.stint(starter, "employee", "2026-06-30T22:00:00Z");
		const policyId = await rest.policy(org, hr, null, [{ from: "1970-01-01", arrangement: null }]);
		await workSundays(org, worker, 46);
		await workSundays(org, starter, 46);
		const required = async () => {
			const findings = await review(org, ANNUAL);
			return [worker, starter].map(
				(who) =>
					findings.find((finding) => finding.employeeId === who.employeeId)?.adminDetail?.facts
						?.requiredFreeSundays,
			);
		};
		// 52 × 15 / 52; from 1 July 26 × 15 / 52 = 7.5.
		expect(await required()).toEqual([15, 8]);

		// 10 from 1 July: (26 × 15 + 26 × 10) / 52 = 12.5; 26 × 10 / 52 = 5.
		await rest.policyVersion(org, hr, policyId, {
			from: "2026-07-01",
			arrangement: hospitalArrangement(),
		});
		expect(await required()).toEqual([13, 5]);

		// 6 from 1 October (13 Sundays): (390 + 13 × 10 + 13 × 6) / 52 = 11.5; 208 / 52 = 4.
		await rest.policyVersion(org, hr, policyId, {
			from: "2026-10-01",
			arrangement: hospitalArrangement({
				reference: "TV Kino",
				sector: "cinema",
				minFreeSundays: 6,
			}),
		});
		expect(await required()).toEqual([12, 4]);
		const { items } = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: NOW,
			read: { domains: ["sunday_holiday_rest"] },
		});
		expect(
			items.find(({ kind, employeeId }) => kind === ANNUAL && employeeId === worker.employeeId)
				?.detail,
		).toMatchObject({
			type: "arbzg_free_sundays",
			requiredFreeSundays: 12,
			arrangements: ["TV Hospital 2025", "TV Kino"],
		});
	});

	it("drops only the holiday obligation where no replacement day is owed", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const none = await fx.employee(org, "none");
		const statutory = await fx.employee(org, "statutory");
		await rest.policy(org, owner, none, [
			{ from: "1970-01-01", arrangement: hospitalArrangement({ holidayRule: "none" }) },
		]);
		// Saturday 2026-10-03 and Sunday 2026-11-01 are public holidays; both worked, and nobody has a
		// free Werktag in either window.
		await rest.holiday(org, owner, "2026-10-03");
		await rest.holiday(org, owner, "2026-11-01");
		for (const who of [none, statutory]) {
			await seed.work(org, who, "2026-10-03", "10:00", 240);
			await seed.work(org, who, "2026-11-01", "10:00", 240);
			await rest.absence(org, who, {
				type: "vacation",
				startDate: "2026-08-01",
				endDate: "2026-12-31",
			});
		}
		const findings = await reviewedSundayRestFindings(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		const subjects = (who: FixtureEmployee) =>
			findings
				.filter((finding) => finding.employeeId === who.employeeId)
				.map((finding) => [finding.kind, finding.subjectKey]);
		expect(subjects(statutory)).toEqual([
			[HOLIDAY, "2026-10-03"],
			["arbzg_sunday_replacement_missing", "2026-11-01"],
		]);
		expect(subjects(none)).toEqual([["arbzg_sunday_replacement_missing", "2026-11-01"]]);
		expect(
			(await schedule(org, HOLIDAY, [none, statutory])).map((finding) => finding.employeeId),
		).toEqual([statutory.employeeId]);
	});

	it("uses the arrangement's own window of the worked holiday, shorter or longer than the statute's", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const longer = await fx.employee(org, "longer");
		const tooShort = await fx.employee(org, "short");
		const statutory = await fx.employee(org, "statutory");
		const own = (holidayWindowDays: number) => [
			{
				from: "1970-01-01",
				arrangement: hospitalArrangement({ holidayRule: "own_window", holidayWindowDays }),
			},
		];
		// Saturday 2026-10-03. The only free Werktage around are Friday 2026-12-11 and Saturday
		// 2026-12-12, 69 and 70 days later: inside a 70-day window, whose last day is 69 days away.
		await rest.policy(org, owner, longer, own(70));
		await rest.policy(org, owner, tooShort, own(69));
		await rest.holiday(org, owner, "2026-10-03");
		for (const who of [longer, tooShort, statutory]) {
			await seed.work(org, who, "2026-10-03", "10:00", 240);
			for (const [startDate, endDate] of [
				["2026-07-01", "2026-12-10"],
				["2026-12-12", "2027-03-31"],
			] as const) {
				await rest.absence(org, who, { type: "unpaid", startDate, endDate });
			}
		}
		// After both days passed without work.
		const now = localInstant("2026-12-14", "09:00", org.timezone);
		const missing = (await review(org, HOLIDAY, now)).map((finding) => [
			finding.employeeId,
			finding.severity,
			finding.legalReference,
			finding.adminDetail?.facts?.windowDays,
			finding.adminDetail?.facts?.windowEndExclusive,
		]);
		expect(missing).toEqual([
			[
				tooShort.employeeId,
				"critical",
				"§ 11 Abs. 3 Satz 2 ArbZG i. V. m. § 12 Satz 1 Nr. 2 ArbZG",
				69,
				"2026-12-11",
			],
		]);
		// The statutory window ended on 2026-11-27: listed while it was judged.
		expect(
			(await review(org, HOLIDAY, localInstant("2026-11-25", "09:00", org.timezone))).map(
				(finding) => [finding.employeeId, finding.severity, finding.legalReference],
			),
		).toEqual(
			expect.arrayContaining([[statutory.employeeId, "critical", "§ 11 Abs. 3 Satz 2 ArbZG"]]),
		);
	});

	it("judges a holiday as far as a year-long window reaches, the same whatever days are judged", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const worker = await fx.employee(org, "worker");
		await rest.policy(org, owner, worker, [
			{
				from: "1970-01-01",
				arrangement: hospitalArrangement({ holidayRule: "own_window", holidayWindowDays: 300 }),
			},
		]);
		// Three worked holidays 2025-06-09, 2026-01-06 and 2026-10-03, and two free Werktage 2026-03-02
		// and 2026-06-15: the first two take them by their windows' ends, the last misses its own.
		for (const date of ["2025-06-09", "2026-01-06", "2026-10-03"]) {
			await rest.holiday(org, owner, date);
			await seed.work(org, worker, date, "10:00", 240);
		}
		for (const [startDate, endDate] of [
			["2023-01-01", "2026-03-01"],
			["2026-03-03", "2026-06-14"],
			["2026-06-16", "2028-12-31"],
		] as const) {
			await rest.absence(org, worker, { type: "unpaid", startDate, endDate });
		}
		const now = localInstant("2026-11-18", "11:00", org.timezone);
		// 299 days before and after 2026-10-03: 2025-12-08 … 2027-07-29. The days read for the last of
		// them start after the first holiday, so only reading further back finds both days taken.
		for (const [day, expected] of [
			["2025-12-07", []],
			["2025-12-08", ["2026-10-03"]],
			["2026-05-04", ["2026-10-03"]],
			["2026-11-16", ["2026-10-03"]],
			["2027-07-29", ["2026-10-03"]],
			["2027-07-30", []],
		] as const) {
			const endExclusive = parsePlainDate(day).add({ days: 1 }).toString();
			const findings = await schedule(org, HOLIDAY, [worker], { start: day, endExclusive }, now);
			expect([day, findings.map((finding) => finding.subjectKey)]).toEqual([day, expected]);
			for (const finding of findings) expect(finding).toMatchObject({ severity: "critical" });
		}
	});

	/**
	 * The reads of recorded work that judging `WINDOW` for `who` takes, in order: whose work, and the
	 * first day asked for (the day two days later is the first one judged).
	 */
	async function workReads(org: FixtureOrganization, who: readonly FixtureEmployee[]) {
		const reads: { readonly who: readonly FixtureEmployee[]; readonly from: string }[] = [];
		const reader = drizzle({
			client: db.$client,
			schema: db._.fullSchema,
			logger: {
				logQuery: (query, params) => {
					if (!query.includes("sunday_rest_clock_in")) return;
					const texts = params.map((param) =>
						param instanceof Date ? param.toISOString() : String(param),
					);
					reads.push({
						who: who.filter(({ employeeId }) => texts.includes(employeeId)),
						from: texts.filter((text) => /^\d{4}-\d{2}-\d{2}[T ]/.test(text)).sort()[0] ?? "",
					});
				},
			},
		}) as typeof db;
		const { findings } = await evaluateStatutoryScheduleWindow(
			reader,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: WINDOW,
				employeeIds: who.map(({ employeeId }) => employeeId),
				now: NOW,
			},
			[sundayRestScheduleContributor],
		);
		return { reads, findings };
	}

	it("reads the work of long holiday windows once where free days are left either way", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const plain = await fx.employee(org, "plain");
		const covered = await fx.employee(org, "covered");
		const former = await fx.employee(org, "former");
		const everyone = [plain, covered, former];
		for (const year of [2023, 2024, 2025, 2026]) {
			for (const monthDay of ["01-01", "05-01", "10-03"]) {
				await rest.holiday(org, owner, `${year}-${monthDay}`);
				for (const who of everyone) await seed.work(org, who, `${year}-${monthDay}`, "10:00", 240);
			}
		}
		const before = await workReads(org, everyone);
		expect(before.reads.map(({ who }) => who)).toEqual([everyone]);

		const yearLong = hospitalArrangement({ holidayRule: "own_window", holidayWindowDays: 366 });
		await rest.policy(org, owner, covered, [{ from: "1970-01-01", arrangement: yearLong }]);
		// Covered until the end of 2023: no window of it reaches the judged days.
		await rest.policy(org, owner, former, [
			{ from: "1970-01-01", arrangement: yearLong },
			{ from: "2024-01-01", arrangement: null },
		]);
		const after = await workReads(org, everyone);
		// Nobody else's work is read further back for the one employee, and nobody's twice.
		expect(after.reads.map(({ who }) => who)).toEqual([[plain, former], [covered]]);
		expect(after.reads[0]?.from).toBe(before.reads[0]?.from);
		expect(after.findings).toEqual(before.findings);
	});

	it("makes a review stale when the arrangement changes its figures, not when only its reference does", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		const policyId = await rest.policy(org, hr, null, [
			{
				from: "1970-01-01",
				arrangement: hospitalArrangement({ holidayRule: "own_window", holidayWindowDays: 60 }),
			},
		]);
		await workSundays(org, worker, 42);
		await rest.holiday(org, hr, "2026-10-03");
		await seed.work(org, worker, "2026-10-03", "10:00", 240);
		await rest.absence(org, worker, {
			type: "unpaid",
			startDate: "2025-12-01",
			endDate: "2027-12-31",
		});
		const status = async () =>
			Promise.all(
				[ANNUAL, HOLIDAY].map(
					async (kind) => (await review(org, kind))[0]?.acknowledgement?.status,
				),
			);
		for (const kind of [ANNUAL, HOLIDAY]) {
			const [finding] = await review(org, kind);
			if (!finding) throw new Error(`no ${kind}`);
			const record = await acknowledge(org, hr, finding);
			expect(record.metadata).toMatchObject({
				legalReference: expect.stringContaining("§ 12 Satz 1 Nr."),
				arrangements: ["TV Hospital 2025"],
			});
		}
		expect(await status()).toEqual(["current", "current"]);

		const sameDay = (overrides: Parameters<typeof hospitalArrangement>[0]) =>
			rest.policyVersion(org, hr, policyId, {
				from: "1970-01-01",
				arrangement: hospitalArrangement({
					holidayRule: "own_window",
					holidayWindowDays: 60,
					...overrides,
				}),
			});
		await sameDay({ reference: "TV Hospital 2026" });
		expect(await status()).toEqual(["current", "current"]);
		await sameDay({ minFreeSundays: 12, holidayWindowDays: 90 });
		expect(await status()).toEqual(["stale", "stale"]);
	});

	it("keeps the arrangement out of what restricted readers see", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		await rest.policy(org, hr, null, [{ from: "1970-01-01", arrangement: hospitalArrangement() }]);
		await workSundays(org, worker, 43);
		const [finding] = await review(org, ANNUAL);
		if (!finding) throw new Error("no finding");
		expect(finding.adminDetail?.facts?.arrangements).toEqual(["TV Hospital 2025"]);
		const restricted = JSON.stringify([
			redactStatutoryFinding(finding, "restricted"),
			await schedule(org, ANNUAL, [worker]),
		]);
		expect(restricted).not.toMatch(/TV Hospital|cents|wage|hourly/i);
	});
});
