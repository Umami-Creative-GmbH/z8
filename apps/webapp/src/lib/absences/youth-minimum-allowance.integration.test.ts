/**
 * #2135: the youth minimum (§ 19 Abs. 2 JArbSchG) floors a minor's vacation allowance in the
 * shared balance store, against PostgreSQL, only under a German-designated vacation policy and
 * behind the vacation policy calculation rollout gate.
 *
 * Local contract: bun run --filter webapp test:integration
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDatabaseFixture } from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);

const { vacationAllowance, vacationPolicyAssignment, vacationPolicyExpiryClassification } =
	await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { loadVacationBalances } = await import("./vacation-balance-store");

describe("youth minimum vacation allowance (#2135)", () => {
	let fixture: LifecycleDatabaseFixture;

	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01' where organization_id=$1",
			[fixture.organizationId],
		);
	});
	afterEach(async () => {
		await fixture?.close();
	});

	async function admit() {
		await fixture.pool.query(
			"update vacation_policy_rollout set calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
	}

	async function vacationPolicy(
		expiryRules: "german" | "policy_terms" | null,
		options: { annualDays?: string; separateTerms?: boolean } = {},
	) {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${crypto.randomUUID()}`,
				startDate: "2027-01-01",
				isCompanyDefault: false,
				defaultAnnualDays: options.annualDays ?? "20",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				createdBy: fixture.ownerUserId,
			})
			.returning();
		if (expiryRules) {
			await fixture.db.insert(vacationPolicyExpiryClassification).values({
				organizationId: fixture.organizationId,
				policyId: created.id,
				expiryRules,
				...(options.separateTerms
					? { extraDaysSeparateTerms: true, extraDaysTermsBasis: "Contract § 7" }
					: {}),
				classifiedBy: fixture.ownerUserId,
			});
		}
		return created.id;
	}

	/** A 15-year-old on 1 January 2027, assigned the policy. */
	async function minorUnder(policyId: string) {
		const { employeeId } = await fixture.seedEmployee();
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			new Date("2011-06-01T00:00:00.000Z"),
			employeeId,
		]);
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId,
			assignmentType: "employee",
			employeeId,
			effectiveStartDate: "2027-01-01",
			createdBy: fixture.ownerUserId,
		});
		return employeeId;
	}

	async function allowanceOf(employeeId: string) {
		const { balances } = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2027,
			timezone: "UTC",
		});
		return balances.get(employeeId);
	}

	it("raises a minor's allowance to the youth minimum under a German-designated policy", async () => {
		const employeeId = await minorUnder(await vacationPolicy("german"));
		await admit();

		expect(await allowanceOf(employeeId)).toMatchObject({
			allowanceDays: 25,
			allowance: {
				fullAllowance: 25,
				statutoryMinimum: {
					policyDays: 20,
					days: 25,
					youth: { werktage: 30, days: 25, raisedAllowance: true },
				},
			},
		});
	});

	it("keeps the policy allowance under a policy that is unclassified or follows its own terms", async () => {
		const unclassified = await minorUnder(await vacationPolicy(null));
		const ownTerms = await minorUnder(await vacationPolicy("policy_terms"));
		await admit();

		for (const employeeId of [unclassified, ownTerms]) {
			const balance = await allowanceOf(employeeId);
			expect(balance?.allowanceDays).toBe(20);
			expect(balance?.allowance?.statutoryMinimum).toEqual({
				policyDays: 20,
				youth: null,
				days: 20,
			});
		}
	});

	it("reports an adult's effective statutory minimum without a youth minimum", async () => {
		const policyId = await vacationPolicy("german");
		const employeeId = await minorUnder(policyId);
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			new Date("1990-06-01T00:00:00.000Z"),
			employeeId,
		]);
		await admit();

		expect((await allowanceOf(employeeId))?.allowance?.statutoryMinimum).toEqual({
			policyDays: 20,
			youth: null,
			days: 20,
		});
	});

	it("counts the youth minimum as statutory, not extra, leave under separate terms", async () => {
		const ownLeave = async (annualDays: string) => {
			const policyId = await vacationPolicy("german", { annualDays, separateTerms: true });
			const employeeId = await minorUnder(policyId);
			await admit();
			const { yearLeave } = await loadVacationBalances(fixture.db, {
				organizationId: fixture.organizationId,
				employeeIds: [employeeId],
				year: 2027,
				timezone: "UTC",
			});
			return Object.fromEntries(
				(yearLeave.get(employeeId)?.leave ?? [])
					.filter((item) => item.earningYear === 2027)
					.map((item) => [item.portion, item.capacity]),
			);
		};

		expect(await ownLeave("24")).toEqual({ statutory: 25, extra: 0 });
		expect(await ownLeave("30")).toEqual({ statutory: 25, extra: 5 });
	});

	it("keeps the policy allowance while the rollout gate is closed", async () => {
		const policyId = await vacationPolicy("german");
		await fixture.pool.query("update vacation_allowance set is_company_default=true where id=$1", [
			policyId,
		]);
		const employeeId = await minorUnder(policyId);
		await fixture.pool.query(
			"update vacation_policy_rollout set calculations_enabled=false where organization_id=$1",
			[fixture.organizationId],
		);

		const balance = await allowanceOf(employeeId);
		expect(balance?.allowanceDays).toBe(20);
		expect(balance?.allowance?.statutoryMinimum).toBeUndefined();
	});
});
