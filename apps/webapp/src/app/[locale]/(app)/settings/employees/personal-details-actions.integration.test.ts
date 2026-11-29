/**
 * The employee page's personal details actions on PostgreSQL (#2071): a member
 * holding a payroll access grant that covers the employee reveals, changes and
 * ends their bank account and health insurance (#2070) through the actions,
 * decided by the personal details module alone; an uncovered member is refused.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const caller = vi.hoisted(() => ({ userId: "", organizationId: "" }));
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);
vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: caller.userId, role: "user" },
				session: {
					id: "personal-details-actions-session",
					userId: caller.userId,
					activeOrganizationId: caller.organizationId,
				},
			}),
		},
	},
}));

const {
	changeEmployeeBankAccount,
	changeEmployeeHealthInsurance,
	endEmployeePersonalDetails,
	requestOwnBankAccountChange,
	requestOwnHealthInsuranceChange,
	revealEmployeePersonalDetails,
	withdrawOwnPersonalDetailsRequest,
} = await import("./personal-details-actions");

const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };

describe("personal details actions for a member payroll access holder", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let holder: SeededEmployee;
	let covered: SeededEmployee;
	let uncovered: SeededEmployee;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
		holder = await fixture.seedEmployee();
		covered = await fixture.seedEmployee();
		uncovered = await fixture.seedEmployee();
		const grant = randomUUID();
		await fixture.pool.query(
			"insert into payroll_access_grant(id,organization_id,payroll_employee_id,scope,created_by,updated_at) values($1,$2,$3,'specific',$4,now())",
			[grant, fixture.organizationId, holder.employeeId, fixture.ownerUserId],
		);
		await fixture.pool.query(
			"insert into payroll_access_employee(organization_id,grant_id,employee_id,created_by) values($1,$2,$3,$4)",
			[fixture.organizationId, grant, covered.employeeId, fixture.ownerUserId],
		);
		caller.userId = holder.userId;
		caller.organizationId = fixture.organizationId;
	});
	afterAll(async () => {
		await fixture.close();
	});

	it("changes, reveals and ends the covered employee's bank account", async () => {
		await expect(
			changeEmployeeBankAccount({
				employeeId: covered.employeeId,
				validFrom: "2026-01-01",
				...ERIKA,
			}),
		).resolves.toMatchObject({ success: true, data: { replaced: false } });

		const revealed = await revealEmployeePersonalDetails({ employeeId: covered.employeeId });
		expect(revealed).toMatchObject({
			success: true,
			data: { viewer: { mayChange: true, revealed: true } },
		});
		expect(revealed.success && revealed.data.bankAccount.history[0]?.value?.iban).toBe(ERIKA.iban);

		await expect(
			endEmployeePersonalDetails({
				employeeId: covered.employeeId,
				part: "bank_account",
				validFrom: "2026-03-01",
			}),
		).resolves.toMatchObject({ success: true, data: { replaced: false } });
	});

	it("records and ends the covered employee's health insurance", async () => {
		await expect(
			changeEmployeeHealthInsurance({
				employeeId: covered.employeeId,
				validFrom: "2026-01-01",
				kind: "statutory",
				betriebsnummer: "15027365",
			}),
		).resolves.toMatchObject({ success: true, data: { replaced: false } });

		const revealed = await revealEmployeePersonalDetails({ employeeId: covered.employeeId });
		expect(revealed.success && revealed.data.healthInsurance?.current?.value).toEqual({
			kind: "statutory",
			insurerName: "Techniker Krankenkasse",
			betriebsnummer: "15027365",
		});

		await expect(
			endEmployeePersonalDetails({
				employeeId: covered.employeeId,
				part: "health_insurance",
				validFrom: "2026-03-01",
			}),
		).resolves.toMatchObject({ success: true, data: { replaced: false } });
	});

	it("refuses every action on an employee the grant does not cover", async () => {
		for (const result of [
			await changeEmployeeBankAccount({
				employeeId: uncovered.employeeId,
				validFrom: "2026-01-01",
				...ERIKA,
			}),
			await revealEmployeePersonalDetails({ employeeId: uncovered.employeeId }),
			await endEmployeePersonalDetails({
				employeeId: uncovered.employeeId,
				part: "bank_account",
				validFrom: "2026-03-01",
			}),
			await changeEmployeeHealthInsurance({
				employeeId: uncovered.employeeId,
				validFrom: "2026-01-01",
				kind: "private",
				insurerName: "Allianz Private",
			}),
		]) {
			expect(result.success).toBe(false);
		}
	});

	it("requests a change to the holder's own bank account and withdraws it (#2072)", async () => {
		const requested = await requestOwnBankAccountChange({
			validFrom: "2099-01-01",
			...ERIKA,
			reason: "New bank",
		});
		expect(requested).toMatchObject({ success: true, data: { status: "open" } });
		const requestId = requested.success ? requested.data.requestId : "";

		await expect(
			requestOwnBankAccountChange({ validFrom: "2099-02-01", ...ERIKA }),
		).resolves.toMatchObject({ success: false, refusal: "request_open" });
		await expect(withdrawOwnPersonalDetailsRequest({ requestId })).resolves.toMatchObject({
			success: true,
			data: { status: "withdrawn" },
		});
		await expect(withdrawOwnPersonalDetailsRequest({ requestId })).resolves.toMatchObject({
			success: false,
			refusal: "request_not_open",
		});
	});

	it("takes a reason of up to 2,000 characters once trimmed, as the request stores it, and no longer one", async () => {
		const tooLong = await requestOwnBankAccountChange({
			validFrom: "2099-01-01",
			...ERIKA,
			reason: "x".repeat(2001),
		});
		expect(tooLong).toMatchObject({ success: false });
		const requested = await requestOwnBankAccountChange({
			validFrom: "2099-01-01",
			...ERIKA,
			reason: `  ${"x".repeat(2000)}  `,
		});
		expect(requested).toMatchObject({ success: true, data: { status: "open" } });
		const requestId = requested.success ? requested.data.requestId : "";
		await expect(withdrawOwnPersonalDetailsRequest({ requestId })).resolves.toMatchObject({
			success: true,
		});
		const tooLongInsurance = await requestOwnHealthInsuranceChange({
			validFrom: "2099-01-01",
			kind: "private",
			insurerName: "Allianz Private",
			reason: "x".repeat(2001),
		});
		expect(tooLongInsurance).toMatchObject({ success: false });
	});

	it("requests a change to the holder's own health insurance next to a bank account request (#2073)", async () => {
		await requestOwnBankAccountChange({ validFrom: "2099-01-01", ...ERIKA });
		const requested = await requestOwnHealthInsuranceChange({
			validFrom: "2099-01-01",
			kind: "statutory",
			betriebsnummer: "15027365",
			reason: "Switched to TK",
		});
		expect(requested).toMatchObject({ success: true, data: { status: "open" } });

		await expect(
			requestOwnHealthInsuranceChange({
				validFrom: "2099-02-01",
				kind: "private",
				insurerName: "Allianz Private",
			}),
		).resolves.toMatchObject({ success: false, refusal: "request_open" });
		const requestId = requested.success ? requested.data.requestId : "";
		await expect(withdrawOwnPersonalDetailsRequest({ requestId })).resolves.toMatchObject({
			success: true,
		});
		await expect(
			requestOwnHealthInsuranceChange({
				validFrom: "2099-02-01",
				kind: "statutory",
				betriebsnummer: "97352653",
			}),
		).resolves.toMatchObject({
			success: false,
			refusal: "invalid_input",
			details: { fields: { betriebsnummer: "insurer_removed" } },
		});
	});
});
