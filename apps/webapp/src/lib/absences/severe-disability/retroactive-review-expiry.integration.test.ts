/**
 * #2141: restored § 208 differences never expire automatically, also after a following carryover
 * moved them into a stored German-protected row, where a leave notice or a confirmed continuous
 * incapacity would otherwise date them. Against PostgreSQL.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/severe-disability
 */

import { randomUUID } from "node:crypto";
import { Temporal } from "temporal-polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	LifecycleDatabaseFixture,
	SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const session = vi.hoisted(() => ({ userId: "", organizationId: "" }));
vi.mock("temporal-polyfill", async (original) =>
	(await import("@/test/integration-harness")).temporalPolyfill(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: session.userId, role: "user", email: "retroactive-review@test.invalid" },
				session: {
					id: session.userId,
					userId: session.userId,
					activeOrganizationId: session.organizationId,
				},
			}),
		},
	},
}));

const { absenceCategory, absenceEntry, vacationAllowance, vacationPolicyExpiryClassification } =
	await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { loadVacationBalances } = await import("../vacation-balance-store");
const { commitAnnualVacationCarryover, expireCommittedVacationCarryover } =
	await import("../vacation-carryover");
const { recordContinuousIncapacityReview } =
	await import("@/app/[locale]/(app)/settings/vacation/incapacity-review-actions");
const { recordExternalLeaveNotice, documentLeaveOpportunity } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-notice-actions");
const { recordSevereDisabilityPeriod } = await import("./severe-disability");
const { reviewSevereDisabilityLeaveDifference } = await import("./retroactive-review");

describe("restored § 208 differences across a following carryover (#2141)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
	let fixture: LifecycleDatabaseFixture;
	let worker: SeededEmployee;

	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01' where organization_id=$1",
			[fixture.organizationId],
		);
		worker = await fixture.seedEmployee({ startDate: new Date("2020-01-01T00:00:00.000Z") });
		session.organizationId = fixture.organizationId;
		session.userId = fixture.ownerUserId;
	});
	afterEach(async () => {
		vi.useRealTimers();
		await fixture?.close();
	});

	function at(instant: string) {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(instant));
	}

	/**
	 * 2026 committed without a status; the status recorded later from 1 July 2026 (3 days),
	 * restored in February 2027 and carried into 2028 by the 2027 year-end.
	 */
	async function restoreAndCarryInto2028() {
		const [policy] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${randomUUID()}`,
				startDate: "2025-01-01",
				isCompanyDefault: true,
				defaultAnnualDays: "30",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				allowCarryover: true,
				maxCarryoverDays: "10",
				carryoverExpiryMonths: 3,
				createdBy: fixture.ownerUserId,
			})
			.returning();
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId: policy.id,
			expiryRules: "german",
			classifiedBy: fixture.ownerUserId,
		});
		const commit = async (year: number) => {
			const result = await commitAnnualVacationCarryover(
				fixture.organizationId,
				year,
				fixture.ownerUserId,
				"UTC",
			);
			expect(result.errors).toEqual([]);
		};
		// All 30 days of 2026 taken: the restored days are the only 2026 leave that reaches 2028.
		const [category] = await fixture.db
			.insert(absenceCategory)
			.values({ organizationId: fixture.organizationId, name: "Vacation", type: "vacation" })
			.returning();
		await fixture.db.insert(absenceEntry).values({
			organizationId: fixture.organizationId,
			employeeId: worker.employeeId,
			categoryId: category.id,
			startDate: "2026-01-05",
			endDate: "2026-02-13",
			status: "approved",
		});
		await commit(2026);
		await recordSevereDisabilityPeriod(
			{
				organizationId: fixture.organizationId,
				actorUserId: fixture.ownerUserId,
				employeeId: worker.employeeId,
				validFrom: "2026-07-01",
				validUntil: "2026-12-31",
			},
			{ database: fixture.db },
		);
		await reviewSevereDisabilityLeaveDifference(
			{
				organizationId: fixture.organizationId,
				actorUserId: fixture.ownerUserId,
				employeeId: worker.employeeId,
				earningYear: 2026,
				baselineDays: 0,
				derivedDays: 3,
				decision: "restored",
				reasonCode: null,
			},
			{
				database: fixture.db,
				clock: { nowInstant: () => Temporal.Instant.from("2027-02-15T09:00:00Z") },
			},
		);
		await commit(2027);
	}

	async function restored2026(currentDate: Date) {
		const result = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [worker.employeeId],
			year: 2028,
			timezone: "UTC",
			currentDate,
		});
		return result.balances
			.get(worker.employeeId)
			?.earningYears?.filter((row) => row.earningYear === 2026 && row.portion === "statutory");
	}

	it("keeps them through a confirmed continuous incapacity's 15-month deadline", async () => {
		await restoreAndCarryInto2028();
		at("2028-04-10T09:00:00Z");
		const confirmed = await recordContinuousIncapacityReview({
			employeeId: worker.employeeId,
			leaveYear: 2026,
			finding: "continuous",
			incapableThroughoutLeaveYear: true,
			incapableThroughDeadline: true,
			basis: "Certificates cover 1 January 2026 to 30 April 2028 without a gap.",
		});
		if (!confirmed.success) throw new Error(confirmed.error);

		const afterDeadline = new Date("2028-06-01T00:00:00.000Z");
		vi.useRealTimers();
		await expireCommittedVacationCarryover(
			fixture.organizationId,
			fixture.ownerUserId,
			afterDeadline,
			"UTC",
		);
		const rows = await restored2026(afterDeadline);
		expect(rows?.reduce((sum, row) => sum + row.remainingDays, 0)).toBe(3);
		expect(rows?.every((row) => !row.expired && row.expiryDate === null)).toBe(true);
	});

	it("lets a notice of a later leave year cover the days they spared before its delivery", async () => {
		// In 2028: the restored 2026 days and 30 days of 2027. A day off in January uses the older
		// 2026 days first, so a 2027 notice delivered in February still covers all 30 2027 days.
		await restoreAndCarryInto2028();
		const [category] = await fixture.db
			.insert(absenceCategory)
			.values({ organizationId: fixture.organizationId, name: "Leave", type: "vacation" })
			.returning();
		await fixture.db.insert(absenceEntry).values({
			organizationId: fixture.organizationId,
			employeeId: worker.employeeId,
			categoryId: category.id,
			startDate: "2028-01-10",
			endDate: "2028-01-10",
			status: "approved",
		});
		at("2028-02-01T10:00:00Z");
		const notice = await recordExternalLeaveNotice({
			employeeId: worker.employeeId,
			leaveYear: 2027,
			days: 30,
			deliveredOn: "2028-02-01",
			deliveryMethod: "letter",
			deliveryDetails: null,
			deadline: "2028-06-30",
			requestedToTakeLeave: true,
			warnedOfLapse: true,
			supportingDocuments: null,
		});
		if (!notice.success) throw new Error(notice.error);
		const documented = await documentLeaveOpportunity({
			noticeId: notice.data.id,
			basis: "No operational block; the team plan left June free.",
		});
		if (!documented.success) throw new Error(documented.error);
		vi.useRealTimers();

		const result = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [worker.employeeId],
			year: 2028,
			timezone: "UTC",
			currentDate: new Date("2028-03-01T00:00:00.000Z"),
		});
		const rows = result.balances.get(worker.employeeId)?.earningYears ?? [];
		const covered = rows
			.filter((row) => row.earningYear === 2027 && row.noticeId === notice.data.id)
			.reduce((sum, row) => sum + row.days, 0);
		expect(covered).toBe(30);
		// The restored days stay outside any notice and give the January day.
		const restored = rows.filter((row) => row.earningYear === 2026);
		expect(restored.every((row) => !row.noticeId && row.expiryDate === null)).toBe(true);
		expect(restored.reduce((sum, row) => sum + row.usedDays, 0)).toBe(1);
	});

	it("keeps them through a leave notice covering their leave year", async () => {
		await restoreAndCarryInto2028();
		at("2028-02-01T10:00:00Z");
		const notice = await recordExternalLeaveNotice({
			employeeId: worker.employeeId,
			leaveYear: 2026,
			days: 3,
			deliveredOn: "2028-02-01",
			deliveryMethod: "letter",
			deliveryDetails: null,
			deadline: "2028-06-30",
			requestedToTakeLeave: true,
			warnedOfLapse: true,
			supportingDocuments: null,
		});
		if (!notice.success) throw new Error(notice.error);
		const documented = await documentLeaveOpportunity({
			noticeId: notice.data.id,
			basis: "No operational block; the team plan left June free.",
		});
		if (!documented.success) throw new Error(documented.error);

		const afterDeadline = new Date("2028-07-02T00:00:00.000Z");
		vi.useRealTimers();
		await expireCommittedVacationCarryover(
			fixture.organizationId,
			fixture.ownerUserId,
			afterDeadline,
			"UTC",
		);
		const rows = await restored2026(afterDeadline);
		expect(rows?.reduce((sum, row) => sum + row.remainingDays, 0)).toBe(3);
		expect(rows?.every((row) => !row.expired && !row.noticeId)).toBe(true);
	});
});
