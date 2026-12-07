/**
 * #2125: the § 12 ArbZG collective arrangement of a work policy version, saved through the real
 * server actions and enforced by PostgreSQL: required reference and sector, the sector's floor of
 * free Sundays up to 15, the holiday rule, kept by unrelated edits and by a duplicate.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { evaluateStatutoryScheduleWindow } from "@/lib/statutory/scheduling/evaluate";
import { sundaysOfYear } from "@/lib/statutory/sunday-rest/annual";
import { sundayRestScheduleContributor } from "@/lib/statutory/sunday-rest/contributor";
import { reviewedSundayRestFindings } from "@/lib/statutory/sunday-rest/testing/reviewed-findings";
import { localInstant, youthSeed } from "@/lib/statutory/youth/testing/youth-seed";
import {
	type CollectiveArrangement,
	collectiveArrangementOf,
	collectiveArrangementSectorFloors,
} from "@/lib/work-policy/collective-arrangement";
import { loadWorkPoliciesForExport } from "@/lib/work-policy/policy-queries";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
}));

vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () =>
				harness.userId
					? {
							user: { id: harness.userId, role: "user" },
							session: {
								id: `session-${harness.userId}`,
								userId: harness.userId,
								activeOrganizationId: harness.organizationId,
							},
						}
					: null,
		},
	},
}));
vi.mock("@/lib/organization-mfa/organization-access", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/organization-mfa/organization-access")>()),
	canAccessOrganization: async () => true,
}));

const {
	createWorkPolicy,
	createWorkPolicyAssignment,
	duplicateWorkPolicy,
	getWorkPolicy,
	publishWorkPolicyVersion,
	updateWorkPolicy,
} = await import("./actions");

const ARRANGEMENT: CollectiveArrangement = {
	reference: "TVöD-K § 6.1",
	sector: "hospital_care",
	minFreeSundays: 10,
	holidayRule: "own_window",
	holidayWindowDays: 90,
};

describe("§ 12 collective arrangements of a work policy (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2125-policy");

	beforeEach(async () => {
		await fx.cleanup();
		const org = await fx.organization("a");
		const hr = await fx.employee(org, "hr", { role: "admin" });
		await fx.membership(org, hr, "admin");
		harness.userId = hr.userId;
		harness.organizationId = org.id;
	});
	afterAll(fx.cleanup);

	function create(collectiveArrangement: CollectiveArrangement | null, name = "Hospital") {
		return createWorkPolicy({
			name,
			scheduleEnabled: false,
			regulationEnabled: true,
			presenceEnabled: false,
			regulation: { maxDailyMinutes: 600, breakRules: [], collectiveArrangement },
		});
	}

	async function created(
		collectiveArrangement: CollectiveArrangement | null = ARRANGEMENT,
		name?: string,
	) {
		const result = await create(collectiveArrangement, name);
		if (!result.success) throw new Error(result.error);
		return result.data;
	}

	async function arrangementOf(policyId: string) {
		const result = await getWorkPolicy(policyId);
		if (!result.success || !result.data?.regulation) throw new Error("no regulation");
		return collectiveArrangementOf(result.data.regulation);
	}

	it("saves every reference it accepts as one line the database takes", async () => {
		for (const [name, entered, stored] of [
			["tabs and lines", "\tTV 1\r\n\tTV\u00a02\u2028", "TV 1 TV 2"],
			["control characters", "TV\u0000 1\u0085", "TV 1"],
			["astral", "\u{1F3E5}".repeat(500), "\u{1F3E5}".repeat(500)],
			["spaced out", `TV${" ".repeat(600)}1`, "TV 1"],
		] as const) {
			const policy = await created({ ...ARRANGEMENT, reference: entered }, name);
			expect((await arrangementOf(policy.id))?.reference).toBe(stored);
		}
	});

	it("saves the arrangement with a trimmed reference, and none by default", async () => {
		const policy = await created({ ...ARRANGEMENT, reference: "  TVöD-K\n§ 6.1 " });
		expect(await arrangementOf(policy.id)).toEqual(ARRANGEMENT);
		const plain = await create(null, "Plain");
		expect(plain.success && (await arrangementOf(plain.data.id))).toBeNull();
	});

	it.each([
		["reference", { reference: "  " }, "collective_arrangement_reference_required"],
		[
			"sector",
			{ sector: "" as CollectiveArrangement["sector"] },
			"collective_arrangement_sector_required",
		],
		["minFreeSundays", { minFreeSundays: 9 }, "collective_arrangement_minimum_below_floor"],
		["minFreeSundays", { minFreeSundays: 16 }, "collective_arrangement_minimum_above_statutory"],
		[
			"holidayWindowDays",
			{ holidayWindowDays: null },
			"collective_arrangement_holiday_window_invalid",
		],
	] as const)("refuses a wrong %s on create and on publish", async (_field, overrides, refusal) => {
		const refused = {
			success: false,
			code: "ValidationError",
			refusal,
		};
		expect(await create({ ...ARRANGEMENT, ...overrides })).toMatchObject(refused);

		const policy = await created();
		expect(
			await publishWorkPolicyVersion({
				policyId: policy.id,
				data: {
					regulation: { breakRules: [], collectiveArrangement: { ...ARRANGEMENT, ...overrides } },
				},
			}),
		).toMatchObject(refused);
		expect(await arrangementOf(policy.id)).toEqual(ARRANGEMENT);
	});

	it("keeps the arrangement in versions that do not touch it, copies it and clears it", async () => {
		const policy = await created();
		// Another section, then a regulation edit that leaves the arrangement out.
		const schedule = await updateWorkPolicy({
			policyId: policy.id,
			data: {
				scheduleEnabled: true,
				schedule: {
					scheduleCycle: "weekly",
					scheduleType: "simple",
					workingDaysPreset: "weekdays",
					hoursPerCycle: "38",
				},
			},
		});
		expect(schedule.success).toBe(true);
		expect(await arrangementOf(policy.id)).toEqual(ARRANGEMENT);
		const limits = await updateWorkPolicy({
			policyId: policy.id,
			data: { regulation: { maxDailyMinutes: 540, breakRules: [] } },
		});
		expect(limits.success).toBe(true);
		expect(await arrangementOf(policy.id)).toEqual(ARRANGEMENT);

		const copy = await duplicateWorkPolicy(policy.id);
		if (!copy.success) throw new Error(copy.error);
		expect(await arrangementOf(copy.data.id)).toEqual(ARRANGEMENT);

		const cleared = await publishWorkPolicyVersion({
			policyId: policy.id,
			data: { regulation: { breakRules: [], collectiveArrangement: null } },
		});
		expect(cleared.success).toBe(true);
		expect(await arrangementOf(policy.id)).toBeNull();
		expect(await arrangementOf(copy.data.id)).toEqual(ARRANGEMENT);
	});

	it("is exported with the version in force on the export's date, and null without one", async () => {
		const policy = await created();
		const plain = await created(null, "Plain");
		const later: CollectiveArrangement = {
			reference: "TV Kino 2035",
			sector: "cinema",
			minFreeSundays: 6,
			holidayRule: "none",
			holidayWindowDays: null,
		};
		const published = await publishWorkPolicyVersion({
			policyId: policy.id,
			effectiveFromDate: "2035-07-01",
			data: { regulation: { breakRules: [], collectiveArrangement: later } },
		});
		if (!published.success) throw new Error(published.error);
		const exported = async (asOfDate: string) =>
			Object.fromEntries(
				(
					await loadWorkPoliciesForExport(db, harness.organizationId as string, asOfDate)
				).regulations.map((regulation) => [regulation.policyId, regulation.collectiveArrangement]),
			);
		expect(await exported("2035-06-30")).toEqual({ [policy.id]: ARRANGEMENT, [plain.id]: null });
		expect(await exported("2035-07-01")).toEqual({ [policy.id]: later, [plain.id]: null });
	});

	it("is judged by Scheduling and the review inbox once saved and assigned, and by a later version only from its date", async () => {
		const org = { id: harness.organizationId as string, timezone: "Europe/Berlin" };
		const covered = await fx.employee(org, "covered");
		const uncovered = await fx.employee(org, "uncovered");
		// Assigned today by the action's own clock, judged in a later year it covers all of: 52 Sundays.
		const now = localInstant("2035-11-14", "11:00", org.timezone);
		const reviewed = async (employeeId: string) =>
			(
				await reviewedSundayRestFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					now,
					employeeIds: [employeeId],
				})
			).map((finding) => finding.summary.limit?.value);
		const scheduled = async (employeeId: string) =>
			(
				await evaluateStatutoryScheduleWindow(
					db,
					{
						organizationId: org.id,
						timezone: org.timezone,
						window: { start: "2035-11-12", endExclusive: "2035-11-26" },
						employeeIds: [employeeId],
						now,
					},
					[sundayRestScheduleContributor],
				)
			).findings.map((finding) => finding.summary.limit?.value);
		// Sundays that may be worked of 52, by both projections.
		const workable = async (who: { employeeId: string }) => [
			await scheduled(who.employeeId),
			await reviewed(who.employeeId),
		];

		const policy = await created({ ...ARRANGEMENT, holidayRule: "none", holidayWindowDays: null });
		const assigned = await createWorkPolicyAssignment({
			policyId: policy.id,
			assignmentType: "employee",
			employeeId: covered.employeeId,
		});
		if (!assigned.success) throw new Error(assigned.error);
		const youth = youthSeed(admin);
		for (const who of [covered, uncovered]) {
			for (const sunday of sundaysOfYear(2035).slice(0, 42)) {
				await youth.work(org, who, sunday.toString(), "10:00", 240);
			}
		}
		expect(await workable(covered)).toEqual([[42], [42]]);
		expect(await workable(uncovered)).toEqual([[37], [37]]);

		// 14 from 1 July: (25 × 10 + 27 × 14) / 52 = 12.08, 13 must stay free.
		const published = await publishWorkPolicyVersion({
			policyId: policy.id,
			effectiveFromDate: "2035-07-01",
			data: {
				regulation: {
					breakRules: [],
					collectiveArrangement: { ...ARRANGEMENT, minFreeSundays: 14 },
				},
			},
		});
		if (!published.success) throw new Error(published.error);
		expect(await workable(covered)).toEqual([[39], [39]]);
		expect(await workable(uncovered)).toEqual([[37], [37]]);

		// A version reaching back is refused: a reduction is never retroactive.
		expect(
			await publishWorkPolicyVersion({
				policyId: policy.id,
				effectiveFromDate: "2026-01-01",
				data: { regulation: { breakRules: [], collectiveArrangement: ARRANGEMENT } },
			}),
		).toMatchObject({ success: false, refusal: "effective_date_in_past" });
	});

	it("enforces the same rules in the database", async () => {
		const policy = await created(null);
		const { rows } = await admin.query<{ id: string }>(
			`insert into work_policy_version
			 (organization_id, policy_id, version_number, effective_from_date, schedule_enabled, regulation_enabled, presence_enabled)
			 values ($1, $2, 99, '2030-01-01', false, true, false) returning id`,
			[harness.organizationId, policy.id],
		);
		/** Whether PostgreSQL takes the five columns; rolled back either way. */
		async function accepts(...columns: readonly (string | number | null)[]) {
			const client = await admin.connect();
			try {
				await client.query("begin");
				await client.query(
					`insert into work_policy_regulation
					 (policy_id, policy_version_id, updated_at, collective_arrangement_reference,
					  collective_arrangement_sector, collective_arrangement_min_free_sundays,
					  collective_arrangement_holiday_rule, collective_arrangement_holiday_window_days)
					 values ($1, $2, now(), $3, $4, $5, $6, $7)`,
					[policy.id, rows[0]?.id, ...columns],
				);
				return true;
			} catch (error) {
				expect(error).toMatchObject({
					constraint: "work_policy_regulation_collective_arrangement_check",
				});
				return false;
			} finally {
				await client.query("rollback");
				client.release();
			}
		}

		expect(await accepts(null, null, null, null, null)).toBe(true);
		for (const [sector, floor] of Object.entries(collectiveArrangementSectorFloors)) {
			expect([sector, await accepts("TV", sector, floor, "statutory", null)]).toEqual([
				sector,
				true,
			]);
			expect([sector, await accepts("TV", sector, floor - 1, "statutory", null)]).toEqual([
				sector,
				false,
			]);
			expect([sector, await accepts("TV", sector, 16, "statutory", null)]).toEqual([sector, false]);
		}
		expect(await accepts("TV", "transport", 10, "none", null)).toBe(true);
		expect(await accepts("TV", "transport", 10, "own_window", 366)).toBe(true);
		// The reference: one line of at most 500 code points, as the writer stores it.
		const reference = (value: string) => accepts(value, "transport", 10, "statutory", null);
		expect(await reference("TV")).toBe(true);
		expect(await reference("TVöD-K § 6.1")).toBe(true);
		expect(await reference("\u{1F3E5}".repeat(500))).toBe(true);
		for (const value of [
			"",
			"\t",
			"TV\t1",
			"TV 1\nTV 2",
			"TV 1\r\nTV 2",
			"\nTV",
			"TV\n",
			" TV",
			"TV ",
			"TV  1",
			// Unicode white space and line breaks, also those PostgreSQL's locale does not know.
			"\u000b",
			"\u0085",
			"\u00a0",
			"\u1680",
			"\u2003",
			"\u2028",
			"\u2029",
			"\u202f",
			"\u205f",
			"\u3000",
			"\ufeff",
			"TV\u00a01",
			"TV\u20281",
			"TV\u0085",
			"a".repeat(501),
			"\u{1F3E5}".repeat(501),
		]) {
			expect([value, await reference(value)]).toEqual([value, false]);
		}
		for (const columns of [
			[null, "transport", 10, "statutory", null],
			["  ", "transport", 10, "statutory", null],
			["TV", null, 10, "statutory", null],
			["TV", "unknown", 15, "statutory", null],
			["TV", "transport", null, "statutory", null],
			["TV", "transport", 10, null, null],
			["TV", "transport", 10, "unknown", null],
			["TV", "transport", 10, "statutory", 90],
			["TV", "transport", 10, "none", 90],
			["TV", "transport", 10, "own_window", null],
			["TV", "transport", 10, "own_window", 1],
			["TV", "transport", 10, "own_window", 367],
			[null, null, null, null, 90],
		]) {
			expect([columns, await accepts(...columns)]).toEqual([columns, false]);
		}
	});
});
