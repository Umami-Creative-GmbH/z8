/**
 * #2123: the adult ArbZG § 11 annual free-Sunday minimum in the statutory review inbox: recorded
 * work (also unscheduled) and published shifts only, the roster published through the last
 * published shift, acknowledgements with a reason, wage-free for restricted readers.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { loadStatutoryAcknowledgementHistory } from "../acknowledgement-history";
import { listStatutoryAcknowledgements } from "../acknowledgements";
import { redactStatutoryFinding } from "../redaction";
import { loadStatutoryReviewInbox } from "../review-inbox";
import { evaluateStatutoryScheduleWindow } from "../scheduling/evaluate";
import { localInstant, youthSeed } from "../youth/testing/youth-seed";
import { acknowledgeSundayRestFinding } from "./acknowledge";
import { sundaysOfYear } from "./annual";
import { sundayRestScheduleContributor } from "./contributor";
import { listSundayRestReviewItems } from "./views";

// Wednesday 2026-11-18, 11:00 in Berlin.
const NOW = localInstant("2026-11-18", "11:00", "Europe/Berlin");

describe("ArbZG § 11 free Sundays in the review inbox (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2123-review");
	const seed = youthSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	async function workSundays(org: FixtureOrganization, who: FixtureEmployee, count: number) {
		for (const sunday of sundaysOfYear(2026).slice(0, count)) {
			await seed.work(org, who, sunday.toString(), "10:00", 240);
		}
	}

	/** Documents `shown` in `org` as the review list showed it. */
	const acknowledge = (
		org: FixtureOrganization,
		actor: { userId: string },
		shown: { employeeId: string; kind: string; subjectKey: string; inputFingerprint: string },
		{ reason = "Trade fair season agreed with the works council", now = NOW } = {},
	) =>
		acknowledgeSundayRestFinding(db, {
			organizationId: org.id,
			actorUserId: actor.userId,
			now,
			target: {
				employeeId: shown.employeeId,
				findingKind: shown.kind,
				subjectKey: shown.subjectKey,
			},
			expectedFingerprint: shown.inputFingerprint,
			evidence: { reason },
		});

	async function sundayItems(org: FixtureOrganization) {
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: NOW,
			read: { includeResolved: true },
		});
		return {
			items: inbox.items.filter((item) => item.reviewDomain === "sunday_holiday_rest"),
			summary: inbox.domains.find((domain) => domain.domain === "sunday_holiday_rest"),
		};
	}

	it("catches unscheduled recorded Sunday work and counts published shifts, never drafts", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const unscheduled = await fx.employee(org, "unscheduled");
		const planned = await fx.employee(org, "planned");
		const other = await fx.organization("b");
		const elsewhere = await fx.employee(other, "elsewhere");
		const subareaId = await seed.subarea(org, planner);
		await workSundays(org, unscheduled, 38);
		await workSundays(org, planned, 36);
		await workSundays(other, elsewhere, 38);
		// A published Sunday (counts) and a draft Sunday (does not) for `planned`; the published one
		// also covers the roster through 2026-11-29.
		await seed.shift(org, planned, {
			subareaId,
			creatorUserId: planner.userId,
			date: "2026-11-29",
			startTime: "08:00",
			endTime: "12:00",
			status: "published",
		});
		await seed.shift(org, planned, {
			subareaId,
			creatorUserId: planner.userId,
			date: "2026-11-22",
			startTime: "08:00",
			endTime: "12:00",
		});

		const { items, summary } = await sundayItems(org);
		expect(items.map((item) => [item.employeeName, item.severity])).toEqual([
			["unscheduled", "critical"],
			["planned", "warning"],
		]);
		expect(items[0]).toMatchObject({
			domain: "sunday_holiday_rest",
			kind: "arbzg_free_sundays_annual",
			subjectKey: "2026",
			legalReference: "§ 11 Abs. 1 ArbZG",
			acknowledgementKind: "arbzg_sunday_rest_review",
			acknowledgementStatus: "none",
			acknowledgeable: true,
			listed: "review",
			provisional: false,
		});
		// 37 of 37 workable Sundays: still reachable, but only if every Sunday after the published
		// roster (2026-12-06 on) stays free.
		expect(items[1]).toMatchObject({
			provisional: true,
			evidence: { start: "2026-01-01", endExclusive: "2026-12-06" },
		});
		expect(summary).toMatchObject({
			status: "loaded",
			critical: 1,
			warning: 1,
			pendingAcknowledgements: 2,
		});

		// Scheduling judges the draft too: 38 worked, critical.
		const schedule = await evaluateStatutoryScheduleWindow(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: { start: "2026-11-16", endExclusive: "2026-11-30" },
				employeeIds: [planned.employeeId],
				now: NOW,
			},
			[sundayRestScheduleContributor],
		);
		expect(schedule.findings.map((f) => f.severity)).toEqual(["critical"]);
	});

	it("leaves future Sundays unknown without a published roster", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		await workSundays(org, worker, 37);
		const [item] = (await sundayItems(org)).items;
		expect(item).toMatchObject({
			severity: "warning",
			provisional: true,
			evidence: { start: "2026-01-01", endExclusive: "2026-11-22" },
		});
	});

	it("documents a finding with a reason until another Sunday is worked", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		await workSundays(org, worker, 38);
		const [shown] = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		if (!shown) throw new Error("no finding shown");

		const record = await acknowledge(org, hr, shown.finding);
		// The worked Sundays it documents, as judged now.
		expect(record).toMatchObject({
			findingKind: "arbzg_free_sundays_annual",
			subjectKey: "2026",
			inputFingerprint: shown.finding.inputFingerprint,
			reason: "Trade fair season agreed with the works council",
			metadata: {
				subjectKey: "2026",
				severity: "critical",
				provisional: false,
				workedSundays: 38,
				workableSundays: 37,
				legalReference: "§ 11 Abs. 1 ArbZG",
				arrangements: [],
				workedSundayDates: sundaysOfYear(2026)
					.slice(0, 38)
					.map((sunday) => sunday.toString()),
				coveredSundays: 52,
				requiredFreeSundays: 15,
			},
		});

		const documented = (await sundayItems(org)).items[0];
		expect(documented).toMatchObject({ acknowledgementStatus: "current", severity: "critical" });
		expect((await sundayItems(org)).summary).toMatchObject({
			critical: 0,
			pendingAcknowledgements: 0,
		});

		// Another Sunday worked: the acknowledgement documents other figures now.
		await seed.work(org, worker, "2026-11-15", "10:00", 240);
		expect((await sundayItems(org)).items[0]).toMatchObject({ acknowledgementStatus: "stale" });
		// Documenting the figures shown before is refused: the finding changed.
		await expect(acknowledge(org, hr, shown.finding)).rejects.toMatchObject({
			refusal: "statutory_finding_changed",
			field: "expectedFingerprint",
		});
	});

	it("keeps a finding documented when a planned Sunday is not worked, until a new one is", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		await workSundays(org, worker, 38);
		const publishSunday = (date: string) =>
			seed.shift(org, worker, {
				subareaId,
				creatorUserId: planner.userId,
				date,
				startTime: "08:00",
				endTime: "12:00",
				status: "published",
			});
		await publishSunday("2026-11-22");
		const [shown] = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		if (!shown) throw new Error("no finding shown");
		expect(shown.finding.summary.used).toMatchObject({ value: 39 });
		await acknowledge(org, hr, shown.finding);

		// The planned Sunday passed without work (the employee was sick): fewer worked Sundays.
		const nextWeek = localInstant("2026-11-25", "11:00", "Europe/Berlin");
		const status = async () =>
			(
				await listSundayRestReviewItems(db, {
					organizationId: org.id,
					timezone: org.timezone,
					now: nextWeek,
				})
			).map((item) => [item.finding.summary.used?.value, item.finding.acknowledgement?.status]);
		expect(await status()).toEqual([[38, "current"]]);
		// The history agrees: the one review still documents the finding, under its new figures.
		const [shrunk] = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: nextWeek,
		});
		if (!shrunk?.finding.acknowledgement) throw new Error("no documented finding");
		expect(shrunk.finding.inputFingerprint).not.toBe(shown.finding.inputFingerprint);
		const history = await loadStatutoryAcknowledgementHistory(db, {
			organizationId: org.id,
			subject: {
				employeeId: worker.employeeId,
				kind: "arbzg_sunday_rest_review",
				findingKind: "arbzg_free_sundays_annual",
				subjectKey: "2026",
			},
			currentInputFingerprint: shrunk.finding.inputFingerprint,
			currentStatus: shrunk.finding.acknowledgement.status,
		});
		expect(history).toEqual([
			expect.objectContaining({
				reason: "Trade fair season agreed with the works council",
				state: "current",
			}),
		]);

		// A Sunday the acknowledgement never saw is planned: it documents other figures now.
		await publishSunday("2026-11-29");
		expect(await status()).toEqual([[39, "stale"]]);
	});

	it("refuses another organization's finding as not found, recording nothing", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const other = await fx.organization("b");
		const elsewhere = await fx.employee(other, "elsewhere");
		await workSundays(other, elsewhere, 38);
		const foreignItems = () =>
			listSundayRestReviewItems(db, {
				organizationId: other.id,
				timezone: other.timezone,
				now: NOW,
			});
		const [shown] = await foreignItems();
		if (!shown) throw new Error("no finding shown");

		await expect(acknowledge(org, hr, shown.finding)).rejects.toMatchObject({
			_tag: "NotFoundError",
			entityType: "employee",
		});

		expect((await foreignItems()).map((item) => item.finding.acknowledgement?.status)).toEqual([
			"none",
		]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: org.id })).toEqual([]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: other.id })).toEqual([]);
	});

	it("refuses to document a finding the monitor no longer reports", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		// Nothing to review: no Sunday worked.
		await expect(
			acknowledge(org, hr, {
				employeeId: worker.employeeId,
				kind: "arbzg_free_sundays_annual",
				subjectKey: "2026",
				inputFingerprint: "x",
			}),
		).rejects.toMatchObject({ refusal: "statutory_finding_not_found", field: "subjectKey" });
		expect(await listStatutoryAcknowledgements(db, { organizationId: org.id })).toEqual([]);
	});

	it("shows restricted readers days and dates only", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		await workSundays(org, worker, 38);
		const [item] = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		if (!item) throw new Error("no finding");
		const redacted = redactStatutoryFinding(item.finding, "restricted");
		expect(redacted).toMatchObject({
			adminDetail: null,
			inputFingerprint: null,
			// Definite: 38 worked Sundays leave 14 free whatever the unpublished Sundays hold. The
			// evidence still ends where the published roster does.
			provisional: false,
			evidence: { start: "2026-01-01", endExclusive: "2026-11-22" },
			summary: {
				tier: "exceeded",
				used: { unit: "days", value: 38 },
				limit: { unit: "days", value: 37 },
			},
		});
		expect(JSON.stringify(redacted)).not.toMatch(/cents|wage|hourly/i);
	});

	it("keeps last year's finding open for review through 31 March", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		await workSundays(org, worker, 38);
		const listed = async (now: typeof NOW) =>
			(
				await listSundayRestReviewItems(db, {
					organizationId: org.id,
					timezone: org.timezone,
					now,
				})
			).map((item) => item.finding);

		// Mid-February 2027: the 2026 finding is still listed and can be documented.
		const february = localInstant("2027-02-15", "11:00", "Europe/Berlin");
		const [shown] = await listed(february);
		expect(shown).toMatchObject({ subjectKey: "2026", severity: "critical" });
		if (!shown) throw new Error("no finding shown");
		await acknowledge(org, hr, shown, { reason: "Reviewed after year end", now: february });
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: february,
			read: { includeResolved: true },
		});
		expect(
			inbox.items
				.filter((item) => item.reviewDomain === "sunday_holiday_rest")
				.map((item) => [item.subjectKey, item.acknowledgementStatus]),
		).toEqual([["2026", "current"]]);

		// The grace period ends with 31 March.
		expect(
			(await listed(localInstant("2027-03-31", "23:00", "Europe/Berlin"))).map((f) => f.subjectKey),
		).toEqual(["2026"]);
		const april = localInstant("2027-04-01", "00:30", "Europe/Berlin");
		expect(await listed(april)).toEqual([]);
		// Nor can it be documented any more.
		await expect(acknowledge(org, hr, shown, { now: april })).rejects.toMatchObject({
			refusal: "statutory_finding_not_found",
		});
	});

	it("judges an employee on a policy with regulations disabled against the baseline of 15", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const worker = await fx.employee(org, "worker");
		// An organization-wide policy whose current version has regulations switched off.
		const policyId = randomUUID();
		await admin.query(
			`insert into work_policy (id, organization_id, name, schedule_enabled, created_by, updated_at)
			 values ($1, $2, 'Unregulated', false, $3, now())`,
			[policyId, org.id, hr.userId],
		);
		await admin.query(
			`insert into work_policy_version
			 (policy_id, organization_id, version_number, effective_from_date, schedule_enabled,
			  regulation_enabled, presence_enabled, is_legacy_baseline, created_by)
			 values ($1, $2, 1, '1970-01-01', false, false, false, true, $3)`,
			[policyId, org.id, hr.userId],
		);
		await admin.query(
			`insert into work_policy_assignment
			 (policy_id, organization_id, assignment_type, priority, created_by, updated_at)
			 values ($1, $2, 'organization', 0, $3, now())`,
			[policyId, org.id, hr.userId],
		);
		await workSundays(org, worker, 38);

		const [item] = await listSundayRestReviewItems(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		expect(item?.finding).toMatchObject({
			severity: "critical",
			summary: { used: { value: 38 }, limit: { value: 37 } },
			adminDetail: { facts: { requiredFreeSundays: 15, coveredSundays: 52 } },
		});
	});
});
