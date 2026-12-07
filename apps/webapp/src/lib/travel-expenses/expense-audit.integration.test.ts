/**
 * #2210: a travel expense change and its audit entry commit together.
 *
 * The real actions and routes run against a disposable PostgreSQL database; the session, the job
 * queue, object storage and the approvers' notifications are replaced. A trigger on `audit_log`
 * makes an audit insert fail.
 */

import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingAuditSink, setExternalAuditSink } from "@/lib/audit/external-sink";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({
	userId: "",
	objects: new Map<string, Buffer>(),
	jobs: [] as Array<{ organizationId: string; batchId: string; attempt: number }>,
	returned: [] as string[],
	auditErrors: [] as unknown[][],
}));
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
				user: { id: harness.userId, role: "user" },
				session: {
					id: `session-${harness.userId}`,
					userId: harness.userId,
					activeOrganizationId: "t2210-org",
				},
			}),
		},
	},
}));
vi.mock("@/lib/logger", async (original) => {
	const actual = await original<typeof import("@/lib/logger")>();
	return {
		...actual,
		createLogger: (component: string) => {
			const logger = actual.createLogger(component);
			if (component === "AuditTrail") {
				logger.error = (...args: unknown[]) => void harness.auditErrors.push(args);
			}
			return logger;
		},
	};
});
vi.mock("@/lib/notifications/triggers", async (original) => ({
	...(await original<typeof import("@/lib/notifications/triggers")>()),
	onTravelExpenseReportDecided: async () => {},
	onTravelExpenseReportReturned: async (params: { reportId: string }) => {
		harness.returned.push(params.reportId);
	},
}));
vi.mock("@/lib/notifications/notification-service", async (original) => ({
	...(await original<typeof import("@/lib/notifications/notification-service")>()),
	createNotification: vi.fn(async () => null),
}));
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);
vi.mock("@/lib/queue", () => ({
	async addJob(
		_name: string,
		data: { organizationId: string; batchId: string; attempt: number },
		options?: { jobId?: string },
	) {
		harness.jobs.push(data);
		return { id: options?.jobId };
	},
}));
vi.mock("@/lib/storage/export-s3-client", () => ({
	async uploadPrivateObject(_organizationId: string, key: string, data: Buffer) {
		harness.objects.set(key, Buffer.from(data));
		return { bucket: "t2210-private", versionId: "v1" };
	},
	async readPrivateObject(input: { key: string }) {
		const bytes = harness.objects.get(input.key);
		if (!bytes) throw new Error("NoSuchKey");
		return bytes;
	},
	async deletePrivateObject() {},
}));

const { db } = await import("@/db");
const { createNotification } = await import("@/lib/notifications/notification-service");
const reports = await import("@/app/[locale]/(app)/travel-expenses/report-actions");
const mileage = await import("@/app/[locale]/(app)/travel-expenses/mileage-actions");
const review = await import("@/app/[locale]/(app)/travel-expenses/report-review-actions");
const reopening = await import("@/app/[locale]/(app)/travel-expenses/report-reopen-actions");
const adjustments = await import("@/app/[locale]/(app)/travel-expenses/adjustment-actions");
const finance = await import("@/app/[locale]/(app)/travel-expenses/finance-actions");
const exporting = await import("@/app/[locale]/(app)/travel-expenses/finance-export-actions");
const mileagePolicy =
	await import("@/app/[locale]/(app)/settings/travel-expenses/mileage-policy-actions");
const conversion = await import("@/app/[locale]/(app)/settings/travel-expenses/conversion-actions");
const receiptException =
	await import("@/app/[locale]/(app)/settings/travel-expenses/receipt-exception-actions");
const referenceRate =
	await import("@/app/[locale]/(app)/settings/travel-expenses/reference-rate-actions");
const { processTravelExpenseExportBatch } = await import("./export-processor");
const { GET: downloadExport } = await import("@/app/api/travel-expenses/exports/[batchId]/route");
const { POST: approveRoute } = await import("@/app/api/approvals/inbox/[id]/approve/route");

const ids = {
	requester: "e2210000-0000-4000-8000-000000000001",
	manager: "e2210000-0000-4000-8000-000000000002",
	boss: "e2210000-0000-4000-8000-000000000003",
} as const;
type Person = keyof typeof ids;

const admin = integrationAdminPool();

async function cleanup() {
	await admin.query(
		"drop trigger if exists t2210_refuse on audit_log; drop function if exists t2210_refuse()",
	);
	await admin.query("delete from organization where id = 't2210-org'");
	await admin.query('delete from "user" where id like $1', ["t2210-%"]);
}

async function seed() {
	await cleanup();
	await admin.query(
		`insert into organization (id, name, slug, timezone, created_at)
		 values ('t2210-org','Expenses','t2210-org','Europe/Berlin',now())`,
	);
	const people: Array<[Person, string, string]> = [
		["requester", "member", "employee"],
		["manager", "member", "manager"],
		["boss", "admin", "employee"],
	];
	for (const [name, memberRole, role] of people) {
		await admin.query(
			'insert into "user" (id,name,email,created_at,updated_at) values ($1,$2,$3,now(),now())',
			[`t2210-${name}`, name, `t2210-${name}@example.test`],
		);
		await admin.query(
			"insert into member (id,organization_id,user_id,role,status,created_at) values ($1,'t2210-org',$2,$3,'approved',now())",
			[`t2210-member-${name}`, `t2210-${name}`, memberRole],
		);
		await admin.query(
			"insert into employee (id,user_id,organization_id,role,updated_at) values ($1,$2,'t2210-org',$3,now())",
			[ids[name], `t2210-${name}`, role],
		);
	}
	await admin.query(
		`insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
		 values (gen_random_uuid(), $1, $2, true, 't2210-boss', now(), now())`,
		[ids.requester, ids.manager],
	);
}

function signIn(name: Person) {
	harness.userId = `t2210-${name}`;
}

/** The data of an action that must succeed. */
async function ok<T>(
	result: Promise<{ success: true; data: T } | { success: false; error: string }>,
): Promise<T> {
	const settled = await result;
	if (!settled.success) throw new Error(settled.error);
	return settled.data;
}

/** Every audit insert of the action (on the entity, when named) fails while `run` runs. */
async function withRefusedAudit<T>(
	action: string,
	run: () => Promise<T>,
	entityId?: string,
): Promise<T> {
	await admin.query(`
		create function t2210_refuse() returns trigger language plpgsql as $$
		begin raise exception 'audit refused'; end $$;
		create trigger t2210_refuse before insert on audit_log for each row
		when (new.organization_id = 't2210-org' and new.action = '${action}'
		  ${entityId ? `and new.entity_id = '${entityId}'` : ""}) execute function t2210_refuse();
	`);
	try {
		return await run();
	} finally {
		await admin.query("drop trigger t2210_refuse on audit_log; drop function t2210_refuse()");
	}
}

/** The travel expense entries in the order they were written. */
async function entries() {
	const { rows } = await admin.query<{
		action: string;
		entity_type: string;
		entity_id: string;
		performed_by: string;
		employee_id: string | null;
		changes: string | null;
		metadata: string | null;
	}>(
		`select action, entity_type, entity_id, performed_by, employee_id, changes, metadata
		 from audit_log where organization_id = 't2210-org' and action like 'travel_expense.%'
		 order by timestamp, id`,
	);
	return rows.map((row) => {
		expect(row.changes).toBeNull();
		return [
			row.action.replace("travel_expense.", ""),
			row.entity_type,
			row.entity_id,
			row.performed_by.replace("t2210-", ""),
			row.employee_id,
			JSON.parse(row.metadata ?? "null"),
		];
	});
}

async function activateMileage() {
	signIn("boss");
	const activated = await ok(
		mileagePolicy.activateMileagePolicyVersionAction({
			source: "organization",
			effectiveFrom: "2026-01-01",
			currency: "EUR",
			ratesPerKm: { car: "0.30" },
		}),
	);
	if (activated.status !== "activated") throw new Error(activated.status);
	return activated.versionId;
}

/** A complete draft of EUR 30.00 mileage. */
async function draft() {
	signIn("requester");
	const { reportId } = await ok(mileage.createStandaloneMileageReportAction());
	const [item] = (await ok(reports.getMyTravelExpenseReport(reportId))).items;
	if (!item) throw new Error("no item");
	await ok(
		mileage.saveMileageItemDraftAction({
			reportId,
			itemId: item.id,
			expectedVersion: item.version,
			values: {
				expenseDate: "2026-09-15",
				route: "Berlin – Potsdam",
				distanceKm: "100",
				vehicle: "car",
				accountingReference: null,
			},
		}),
	);
	return reportId;
}

async function submit(reportId: string) {
	signIn("requester");
	const { items } = await ok(reports.getMyTravelExpenseReport(reportId));
	return reports.submitTravelExpenseReportAction({
		reportId,
		reviewed: {
			detailsVersion: null,
			items: items.map(({ id, version }) => ({ id, version, receiptIds: [] })),
		},
	});
}

async function submitted(reportId: string) {
	expect(await submit(reportId)).toEqual({ success: true, data: { status: "submitted" } });
	const { rows } = await admin.query<{ id: string }>(
		"select id from approval_request where entity_id = $1 and status = 'pending'",
		[reportId],
	);
	return rows[0]?.id as string;
}

async function approved(reportId: string) {
	const id = await submitted(reportId);
	signIn("manager");
	const response = await approveRoute(
		new Request(`http://localhost/api/approvals/inbox/${id}/approve`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		}) as unknown as NextRequest,
		{ params: Promise.resolve({ id }) },
	);
	expect(response.status).toBe(200);
	return reportId;
}

async function revisionOf(reportId: string, cycle = 1) {
	const { rows } = await admin.query<{ id: string }>(
		"select id from approval_submitted_revision where request_cycle_key = $1",
		[`travel_expense_report:${reportId}:submission:${cycle}`],
	);
	return rows[0]?.id as string;
}

async function exportOf(reportId: string, cycle = 1) {
	const revisionId = await revisionOf(reportId, cycle);
	signIn("boss");
	return exporting.createTravelExpenseExportAction({
		idempotencyKey: randomUUID(),
		selection: [{ reportId, revisionId }],
	});
}

async function completedExport(reportId: string, cycle = 1) {
	const created = await ok(exportOf(reportId, cycle));
	if (created.status !== "created") throw new Error(created.status);
	for (const { organizationId, batchId, attempt } of harness.jobs.splice(0)) {
		expect(await processTravelExpenseExportBatch(db, { organizationId, batchId, attempt })).toEqual(
			{ status: "completed" },
		);
	}
	return created.batchId;
}

function download(batchId: string) {
	signIn("boss");
	return downloadExport(
		new Request(
			`http://localhost/api/travel-expenses/exports/${batchId}`,
		) as unknown as NextRequest,
		{ params: Promise.resolve({ batchId }) },
	);
}

async function statusOf(reportId: string) {
	const { rows } = await admin.query<{ status: string; submission_count: number }>(
		"select status, submission_count from travel_expense_report where id = $1",
		[reportId],
	);
	return rows[0] ?? null;
}

async function count(table: string) {
	const { rows } = await admin.query<{ count: number }>(
		`select count(*)::int as count from ${table} where organization_id = 't2210-org'`,
	);
	return rows[0]?.count;
}

const balance = { currency: "EUR", amount: "30.00" };
const payment = { occurredOn: "2026-10-02", reference: "SEPA-1", note: null };

describe("travel expense audit entries (#2210)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
	const sink = recordingAuditSink();
	let restoreSink: () => void;

	beforeEach(async () => {
		await seed();
		harness.objects.clear();
		harness.jobs.length = 0;
		harness.returned.length = 0;
		harness.auditErrors.length = 0;
		sink.entries.length = 0;
		restoreSink = setExternalAuditSink(sink);
		vi.mocked(createNotification).mockClear();
	});
	afterEach(() => restoreSink());
	afterAll(cleanup);

	it("names the same record, employee and facts as before for a report's whole life", async () => {
		const versionId = await activateMileage();
		const deleted = await draft();
		await ok(reports.deleteDraftTravelExpenseReportAction({ reportId: deleted }));

		const reportId = await draft();
		const returnedRequest = await submitted(reportId);
		signIn("manager");
		await ok(
			review.returnTravelExpenseReportAction({
				approvalId: returnedRequest,
				note: "Which customer?",
				itemComments: [],
			}),
		);
		await submitted(reportId);
		signIn("requester");
		const withdrawal = { reportId, submissionCycle: 2 };
		await ok(review.withdrawTravelExpenseReportAction(withdrawal));
		// Retries change nothing and write nothing.
		await ok(review.withdrawTravelExpenseReportAction(withdrawal));
		await approved(reportId);
		const reopen = { reportId, submissionCycle: 3, reason: "Wrong distance" };
		await ok(reopening.reopenTravelExpenseReportAction(reopen));
		await ok(reopening.reopenTravelExpenseReportAction(reopen));
		await approved(reportId);

		const batchId = await completedExport(reportId, 4);
		expect((await download(batchId)).status).toBe(200);
		const reimbursement = {
			source: { type: "report" as const, id: reportId },
			idempotencyKey: randomUUID(),
			amount: "30.00",
			expectedBalance: balance,
			...payment,
		};
		await ok(finance.recordTravelExpenseReimbursementAction(reimbursement));
		await ok(finance.recordTravelExpenseReimbursementAction(reimbursement));
		signIn("requester");
		const correction = {
			originalReportId: reportId,
			reason: "Forgot the way back",
			idempotencyKey: randomUUID(),
		};
		const adjustment = await ok(adjustments.createTravelExpenseAdjustmentAction(correction));
		await ok(adjustments.createTravelExpenseAdjustmentAction(correction));
		if (adjustment.status !== "created") throw new Error(adjustment.status);

		const { requester, manager, boss } = ids;
		const created = { model: "report", kind: "standalone", itemType: "mileage" };
		const submission = async (submissionCycle: number) => [
			"submitted",
			"approval",
			reportId,
			"requester",
			requester,
			{
				model: "report",
				approverId: manager,
				submissionCycle,
				submittedRevisionId: await revisionOf(reportId, submissionCycle),
			},
		];
		const { rows: closures } = await admin.query(
			"select id from travel_expense_report_cycle_closure where report_id = $1 and kind = 'reopened'",
			[reportId],
		);
		const { rows: batches } = await admin.query(
			"select manifest_digest, checksum_sha256 from travel_expense_export_batch where id = $1",
			[batchId],
		);
		const { rows: settled } = await admin.query(
			"select id from travel_expense_settlement_entry where report_id = $1",
			[reportId],
		);
		expect(settled).toHaveLength(1);
		expect(await entries()).toEqual([
			[
				"policy_version_activated",
				"travel_expense_policy_version",
				versionId,
				"boss",
				boss,
				{
					kind: "mileage",
					effectiveFrom: "2026-01-01",
					currency: "EUR",
					ratesPerKm: { car: "0.3000" },
					source: { kind: "organization", reference: null, version: null, defaultKey: null },
					replacesVersionId: null,
				},
			],
			["draft_created", "approval", deleted, "requester", requester, created],
			[
				"draft_deleted",
				"approval",
				deleted,
				"requester",
				requester,
				{ model: "report", legacyClaimId: null },
			],
			["draft_created", "approval", reportId, "requester", requester, created],
			await submission(1),
			[
				"returned",
				"approval",
				reportId,
				"manager",
				manager,
				{ model: "report", approvalRequestId: returnedRequest, submissionCycle: 1 },
			],
			await submission(2),
			[
				"withdrawn",
				"approval",
				reportId,
				"requester",
				requester,
				{ model: "report", submissionCycle: 2 },
			],
			await submission(3),
			[
				"reopened",
				"approval",
				reportId,
				"manager",
				manager,
				{
					model: "report",
					submissionCycle: 3,
					closureId: closures[0]?.id,
					cancelledExportBatchIds: [],
				},
			],
			await submission(4),
			[
				"export_created",
				"travel_expense_export",
				batchId,
				"boss",
				null,
				{ revisionCount: 1, reportIds: [reportId], manifestDigest: batches[0]?.manifest_digest },
			],
			[
				"export_downloaded",
				"travel_expense_export",
				batchId,
				"boss",
				null,
				{ checksumSha256: batches[0]?.checksum_sha256 },
			],
			[
				"reimbursement_recorded",
				"approval",
				reportId,
				"boss",
				requester,
				{
					sourceType: "report",
					entryId: settled[0]?.id,
					amount: "30.00",
					currency: "EUR",
					occurredOn: "2026-10-02",
				},
			],
			[
				"adjustment_created",
				"approval",
				adjustment.reportId,
				"requester",
				requester,
				{ model: "report", originalReportId: reportId },
			],
		]);
	});

	it("names the organization in the entries of its expense settings", async () => {
		signIn("boss");
		await ok(conversion.saveReimbursementCurrencySetting({ currency: "CHF" }));
		await ok(
			receiptException.saveReceiptExceptionSettings({ missingReceiptExceptionsAllowed: true }),
		);
		const { policy } = await ok(
			referenceRate.approveReferenceRateSource({ provider: "ecb", acknowledged: true }),
		);
		await ok(referenceRate.revokeReferenceRateSource());
		// Nothing left to revoke, so nothing to audit.
		await ok(referenceRate.revokeReferenceRateSource());
		const entity = ["organization", "t2210-org", "boss"];
		expect(await entries()).toEqual([
			["reimbursement_currency_updated", ...entity, ids.boss, { currency: "CHF" }],
			["receipt_exceptions_changed", ...entity, null, { missingReceiptExceptionsAllowed: true }],
			[
				"reference_rate_approved",
				...entity,
				ids.boss,
				{ provider: "ecb", acknowledgement: policy.acknowledgement },
			],
			["reference_rate_revoked", ...entity, ids.boss, {}],
		]);
	});

	it("keeps a report a draft when its submission cannot be audited", async () => {
		await activateMileage();
		const reportId = await draft();
		sink.entries.length = 0;
		expect(await withRefusedAudit("travel_expense.submitted", () => submit(reportId))).toEqual({
			success: false,
			error: "Failed to submit expense report",
		});
		expect(await statusOf(reportId)).toEqual({ status: "draft", submission_count: 0 });
		expect(await count("approval_request")).toBe(0);
		expect(await revisionOf(reportId)).toBeUndefined();
		expect(sink.entries).toEqual([]);

		await submitted(reportId);
		expect(sink.entries.map((entry) => entry.action)).toEqual(["travel_expense.submitted"]);
	});

	it("returns, deletes and exports nothing, and tells nobody, when it cannot be audited", async () => {
		await activateMileage();
		const pending = await draft();
		const approvalId = await submitted(pending);
		signIn("manager");
		expect(
			await withRefusedAudit("travel_expense.returned", () =>
				review.returnTravelExpenseReportAction({ approvalId, note: "Fix it", itemComments: [] }),
			),
		).toEqual({ success: false, error: "Failed to return expense report" });
		expect(await statusOf(pending)).toEqual({ status: "submitted", submission_count: 1 });
		expect(harness.returned).toEqual([]);

		const kept = await draft();
		expect(
			await withRefusedAudit("travel_expense.draft_deleted", () =>
				reports.deleteDraftTravelExpenseReportAction({ reportId: kept }),
			),
		).toEqual({ success: false, error: "Failed to delete expense report" });
		expect(await statusOf(kept)).toEqual({ status: "draft", submission_count: 0 });

		await approved(kept);
		expect(await withRefusedAudit("travel_expense.export_created", () => exportOf(kept))).toEqual({
			success: false,
			error: "Failed to create the export",
		});
		expect(await count("travel_expense_export_batch")).toBe(0);
		expect(harness.jobs).toEqual([]);
	});

	it("fails only the bulk reimbursement whose entry cannot be audited", async () => {
		await activateMileage();
		const first = await approved(await draft());
		const refused = await approved(await draft());
		const last = await approved(await draft());
		vi.mocked(createNotification).mockClear();
		signIn("boss");
		const account = (id: string) => ({
			source: { type: "report" as const, id },
			expectedBalance: balance,
		});
		const result = await withRefusedAudit(
			"travel_expense.reimbursement_recorded",
			() =>
				ok(
					finance.markTravelExpensesReimbursedAction({
						requestKey: randomUUID(),
						accounts: [first, refused, last].map(account),
						...payment,
					}),
				),
			refused,
		);
		if (result.status !== "processed") throw new Error(result.status);
		expect(result.rows.map((row) => [row.source.id, row.outcome, row.amount])).toEqual([
			[first, "reimbursed", "30.00"],
			[refused, "failed", null],
			[last, "reimbursed", "30.00"],
		]);
		const { rows } = await admin.query<{ report_id: string }>(
			"select report_id from travel_expense_settlement_entry where organization_id = 't2210-org' order by recorded_at",
		);
		expect(rows.map((row) => row.report_id).toSorted()).toEqual([first, last].toSorted());
		expect(
			vi.mocked(createNotification).mock.calls.map(([notification]) => notification.entityId),
		).toEqual([first, last]);
	});

	it("saves no expense setting it cannot audit, and leaks no database message", async () => {
		signIn("boss");
		expect(
			await withRefusedAudit("travel_expense.reimbursement_currency_updated", () =>
				conversion.saveReimbursementCurrencySetting({ currency: "CHF" }),
			),
		).toEqual({
			success: false,
			code: "DatabaseError",
			error: "Failed to save the reimbursement currency",
		});
		expect(
			await withRefusedAudit("travel_expense.receipt_exceptions_changed", () =>
				receiptException.saveReceiptExceptionSettings({ missingReceiptExceptionsAllowed: true }),
			),
		).toEqual({
			success: false,
			code: "DatabaseError",
			error: "Failed to save the missing-receipt setting",
		});
		expect(await count("travel_expense_settings")).toBe(0);
		expect(
			await withRefusedAudit("travel_expense.reference_rate_approved", () =>
				referenceRate.approveReferenceRateSource({ provider: "ecb", acknowledged: true }),
			),
		).toMatchObject({ success: false, error: "Failed to approve the reference rate source" });
		expect(await count("travel_expense_reference_rate_policy")).toBe(0);
	});

	it("still downloads an export whose entry cannot be stored, and logs no payload", async () => {
		await activateMileage();
		const batchId = await completedExport(await approved(await draft()));
		sink.entries.length = 0;
		const response = await withRefusedAudit("travel_expense.export_downloaded", () =>
			download(batchId),
		);
		expect(response.status).toBe(200);
		expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
		expect(harness.auditErrors).toEqual([
			[
				{ action: "travel_expense.export_downloaded", organizationId: "t2210-org" },
				"Could not store an audit entry",
			],
		]);
		expect(sink.entries).toEqual([]);
	});
});
