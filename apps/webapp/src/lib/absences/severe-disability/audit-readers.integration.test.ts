/**
 * The severe disability record's audit entries never leave Z8 through a reader that is not the
 * permission-checked audit log (#2138 review): scheduled audit reports, the organization's data
 * export, the audit pack timeline, the external audit service, and someone else's personal data
 * export. The employee's own export keeps them.
 *
 * Local contract: pnpm --filter webapp test:integration src/lib/absences/severe-disability
 */
import { Temporal } from "temporal-polyfill";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const mocks = vi.hoisted(() => ({
	uploadExport: vi.fn(),
	forwarded: [] as Array<{ action: string; targetType?: string }>,
}));

vi.mock("@/lib/storage/export-s3-client", () => ({
	uploadExport: mocks.uploadExport,
	getPresignedUrl: vi.fn(async () => "https://storage.test/report.csv"),
}));
vi.mock("@/lib/scheduled-exports/infrastructure/signed-file-url", () => ({
	signFileUrl: vi.fn(async () => "https://storage.test/report.csv"),
}));
vi.mock("@/lib/audit-logger", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/audit-logger")>();
	return {
		...original,
		forwardAuditToExternalService: (entry: { action: string; targetType?: string }) => {
			mocks.forwarded.push({ action: entry.action, targetType: entry.targetType });
		},
	};
});

const { db } = await import("@/db");
const { recordSevereDisabilityPeriod, setSevereDisabilityAlreadyGrantedDays } =
	await import("./severe-disability");
const { AuditReportExecutor } =
	await import("@/lib/scheduled-exports/application/executors/audit-report-executor");
const { fetchAuditLogs } = await import("@/lib/export/data-fetchers");
const { loadAuditPackAuditEvents } =
	await import("@/lib/audit-pack/application/audit-pack-audit-events");
const { auditLogCollector } = await import("@/lib/personal-data-export/collectors/audit-log");

describe("severe disability audit entries outside the audit log", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;
	let periodId: string;
	/** The ordinary audit row's id, the only one every reader below may return. */
	let ordinaryAuditId: string;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		mocks.uploadExport.mockReset();
		mocks.forwarded.length = 0;
		organizationId = await fixture.createOrganization();
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
		({ id: periodId } = await recordSevereDisabilityPeriod(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: worker.employeeId,
				validFrom: "2026-01-01",
				validUntil: null,
			},
			{ database: db },
		));
		// #2140: HR states the year's custom allowance already includes § 208 days.
		await fixture.pool.query(
			`insert into employee_vacation_allowance (employee_id, year, custom_annual_days, updated_at)
			 values ($1, 2026, 35, now())`,
			[worker.employeeId],
		);
		await setSevereDisabilityAlreadyGrantedDays(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: worker.employeeId,
				leaveYear: 2026,
				days: 5,
			},
			{ database: db },
		);
		// An ordinary entry, so every reader has something to return.
		const ordinary = await fixture.pool.query<{ id: string }>(
			`insert into audit_log (organization_id, entity_type, entity_id, action, performed_by, employee_id, timestamp)
			 values ($1, 'employee', $2::text, 'employee.updated', $3, $2::uuid, now())
			 returning id`,
			[organizationId, worker.employeeId, admin.userId],
		);
		ordinaryAuditId = ordinary.rows[0]!.id;
	});

	const wide = {
		start: new Date("2000-01-01T00:00:00Z"),
		end: new Date("2100-01-01T00:00:00Z"),
	};

	it("keeps the audit row but never forwards it to the external audit service", async () => {
		const { rows } = await fixture.pool.query(
			`select 1 from audit_log where organization_id = $1 and entity_id = $2`,
			[organizationId, periodId],
		);
		expect(rows).toHaveLength(1);
		const granted = await fixture.pool.query(
			`select 1 from audit_log where organization_id = $1
			 and action = 'severe_disability_already_granted.set'`,
			[organizationId],
		);
		expect(granted.rows).toHaveLength(1);
		expect(mocks.forwarded.map((entry) => entry.targetType)).not.toContain(
			"severe_disability_period",
		);
		expect(mocks.forwarded.map((entry) => entry.action)).not.toContain(
			"severe_disability_already_granted.set",
		);
	});

	it("leaves them out of a scheduled audit report", async () => {
		const result = await new AuditReportExecutor().execute({
			executionId: "5f0c7c1e-0b7e-4a39-9d2a-0f5e1d7c9a10",
			organizationId,
			reportConfig: { includeMetadata: true },
			dateRange: {
				start: Temporal.ZonedDateTime.from("2000-01-01T00:00:00[UTC]"),
				end: Temporal.ZonedDateTime.from("2100-01-01T00:00:00[UTC]"),
			},
		});

		expect(result).toMatchObject({ success: true, recordCount: 1 });
		// The one row is the ordinary one; its id stands in the CSV.
		expect(String(mocks.uploadExport.mock.calls[0]?.[2])).toContain(ordinaryAuditId);
		const csv = String(mocks.uploadExport.mock.calls[0]?.[2]);
		expect(csv).toContain("employee.updated");
		expect(csv).not.toContain("severe_disability");
	});

	it("leaves them out of the organization's data export", async () => {
		const exported = await fetchAuditLogs(organizationId);
		expect(exported.map((log) => log.id)).toEqual([ordinaryAuditId]);
	});

	it("leaves them out of an admin's audit log download, which keeps the ordinary row", async () => {
		const { exportAuditLogs } = await import("@/lib/query/audit.queries");
		// No viewer filter: the download drops them whoever downloads, admins included.
		const downloaded = await exportAuditLogs(organizationId, wide.start, wide.end);
		expect(downloaded.map((log) => log.id)).toEqual([ordinaryAuditId]);
	});

	it("leaves them out of the audit pack timeline", async () => {
		const events = await loadAuditPackAuditEvents(db, { organizationId, ...wide });
		expect(events.map((event) => event.id)).toEqual([ordinaryAuditId]);
	});

	it("leaves the author's actions on colleagues' records out of the author's own export", async () => {
		for (const kind of ["employee", "admin"] as const) {
			const collected = await auditLogCollector.collect(db, {
				organizationId,
				employeeId: admin.employeeId,
				userId: admin.userId,
				kind,
			});
			expect(JSON.stringify(collected), kind).not.toContain("severe_disability");
		}
	});

	it("keeps them in the employee's own export", async () => {
		const collected = await auditLogCollector.collect(db, {
			organizationId,
			employeeId: worker.employeeId,
			userId: worker.userId,
			kind: "employee",
		});
		expect(JSON.stringify(collected)).toContain("severe_disability_period.recorded");
		expect(JSON.stringify(collected)).toContain("severe_disability_already_granted.set");
	});
});
