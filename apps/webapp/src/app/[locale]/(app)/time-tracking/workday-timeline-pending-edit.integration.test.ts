/**
 * #2234 (spec #2233, slice 0): on the workday timeline, a work period's "Pending edit request"
 * warning links to My Requests focused on its pending time correction exactly when My Requests
 * lists one, read from PostgreSQL. A pending correction gets no timeline item of its own.
 *
 * Work, corrections and manual entries are recorded through the real actions. Only the
 * request/session, billing, notification fan-out, the Next cache and the change policy verdict
 * are replaced.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
	failCorrectionRead: false,
	warnings: [] as Array<{ component: string; message: unknown }>,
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
							user: {
								id: harness.userId,
								role: "user",
								name: harness.userId,
								email: `${harness.userId}@example.test`,
							},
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

vi.mock("@/lib/auth-helpers", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/auth-helpers")>()),
	isOrgAdminCasl: async () => false,
	canApproveFor: async () => false,
	// React `cache` would pin the first actor for the whole test process.
	getAuthContext: async () => {
		if (!harness.userId || !harness.organizationId) return null;
		const { db } = await import("@/db");
		const { employee } = await import("@/db/schema");
		const { and, eq } = await import("drizzle-orm");
		const [row] = await db
			.select()
			.from(employee)
			.where(
				and(
					eq(employee.userId, harness.userId),
					eq(employee.organizationId, harness.organizationId),
				),
			)
			.limit(1);
		return {
			user: { id: harness.userId, name: harness.userId, email: `${harness.userId}@example.test` },
			session: { activeOrganizationId: harness.organizationId },
			employee: row
				? { id: row.id, organizationId: row.organizationId, role: row.role, teamId: row.teamId }
				: null,
		};
	},
}));

vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);
vi.mock("@/lib/notifications/triggers", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	return Object.fromEntries(
		Object.entries(original).map(([name, value]) => [
			name,
			typeof value === "function" ? async () => undefined : value,
		]),
	);
});
vi.mock("@/lib/time-tracking/change-policy/verdict", async (original) =>
	(
		await import("@/lib/time-tracking/change-policy/testing/verdict.test.fixture")
	).stubChangePolicyVerdict(original, () => ({ type: "approval_required" })),
);
vi.mock("./actions/approvals", async (importOriginal) => ({
	...(await importOriginal<typeof import("./actions/approvals")>()),
	sendManualEntryApprovalNotifications: async () => undefined,
	sendManualEntryApprovedNotification: async () => undefined,
}));
vi.mock("./actions/shared", async (importOriginal) => {
	const original = await importOriginal<typeof import("./actions/shared")>();
	return {
		...original,
		logger: {
			...original.logger,
			error: () => {},
			warn: () => {},
			info: () => {},
			debug: () => {},
		},
	};
});
// Approvals' targeted pending correction read, made to fail on demand.
vi.mock("@/lib/approvals/server/own-time-corrections", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/lib/approvals/server/own-time-corrections")>();
	return {
		...original,
		findOwnPendingTimeCorrections: (
			...args: Parameters<typeof original.findOwnPendingTimeCorrections>
		) => {
			if (harness.failCorrectionRead) {
				return Promise.reject(new Error("pending corrections unavailable"));
			}
			return original.findOwnPendingTimeCorrections(...args);
		},
	};
});
vi.mock("@/lib/logger", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/logger")>();
	return {
		...original,
		createLogger: (component: string) => {
			const child = original.createLogger(component);
			const warn = child.warn.bind(child);
			child.warn = ((...args: unknown[]) => {
				harness.warnings.push({ component, message: args[1] });
				return (warn as (...input: unknown[]) => void)(...args);
			}) as typeof child.warn;
			return child;
		},
	};
});

const { clockIn, clockOut } = await import("./actions/clocking");
const { createManualTimeEntry } = await import("./actions");
const { requestTimeCorrection } = await import("./actions/corrections");
const { ownRequestSubject } = await import("@/lib/self-service-requests/own-request");
const { listMyOwnRequests } = await import("@/lib/self-service-requests/registry");
const { MY_REQUESTS_FOCUS_PARAM, parseMyRequestsFocus } =
	await import("@/lib/time-tracking/period-submissions/blocker-navigation");
const { getWorkdayTimelineData } = await import("./workday-timeline-data");

const ids = {
	organization: "t2234-timeline-org",
	requesterUser: "t2234-requester-user",
	managerUser: "t2234-manager-user",
	requester: "e2234000-0000-4000-8000-000000000001",
	manager: "e2234000-0000-4000-8000-000000000002",
} as const;
const USERS = [ids.requesterUser, ids.managerUser];
const DAY = "2026-07-22";

type LifecycleMode = "legacy" | "complete";

function only<T>(rows: readonly T[]): T {
	const [row] = rows;
	if (rows.length !== 1 || row === undefined) {
		throw new Error(`Expected exactly one row, received ${rows.length}`);
	}
	return row;
}

describe("workday timeline pending edit warning (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();

	function actAs(userId: string | null) {
		harness.userId = userId;
		harness.organizationId = userId ? ids.organization : null;
	}

	async function cleanup() {
		await admin.query("delete from organization where id = $1", [ids.organization]);
		await admin.query('delete from "user" where id = any($1::text[])', [USERS]);
	}

	async function seed(mode: LifecycleMode) {
		await cleanup();
		const timestamp = new Date("2026-07-01T00:00:00Z");
		await admin.query(
			`insert into organization (id, name, slug, timezone, created_at)
			 values ($1, 'T2234 timeline', $1, 'UTC', $2)`,
			[ids.organization, timestamp],
		);
		await admin.query(
			`insert into approval_workflow_rollout
			 (organization_id, workflow_type, lifecycle_mode, side_effect_mode, created_at, updated_at)
			 values ($1, 'time_correction', $2, $3, $4, $4)`,
			[ids.organization, mode, mode === "complete" ? "canonical" : "legacy", timestamp],
		);
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at)
			 select user_id, user_id, user_id || '@example.test', $2, $2 from unnest($1::text[]) as user_id`,
			[USERS, timestamp],
		);
		await admin.query(
			`insert into user_settings (user_id, locale, timezone, time_format, updated_at)
			 select user_id, 'en', 'UTC', '24h', $2 from unnest($1::text[]) as user_id`,
			[USERS, timestamp],
		);
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 select 't2234-member-' || user_id, $1, user_id, 'member', 'approved', $2
			 from unnest($3::text[]) as user_id`,
			[ids.organization, timestamp, USERS],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, updated_at) values
			 ($1, $2, $5, 'employee', $6), ($3, $4, $5, 'manager', $6)`,
			[ids.requester, ids.requesterUser, ids.manager, ids.managerUser, ids.organization, timestamp],
		);
		await admin.query(
			`insert into employee_managers
			 (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 values (gen_random_uuid(), $1, $2, true, $3, $4, $4)`,
			[ids.requester, ids.manager, ids.managerUser, timestamp],
		);
		await admin.query(
			`insert into time_entry_append_control (organization_id, mode) values ($1, 'active')`,
			[ids.organization],
		);
	}

	/** Real clock-in and clock-out; returns the work period. */
	async function recordWork(start: Instant, end: Instant): Promise<string> {
		actAs(ids.requesterUser);
		await expect(
			clockIn("office", { instant: start, browserTimezone: "UTC" }),
		).resolves.toMatchObject({ success: true });
		await expect(
			clockOut(undefined, undefined, {
				submissionId: randomUUID(),
				instant: end,
				browserTimezone: "UTC",
			}),
		).resolves.toMatchObject({ success: true });
		actAs(null);
		const { rows } = await admin.query<{ id: string }>(
			`select id from work_period
			 where employee_id = $1 and start_time = $2 and deleted_at is null`,
			[ids.requester, new Date(start.epochMilliseconds)],
		);
		return only(rows).id;
	}

	/** Recorded work with a pending correction requested by the employee. */
	async function correctedWork(): Promise<string> {
		const workPeriodId = await recordWork(
			parseInstant(`${DAY}T08:00:00Z`),
			parseInstant(`${DAY}T12:00:00Z`),
		);
		actAs(ids.requesterUser);
		await expect(
			requestTimeCorrection({
				workPeriodId,
				submissionId: randomUUID(),
				newClockInDate: DAY,
				newClockInTime: "07:30",
				newClockOutDate: DAY,
				newClockOutTime: "12:00",
				reason: "Started earlier",
				workLocationType: "office",
				workCategoryId: null,
			}),
		).resolves.toMatchObject({ success: true });
		actAs(null);
		return workPeriodId;
	}

	/** Manual work waiting as an ordinary submission; returns its work period. */
	async function manualWork(): Promise<string> {
		actAs(ids.requesterUser);
		const result = await createManualTimeEntry({
			version: 2,
			submissionId: randomUUID(),
			targetEmployeeId: ids.requester,
			date: DAY,
			clockIn: { time: "13:00", occurrence: null, displayedOffsetMinutes: 0 },
			clockOut: { time: "15:00", occurrence: null, displayedOffsetMinutes: 0 },
			zone: { basis: "browser", timezone: "UTC" },
			browserTimezone: "UTC",
			reason: "Forgot to clock",
			projectId: null,
			workCategoryId: null,
		});
		actAs(null);
		expect(result).toMatchObject({ success: true, data: { requiresApproval: true } });
		const { rows } = await admin.query<{ id: string }>(
			`select id from work_period
			 where employee_id = $1 and start_time = $2 and deleted_at is null`,
			[ids.requester, new Date(`${DAY}T13:00:00Z`)],
		);
		return only(rows).id;
	}

	async function timeline() {
		const result = await getWorkdayTimelineData({
			employeeId: ids.requester,
			organizationId: ids.organization,
			timezone: "UTC",
			dateParam: DAY,
		});
		if (!result.success) throw new Error(`Timeline unavailable: ${result.error}`);
		return result.data;
	}

	function pendingEditWarning(data: Awaited<ReturnType<typeof timeline>>, workPeriodId: string) {
		return only(
			data.dayWarnings.filter((warning) => warning.id === `warning:pending-edit:${workPeriodId}`),
		);
	}

	/** The pending My Requests item the link focuses, as My Requests itself resolves the focus. */
	async function focusedRequest(href: string) {
		const url = new URL(href, "https://z8.example.test");
		expect(url.pathname).toBe("/my-requests");
		const focus = parseMyRequestsFocus(url.searchParams.get(MY_REQUESTS_FOCUS_PARAM));
		const requests = await listMyOwnRequests({
			employeeId: ids.requester,
			organizationId: ids.organization,
			userId: ids.requesterUser,
		});
		return requests.items.filter((item) => {
			const subject = ownRequestSubject(item);
			return (
				item.status === "pending" &&
				subject !== null &&
				subject.sourceType === focus?.sourceType &&
				subject.id === focus.sourceId
			);
		});
	}

	beforeEach(() => {
		actAs(null);
		harness.failCorrectionRead = false;
		harness.warnings.length = 0;
	});

	afterAll(async () => {
		await cleanup();
	});

	it.each([
		{ mode: "legacy", request: "a legacy" },
		{ mode: "complete", request: "a canonical-only" },
	] as const)(
		"links the warning to $request pending correction focused in My Requests ($mode mode)",
		async ({ mode }) => {
			await seed(mode);
			const workPeriodId = await correctedWork();

			const data = await timeline();
			const warning = pendingEditWarning(data, workPeriodId);

			expect(warning.link).toEqual({
				label: "Review request",
				labelKey: "timeTracking.timeline.link.reviewRequest",
				href: `/my-requests?request=time_correction%3A${workPeriodId}`,
			});
			// The link opens the pending correction My Requests lists for that work period.
			expect(await focusedRequest(warning.link?.href ?? "")).toHaveLength(1);
			// The warning is the correction's single signal: no timeline item of its own.
			expect(data.items.map((item) => item.type)).toEqual(["work-period"]);
		},
	);

	it("warns without a link for manual work waiting as an ordinary submission", async () => {
		await seed("legacy");
		const workPeriodId = await manualWork();

		const warning = pendingEditWarning(await timeline(), workPeriodId);

		expect(warning).toMatchObject({ title: "Pending edit request" });
		expect(warning.link).toBeUndefined();
	});

	it("warns without a link when My Requests does not list the work's pending change", async () => {
		await seed("legacy");
		const workPeriodId = await recordWork(
			parseInstant(`${DAY}T08:00:00Z`),
			parseInstant(`${DAY}T12:00:00Z`),
		);
		// A requested change stored on the work, with no request My Requests lists for it.
		await admin.query("update work_period set pending_changes = $2 where id = $1", [
			workPeriodId,
			JSON.stringify({ reason: "corrected clock out" }),
		]);

		const warning = pendingEditWarning(await timeline(), workPeriodId);

		expect(warning).toMatchObject({ title: "Pending edit request" });
		expect(warning.link).toBeUndefined();
	});

	it("still renders the day, with warnings but no links, when the pending correction read fails", async () => {
		await seed("legacy");
		await correctedWork();
		const manualPeriodId = await manualWork();
		harness.failCorrectionRead = true;

		const data = await timeline();

		expect(data.items.map((item) => item.type)).toEqual(["work-period", "work-period"]);
		expect(pendingEditWarning(data, manualPeriodId)).toMatchObject({
			title: "Pending edit request",
		});
		expect(data.dayWarnings.filter((warning) => warning.link)).toEqual([]);
		expect(harness.warnings).toContainEqual({
			component: "WorkdayTimelineData",
			message: "Workday timeline pending time corrections could not be loaded",
		});
	});
});
