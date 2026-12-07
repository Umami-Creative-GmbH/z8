/**
 * #2199, #2256: the allowance editor and the settings list read the canonical row for the year
 * (`updated_at desc, id desc`), the one the balance reader and the allowance writers use, even when
 * legacy duplicates exist.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import type { StubCaller } from "@/test/organization-action";

const harness = vi.hoisted(() => ({ caller: null as StubCaller | null }));

vi.mock("@/lib/effect/runtime", async () => {
	const { db } = await import("@/db");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		organizationActionStubLayer(() => harness.caller, { db }),
	);
});

const { getEmployeeAllowance, getEmployeesWithAllowances } = await import("./actions");

describe("canonical allowance reads (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	afterEach(async () => {
		harness.caller = null;
		await fixture?.close();
	});

	async function insertAllowance(values: {
		id: string;
		employeeId: string;
		customAnnualDays: string;
		updatedAt: string;
	}) {
		await fixture.pool.query(
			`insert into employee_vacation_allowance
			 (id, employee_id, year, custom_annual_days, created_at, updated_at)
			 values ($1, $2, 2027, $3, $4, $4)`,
			[values.id, values.employeeId, values.customAnnualDays, values.updatedAt],
		);
	}

	function asOwner() {
		harness.caller = {
			userId: fixture.ownerUserId,
			activeOrganizationId: fixture.organizationId,
			membershipRole: "owner",
			employee: { id: fixture.ownerEmployeeId, role: "admin", former: false },
		};
	}

	it("opens the editor on the most recently updated row when legacy duplicates exist", async () => {
		fixture = await createLifecycleDatabaseFixture();
		await insertAllowance({
			id: "00000000-0000-4000-8000-00000000000f",
			employeeId: fixture.employeeId,
			customAnnualDays: "25",
			updatedAt: "2027-02-01T00:00:00Z",
		});
		await insertAllowance({
			id: "00000000-0000-4000-8000-000000000001",
			employeeId: fixture.employeeId,
			customAnnualDays: "28",
			updatedAt: "2027-03-01T00:00:00Z",
		});
		asOwner();

		const result = await getEmployeeAllowance({ employeeId: fixture.employeeId, year: 2027 });

		if (!result.success) throw new Error(JSON.stringify(result));
		expect(result.data.vacationAllowances[0]).toMatchObject({ customAnnualDays: "28" });
	});

	it("breaks an updated_at tie in the editor by the greater id", async () => {
		fixture = await createLifecycleDatabaseFixture();
		await insertAllowance({
			id: "00000000-0000-4000-8000-000000000001",
			employeeId: fixture.employeeId,
			customAnnualDays: "25",
			updatedAt: "2027-02-01T00:00:00Z",
		});
		await insertAllowance({
			id: "00000000-0000-4000-8000-00000000000f",
			employeeId: fixture.employeeId,
			customAnnualDays: "28",
			updatedAt: "2027-02-01T00:00:00Z",
		});
		asOwner();

		const result = await getEmployeeAllowance({ employeeId: fixture.employeeId, year: 2027 });

		if (!result.success) throw new Error(JSON.stringify(result));
		expect(result.data.vacationAllowances[0]).toMatchObject({ customAnnualDays: "28" });
	});

	it("lists only the most recently updated row in settings, the greater id on a tie", async () => {
		fixture = await createLifecycleDatabaseFixture();
		await insertAllowance({
			id: "00000000-0000-4000-8000-0000000000ff",
			employeeId: fixture.employeeId,
			customAnnualDays: "25",
			updatedAt: "2027-02-01T00:00:00Z",
		});
		await insertAllowance({
			id: "00000000-0000-4000-8000-000000000001",
			employeeId: fixture.employeeId,
			customAnnualDays: "26",
			updatedAt: "2027-03-01T00:00:00Z",
		});
		await insertAllowance({
			id: "00000000-0000-4000-8000-00000000000f",
			employeeId: fixture.employeeId,
			customAnnualDays: "28",
			updatedAt: "2027-03-01T00:00:00Z",
		});
		asOwner();

		const result = await getEmployeesWithAllowances(2027);

		if (!result.success) throw new Error(JSON.stringify(result));
		const listed = result.data.find((row) => row.id === fixture.employeeId);
		expect(listed?.vacationAllowances).toEqual([
			expect.objectContaining({ customAnnualDays: "28" }),
		]);
	});
});
