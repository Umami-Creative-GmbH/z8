/**
 * #1979: My Requests lists an employee's ArbZG compliance exceptions, read from a disposable
 * PostgreSQL database: a pending exception past its window reads as expired, and nothing crosses
 * employees or organizations. Expense reports are listed by Travel Expenses (#2240), tested in
 * `travel-expenses/report-own-requests.integration.test.ts`.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const { getSelfServiceRequests } = await import("./get-self-service-requests");

const admin = integrationAdminPool();
const ORG = "t1979-org";
const OTHER_ORG = "t1979-other";
const NOW = new Date("2026-11-20T12:00:00.000Z");
const ids = {
	requester: "e1979000-0000-4000-8000-000000000001",
	reviewer: "e1979000-0000-4000-8000-000000000002",
	colleague: "e1979000-0000-4000-8000-000000000003",
	foreigner: "e1979000-0000-4000-8000-000000000004",
	exceptionOpen: "e1979200-0000-4000-8000-000000000001",
	exceptionLapsed: "e1979200-0000-4000-8000-000000000002",
	exceptionRejected: "e1979200-0000-4000-8000-000000000003",
	exceptionUsed: "e1979200-0000-4000-8000-000000000004",
	exceptionColleague: "e1979200-0000-4000-8000-000000000005",
	exceptionForeign: "e1979200-0000-4000-8000-000000000006",
	exceptionExpired: "e1979200-0000-4000-8000-000000000007",
} as const;

async function cleanup() {
	await admin.query("delete from organization where id in ($1, $2)", [ORG, OTHER_ORG]);
	await admin.query('delete from "user" where id like $1', ["t1979-%"]);
}

async function exception(
	id: string,
	input: {
		status: "pending" | "approved" | "rejected" | "expired" | "used";
		validUntil: string;
		rejectionReason?: string;
		employeeId?: string;
		organizationId?: string;
	},
) {
	await admin.query(
		`insert into compliance_exception (id, organization_id, employee_id, exception_type, status, reason,
		   valid_from, valid_until, approved_at, rejected_at, rejection_reason, created_by, updated_at)
		 values ($1, $2, $3, 'overtime_daily', $4, 'Release night', $5::timestamptz - interval '24 hours', $5,
		   $6, $7, $8, 't1979-requester', now())`,
		[
			id,
			input.organizationId ?? ORG,
			input.employeeId ?? ids.requester,
			input.status,
			input.validUntil,
			input.status === "approved" || input.status === "used" ? "2026-11-19T08:00:00Z" : null,
			input.status === "rejected" ? "2026-11-19T08:00:00Z" : null,
			input.rejectionReason ?? null,
		],
	);
}

async function seed() {
	await cleanup();
	await admin.query(
		`insert into organization (id, name, slug, timezone, created_at) values
		 ($1, 'Requests', $1, 'Europe/Berlin', now()), ($2, 'Other', $2, 'UTC', now())`,
		[ORG, OTHER_ORG],
	);
	for (const [name, organizationId] of [
		["requester", ORG],
		["reviewer", ORG],
		["colleague", ORG],
		["foreigner", OTHER_ORG],
	] as const) {
		await admin.query(
			'insert into "user" (id, name, email, created_at, updated_at) values ($1, $1, $2, now(), now())',
			[`t1979-${name}`, `t1979-${name}@example.test`],
		);
		await admin.query(
			"insert into employee (id, user_id, organization_id, role, updated_at) values ($1, $2, $3, 'employee', now())",
			[ids[name], `t1979-${name}`, organizationId],
		);
	}

	await exception(ids.exceptionOpen, { status: "pending", validUntil: "2026-11-21T06:00:00Z" });
	await exception(ids.exceptionLapsed, { status: "pending", validUntil: "2026-11-20T06:00:00Z" });
	await exception(ids.exceptionRejected, {
		status: "rejected",
		validUntil: "2026-11-21T06:00:00Z",
		rejectionReason: "Team is fully staffed",
	});
	await exception(ids.exceptionUsed, { status: "used", validUntil: "2026-11-20T06:00:00Z" });
	await exception(ids.exceptionColleague, {
		status: "pending",
		validUntil: "2026-11-21T06:00:00Z",
		employeeId: ids.colleague,
	});
	await exception(ids.exceptionForeign, {
		status: "pending",
		validUntil: "2026-11-21T06:00:00Z",
		employeeId: ids.foreigner,
		organizationId: OTHER_ORG,
	});
}

/** The viewer's own zone, unlike the organization's (Europe/Berlin): windows are read in it. */
const VIEWER_TIME_ZONE = "America/New_York";

async function requestsOf(employeeId: string, organizationId = ORG) {
	const result = await getSelfServiceRequests({
		employeeId,
		organizationId,
		now: NOW,
		sources: ["compliance_exception"],
		timeZone: VIEWER_TIME_ZONE,
	});
	expect(result.sourceErrors).toEqual([]);
	return result.items;
}

describe("My Requests compliance exceptions (#1979)", () => {
	beforeEach(seed);
	afterAll(cleanup);

	it("shows a pending exception past its window as expired and keeps decided ones", async () => {
		const items = await requestsOf(ids.requester);
		const statuses = Object.fromEntries(
			items
				.filter((item) => item.sourceType === "compliance_exception")
				.map((item) => [item.sourceId, item.status]),
		);

		expect(statuses).toEqual({
			[ids.exceptionOpen]: "pending",
			[ids.exceptionLapsed]: "expired",
			[ids.exceptionRejected]: "rejected",
			[ids.exceptionUsed]: "approved",
		});
		expect(items.find((item) => item.sourceId === ids.exceptionRejected)).toMatchObject({
			decisionReason: "Team is fully staffed",
			details: { kind: "compliance_exception", exceptionType: "overtime_daily" },
		});
	});

	it("counts what is in review, needs a fix, was decided in the last 30 days, and in total", async () => {
		const result = await getSelfServiceRequests({
			employeeId: ids.requester,
			organizationId: ORG,
			now: NOW,
			sources: ["compliance_exception"],
			timeZone: VIEWER_TIME_ZONE,
		});

		// In review: the open exception. Decided: the rejected and the used exception; the expired
		// exception is none of these.
		expect(result.counts).toEqual({
			pending: 1,
			requiredFixes: 0,
			recentDecisions: 2,
			total: 4,
		});
	});

	it("shows a persisted expired exception as expired, undecided", async () => {
		await exception(ids.exceptionExpired, {
			status: "expired",
			validUntil: "2026-11-19T06:00:00Z",
		});

		const item = (await requestsOf(ids.requester)).find(
			(candidate) => candidate.sourceId === ids.exceptionExpired,
		);

		expect(item).toMatchObject({ status: "expired", resolvedAt: null, decisionReason: null });
	});

	it("never shows another employee's or organization's requests", async () => {
		expect((await requestsOf(ids.colleague)).map((item) => item.sourceId)).toEqual([
			ids.exceptionColleague,
		]);
		expect(await requestsOf(ids.requester, OTHER_ORG)).toEqual([]);
		expect((await requestsOf(ids.foreigner, OTHER_ORG)).map((item) => item.sourceId)).toEqual([
			ids.exceptionForeign,
		]);
		expect(await requestsOf(ids.foreigner)).toEqual([]);
	});
});
