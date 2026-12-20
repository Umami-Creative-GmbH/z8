/**
 * The compliance exception source of My Requests on PostgreSQL (#2241, spec #2233, Approvals ADR
 * 0006): the employee's own compliance exceptions as typed facts, the ArbZG limit each covers, its
 * planned duration and its validity window. One left undecided past its 24-hour validity shows as
 * expired, by a row-level rule that agrees with the SQL predicate for "awaiting a decision",
 * including exactly at valid-until.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/compliance
 */

import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { complianceException } from "@/db/schema";
import { type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { listMyOwnRequests } from "@/lib/self-service-requests/registry";
import { integrationAdminPool } from "@/test/integration-database";
import { listComplianceExceptionOwnRequests } from "./own-request-source";
import {
	awaitingComplianceExceptionDecision,
	complianceExceptionExpired,
	complianceExceptionInstant,
} from "./pending-compliance-exception";

const admin = integrationAdminPool();
const ORG = "t2241-org";
const OTHER_ORG = "t2241-other";
const NOW = parseInstant("2026-11-20T12:00:00Z");
const ids = {
	requester: "e2241000-0000-4000-8000-000000000001",
	colleague: "e2241000-0000-4000-8000-000000000002",
	foreigner: "e2241000-0000-4000-8000-000000000003",
	pending: "e2241100-0000-4000-8000-000000000001",
	approved: "e2241100-0000-4000-8000-000000000002",
	rejected: "e2241100-0000-4000-8000-000000000003",
	used: "e2241100-0000-4000-8000-000000000004",
	expired: "e2241100-0000-4000-8000-000000000005",
	lapsed: "e2241100-0000-4000-8000-000000000006",
	colleagues: "e2241100-0000-4000-8000-000000000007",
	foreign: "e2241100-0000-4000-8000-000000000008",
	justBefore: "e2241200-0000-4000-8000-000000000001",
	atEquality: "e2241200-0000-4000-8000-000000000002",
	justAfter: "e2241200-0000-4000-8000-000000000003",
	approvedAtEquality: "e2241200-0000-4000-8000-000000000004",
	halfBefore: "e2241200-0000-4000-8000-000000000005",
	halfAfter: "e2241200-0000-4000-8000-000000000006",
} as const;

async function cleanup() {
	await admin.query("delete from organization where id in ($1, $2)", [ORG, OTHER_ORG]);
	await admin.query('delete from "user" where id like $1', ["t2241-%"]);
}

async function exception(
	id: string,
	input: {
		status: "pending" | "approved" | "rejected" | "expired" | "used";
		exceptionType?: "rest_period" | "overtime_daily" | "overtime_weekly" | "overtime_monthly";
		plannedDurationMinutes?: number | null;
		validUntil: string;
		rejectionReason?: string;
		employeeId?: string;
		organizationId?: string;
	},
) {
	const decided = input.status !== "pending" && input.status !== "expired";
	await admin.query(
		`insert into compliance_exception (id, organization_id, employee_id, exception_type, status, reason,
		   planned_duration_minutes, valid_from, valid_until, approved_at, rejected_at, rejection_reason,
		   was_used, used_at, created_by, created_at, updated_at)
		 values ($1, $2, $3, $4, $5, 'Release night', $6, $7::timestamptz - interval '24 hours', $7,
		   $8, $9, $10, $11, $12, 't2241-requester', '2026-11-19T07:00:00Z', now())`,
		[
			id,
			input.organizationId ?? ORG,
			input.employeeId ?? ids.requester,
			input.exceptionType ?? "overtime_daily",
			input.status,
			input.plannedDurationMinutes === undefined ? 90 : input.plannedDurationMinutes,
			input.validUntil,
			decided && input.status !== "rejected" ? "2026-11-19T08:00:00Z" : null,
			input.status === "rejected" ? "2026-11-19T09:00:00Z" : null,
			input.rejectionReason ?? null,
			input.status === "used",
			input.status === "used" ? "2026-11-19T10:00:00Z" : null,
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
		["colleague", ORG],
		["foreigner", OTHER_ORG],
	] as const) {
		await admin.query(
			'insert into "user" (id, name, email, created_at, updated_at) values ($1, $1, $2, now(), now())',
			[`t2241-${name}`, `t2241-${name}@example.test`],
		);
		await admin.query(
			"insert into employee (id, user_id, organization_id, role, updated_at) values ($1, $2, $3, 'employee', now())",
			[ids[name], `t2241-${name}`, organizationId],
		);
	}
}

function listed(employeeId: string, organizationId = ORG) {
	return listComplianceExceptionOwnRequests({ organizationId, employeeId, now: NOW });
}

describe("compliance exception source of My Requests", () => {
	beforeEach(seed);
	afterAll(cleanup);

	it("lists each exception with its limit, planned duration and validity window, view-only", async () => {
		await exception(ids.pending, { status: "pending", validUntil: "2026-11-21T06:00:00Z" });
		await exception(ids.approved, {
			status: "approved",
			exceptionType: "rest_period",
			plannedDurationMinutes: null,
			validUntil: "2026-11-21T06:00:00Z",
		});
		await exception(ids.rejected, {
			status: "rejected",
			exceptionType: "overtime_weekly",
			plannedDurationMinutes: 120,
			validUntil: "2026-11-21T06:00:00Z",
			rejectionReason: "Team is fully staffed",
		});
		await exception(ids.used, { status: "used", validUntil: "2026-11-20T06:00:00Z" });
		await exception(ids.expired, {
			status: "expired",
			exceptionType: "overtime_monthly",
			validUntil: "2026-11-19T06:00:00Z",
		});

		const items = await listed(ids.requester);

		const common = {
			sourceType: "compliance_exception",
			submittedAt: "2026-11-19T07:00:00Z",
			actions: ["view"],
			href: "/time-tracking",
		};
		expect(items.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
			{
				...common,
				id: ids.pending,
				status: "pending",
				resolvedAt: null,
				decisionReason: null,
				facts: {
					exceptionType: "overtime_daily",
					plannedDurationMinutes: 90,
					validFrom: "2026-11-20T06:00:00Z",
					validUntil: "2026-11-21T06:00:00Z",
				},
			},
			{
				...common,
				id: ids.approved,
				status: "approved",
				resolvedAt: "2026-11-19T08:00:00Z",
				decisionReason: null,
				facts: {
					exceptionType: "rest_period",
					plannedDurationMinutes: null,
					validFrom: "2026-11-20T06:00:00Z",
					validUntil: "2026-11-21T06:00:00Z",
				},
			},
			{
				...common,
				id: ids.rejected,
				status: "rejected",
				resolvedAt: "2026-11-19T09:00:00Z",
				decisionReason: "Team is fully staffed",
				facts: {
					exceptionType: "overtime_weekly",
					plannedDurationMinutes: 120,
					validFrom: "2026-11-20T06:00:00Z",
					validUntil: "2026-11-21T06:00:00Z",
				},
			},
			// A used exception was approved first: the employee sees that decision.
			{
				...common,
				id: ids.used,
				status: "approved",
				resolvedAt: "2026-11-19T08:00:00Z",
				decisionReason: null,
				facts: {
					exceptionType: "overtime_daily",
					plannedDurationMinutes: 90,
					validFrom: "2026-11-19T06:00:00Z",
					validUntil: "2026-11-20T06:00:00Z",
				},
			},
			{
				...common,
				id: ids.expired,
				status: "expired",
				resolvedAt: null,
				decisionReason: null,
				facts: {
					exceptionType: "overtime_monthly",
					plannedDurationMinutes: 90,
					validFrom: "2026-11-18T06:00:00Z",
					validUntil: "2026-11-19T06:00:00Z",
				},
			},
		]);
		expect(JSON.stringify(items)).not.toContain("Release night");
	});

	it("shows a pending exception as expired from valid-until on, exactly where it stops awaiting a decision", async () => {
		await exception(ids.justBefore, { status: "pending", validUntil: "2026-11-20T11:59:59.999Z" });
		// Stored to the microsecond, as PostgreSQL keeps it: half a millisecond either side of now.
		await exception(ids.halfBefore, {
			status: "pending",
			validUntil: "2026-11-20T11:59:59.999500Z",
		});
		await exception(ids.atEquality, { status: "pending", validUntil: "2026-11-20T12:00:00Z" });
		await exception(ids.halfAfter, {
			status: "pending",
			validUntil: "2026-11-20T12:00:00.000500Z",
		});
		await exception(ids.justAfter, { status: "pending", validUntil: "2026-11-20T12:00:00.001Z" });
		// A decision stands after its window: neither awaiting a decision nor expired.
		await exception(ids.approvedAtEquality, {
			status: "approved",
			validUntil: "2026-11-20T12:00:00Z",
		});

		/** What My Requests shows, what the SQL predicate matches and what the rule says, at `now`. */
		async function readAt(now: Instant) {
			const statuses = Object.fromEntries(
				(
					await listComplianceExceptionOwnRequests({
						organizationId: ORG,
						employeeId: ids.requester,
						now,
					})
				).map((item) => [item.id, item.status]),
			);
			// The SQL predicate that the Approval inbox, the Teams digest, the compliance command
			// center and the compliance status count with.
			const awaiting = (
				await db
					.select({ id: complianceException.id })
					.from(complianceException)
					.where(
						and(
							eq(complianceException.organizationId, ORG),
							awaitingComplianceExceptionDecision(now),
						),
					)
			).map((row) => row.id);
			// The row-level rule, read from the same rows at their stored precision.
			const rows = await db
				.select({
					id: complianceException.id,
					status: complianceException.status,
					validUntil: complianceExceptionInstant(complianceException.validUntil),
				})
				.from(complianceException)
				.where(eq(complianceException.organizationId, ORG));
			const expired = Object.fromEntries(
				rows.map((row) => [
					row.id,
					complianceExceptionExpired(
						{ status: row.status, validUntil: parseInstant(row.validUntil) },
						now,
					),
				]),
			);
			// A pending exception is expired exactly when the predicate no longer matches it.
			for (const row of rows.filter((candidate) => candidate.status === "pending")) {
				expect(expired[row.id]).toBe(!awaiting.includes(row.id));
				expect(statuses[row.id]).toBe(expired[row.id] ? "expired" : "pending");
			}
			return { statuses, awaiting: awaiting.toSorted(), expired };
		}

		expect(await readAt(NOW)).toEqual({
			statuses: {
				[ids.justBefore]: "expired",
				[ids.halfBefore]: "expired",
				[ids.atEquality]: "expired",
				[ids.halfAfter]: "pending",
				[ids.justAfter]: "pending",
				[ids.approvedAtEquality]: "approved",
			},
			awaiting: [ids.halfAfter, ids.justAfter].toSorted(),
			expired: {
				[ids.justBefore]: true,
				[ids.halfBefore]: true,
				[ids.atEquality]: true,
				[ids.halfAfter]: false,
				[ids.justAfter]: false,
				[ids.approvedAtEquality]: false,
			},
		});
		// Read at a fractional millisecond: exactly at the microsecond valid-until, it has expired.
		expect(await readAt(parseInstant("2026-11-20T12:00:00.000500Z"))).toMatchObject({
			statuses: { [ids.halfAfter]: "expired", [ids.justAfter]: "pending" },
			awaiting: [ids.justAfter],
		});

		// Its validity window is shown as stored, to the microsecond.
		const halfAfter = (await listed(ids.requester)).find((item) => item.id === ids.halfAfter);
		expect(halfAfter?.facts).toMatchObject({
			validFrom: "2026-11-19T12:00:00.0005Z",
			validUntil: "2026-11-20T12:00:00.0005Z",
		});
	});

	it("counts an expired exception in My Requests neither as in review nor as decided", async () => {
		await exception(ids.pending, { status: "pending", validUntil: "2026-11-21T06:00:00Z" });
		await exception(ids.lapsed, { status: "pending", validUntil: "2026-11-20T12:00:00Z" });
		await exception(ids.expired, { status: "expired", validUntil: "2026-11-19T06:00:00Z" });
		await exception(ids.rejected, {
			status: "rejected",
			validUntil: "2026-11-21T06:00:00Z",
			rejectionReason: "Team is fully staffed",
		});

		const feed = await listMyOwnRequests({
			organizationId: ORG,
			employeeId: ids.requester,
			now: NOW,
			kinds: ["compliance_exception"],
		});

		expect(feed.failedKinds).toEqual([]);
		expect(feed.counts).toEqual({ pending: 1, requiredFixes: 0, recentDecisions: 1, total: 4 });
	});

	it("never lists another employee's exceptions, or any in another organization", async () => {
		await exception(ids.pending, { status: "pending", validUntil: "2026-11-21T06:00:00Z" });
		await exception(ids.colleagues, {
			status: "pending",
			validUntil: "2026-11-21T06:00:00Z",
			employeeId: ids.colleague,
		});
		await exception(ids.foreign, {
			status: "pending",
			validUntil: "2026-11-21T06:00:00Z",
			employeeId: ids.foreigner,
			organizationId: OTHER_ORG,
		});

		expect((await listed(ids.requester)).map((item) => item.id)).toEqual([ids.pending]);
		expect((await listed(ids.colleague)).map((item) => item.id)).toEqual([ids.colleagues]);
		expect((await listed(ids.foreigner, OTHER_ORG)).map((item) => item.id)).toEqual([ids.foreign]);
		expect(await listed(ids.requester, OTHER_ORG)).toEqual([]);
		expect(await listed(ids.foreigner)).toEqual([]);
	});
});
