/**
 * My Requests over its real sources on PostgreSQL (#2242, spec #2233, Approvals ADR 0006): with
 * every kind of request filed by the employee, a colleague, the same person in a second
 * organization and a stranger there, each of them lists exactly their own.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/self-service-requests
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { requestPersonalDetailsChange } from "@/lib/organization/personal-details/personal-details";
import { ownRequestKey } from "./own-request";
import { listMyOwnRequests } from "./registry";
import type { SelfServiceRequestSourceType } from "./types";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

/** One person as an employee of one organization. */
interface Requester {
	organizationId: string;
	employeeId: string;
	userId: string;
}

const NOW = parseInstant("2026-12-06T12:00:00Z");
const clock = { nowInstant: () => parseInstant("2026-12-01T10:00:00Z") };
const WORK = { workLocationType: "office", workCategoryId: null };
const CORRECTION = { action: "edit", ...WORK };

describe("My Requests over the real registry (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let employee: Requester;
	let colleague: Requester;
	/** The employee's own user, employed in the second organization too. */
	let employeeElsewhere: Requester;
	let stranger: Requester;
	const filed = new Map<Requester, string[]>();

	/** Files one or more requests of each kind; a kind left out is a type error. */
	const fileRequest = {
		// One stored as a legacy request and one as a canonical workflow: My Requests lists both.
		async time_correction(requester) {
			const request = await insertedId(
				`insert into approval_request
				 (organization_id, entity_type, entity_id, requested_by, approver_id, status, metadata, updated_at)
				 values ($1, 'time_entry', $2, $3, $3, 'pending', $4, now()) returning id`,
				[
					requester.organizationId,
					randomUUID(),
					requester.employeeId,
					JSON.stringify({ timeCorrection: CORRECTION }),
				],
			);
			const workflow = await insertedId(
				`insert into approval_workflow
				 (organization_id, workflow_type, source_type, source_id, requester_employee_id, status,
				  policy_snapshot, context_snapshot, display_snapshot, updated_at)
				 values ($1, 'time_correction', 'time_entry', $2, $3, 'pending', '{}', $4, $5, now())
				 returning id`,
				[
					requester.organizationId,
					randomUUID(),
					requester.employeeId,
					JSON.stringify({
						timeCorrection: CORRECTION,
						timeCorrectionOriginalWorkMetadata: WORK,
						submission: {
							key: randomUUID(),
							resultKind: "default_created",
							originalStatus: "pending",
						},
					}),
					JSON.stringify({
						displayPayload: {
							title: "Time correction",
							action: "edit",
							endpoints: [],
							workMetadata: { original: WORK, requested: WORK },
						},
						searchText: "",
					}),
				],
			);
			return [request, workflow];
		},
		async absence(requester) {
			const category = await insertedId(
				`insert into absence_category (organization_id, type, name, updated_at)
				 values ($1, 'vacation', 'Vacation', now()) returning id`,
				[requester.organizationId],
			);
			return [
				await insertedId(
					`insert into absence_entry
					 (organization_id, employee_id, category_id, start_date, end_date, status, updated_at)
					 values ($1, $2, $3, '2026-12-21', '2026-12-24', 'pending', now()) returning id`,
					[requester.organizationId, requester.employeeId, category],
				),
			];
		},
		async travel_expense_claim(requester) {
			return [
				await insertedId(
					`insert into travel_expense_claim
					 (organization_id, employee_id, type, status, trip_start, trip_end, trip_start_date,
					  trip_end_date, trip_date_time_zone, original_currency, original_amount,
					  calculated_currency, calculated_amount, submitted_at, created_by, updated_at)
					 values ($1, $2, 'receipt', 'submitted', '2026-03-29', '2026-03-31', '2026-03-29',
					  '2026-03-31', 'UTC', 'EUR', '120.50', 'EUR', '120.50', now(), $3, now()) returning id`,
					[requester.organizationId, requester.employeeId, requester.userId],
				),
			];
		},
		async travel_expense_report(requester) {
			return [
				await insertedId(
					`insert into travel_expense_report
					 (organization_id, employee_id, kind, status, reimbursement_currency, submission_count,
					  submitted_at, created_by)
					 values ($1, $2, 'standalone', 'submitted', 'EUR', 1, now(), $3) returning id`,
					[requester.organizationId, requester.employeeId, requester.userId],
				),
			];
		},
		async compliance_exception(requester) {
			return [
				await insertedId(
					`insert into compliance_exception
					 (organization_id, employee_id, exception_type, status, reason, valid_from, valid_until,
					  created_by, updated_at)
					 values ($1, $2, 'overtime_daily', 'pending', 'Release night', '2026-12-06T06:00:00Z',
					  '2026-12-07T06:00:00Z', $3, now()) returning id`,
					[requester.organizationId, requester.employeeId, requester.userId],
				),
			];
		},
		async personal_details_change(requester) {
			const { requestId } = await requestPersonalDetailsChange(
				{
					organizationId: requester.organizationId,
					actorUserId: requester.userId,
					part: "bank_account",
					validFrom: "2027-01-01",
					value: { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null },
				},
				{ clock },
			);
			return [requestId];
		},
	} satisfies Record<SelfServiceRequestSourceType, (requester: Requester) => Promise<string[]>>;

	async function insertedId(statement: string, values: unknown[]): Promise<string> {
		const { rows } = await fixture.pool.query<{ id: string }>(statement, values);
		const id = rows[0]?.id;
		if (!id) throw new Error("Nothing was inserted");
		return id;
	}

	/** An organization whose time corrections are read from legacy requests and workflows alike. */
	async function organization(): Promise<string> {
		const organizationId = await fixture.createOrganization();
		await fixture.pool.query(
			`insert into approval_workflow_rollout
			 (organization_id, workflow_type, lifecycle_mode, side_effect_mode, updated_at)
			 values ($1, 'time_correction', 'complete', 'canonical', now())`,
			[organizationId],
		);
		await fixture.seedEmployee({ organizationId, role: "admin" });
		return organizationId;
	}

	async function hire(organizationId: string): Promise<Requester> {
		const { employeeId, userId } = await fixture.seedEmployee({ organizationId });
		return { organizationId, employeeId, userId };
	}

	/** Employs an existing user in another organization too, as the fixture seeds an employee. */
	async function alsoHire(userId: string, organizationId: string): Promise<Requester> {
		const startedAt = new Date("2026-01-01T00:00:00Z");
		await fixture.pool.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 values ($1, $2, $3, 'member', 'approved', $4)`,
			[randomUUID(), organizationId, userId, startedAt],
		);
		const employeeId = await insertedId(
			`insert into employee
			 (user_id, organization_id, role, is_active, start_date, updated_at, engagement_kind)
			 values ($1, $2, 'employee', true, $3, $3, 'employee') returning id`,
			[userId, organizationId, startedAt],
		);
		await fixture.pool.query(
			`insert into employee_employment_period
			 (organization_id, employee_id, status, started_at, start_provenance, engagement_kind)
			 values ($1, $2, 'open', $3, 'recorded', 'employee')`,
			[organizationId, employeeId, startedAt],
		);
		return { organizationId, employeeId, userId };
	}

	async function listed(requester: Requester) {
		const feed = await listMyOwnRequests({ ...requester, now: NOW });
		// A kind that failed to load would list nothing, and prove nothing.
		expect(feed.failedKinds).toEqual([]);
		return feed.items.map(ownRequestKey).toSorted();
	}

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
		const home = await organization();
		const elsewhere = await organization();
		employee = await hire(home);
		colleague = await hire(home);
		employeeElsewhere = await alsoHire(employee.userId, elsewhere);
		stranger = await hire(elsewhere);

		for (const requester of [employee, colleague, employeeElsewhere, stranger]) {
			const keys: string[] = [];
			for (const [kind, file] of Object.entries(fileRequest)) {
				for (const id of await file(requester)) keys.push(`${kind}:${id}`);
			}
			filed.set(requester, keys.toSorted());
		}
	});
	afterAll(async () => {
		await fixture.close();
	});

	it("lists every kind of the employee's own requests, and no one else's", async () => {
		for (const requester of [employee, colleague, employeeElsewhere, stranger]) {
			expect(await listed(requester)).toEqual(filed.get(requester));
		}
	});

	it("lists nothing for an employee read in an organization that is not theirs", async () => {
		// The same user in both organizations, so only the employee and organization tell them apart.
		expect(await listed({ ...employee, organizationId: employeeElsewhere.organizationId })).toEqual(
			[],
		);
		expect(await listed({ ...employeeElsewhere, organizationId: employee.organizationId })).toEqual(
			[],
		);
	});
});
