/**
 * #2132 (spec #2061): the employer-defined § 12 Abs. 3 TzBfG on-call frame on versioned on-call
 * terms and contract template defaults. Real PostgreSQL: persisted constraints, the column default
 * existing rows migrate to, the terms writer and resolver, template copying and CSV preservation.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as authSchema from "@/db/auth-schema";
import * as schema from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { integrationAdminPool } from "@/test/integration-database";
import {
	commitContractChange,
	commitCsvImportBatch,
	createContractTemplate,
	getContractTemplate,
	previewBulkContractAction,
	previewCsvContractImport,
	previewTemplateApplication,
	resolveEffectiveContractOnDay,
	submitBulkContractAction,
} from "./index";

const ORG_ID = "t2132-frame-org";
const ADMIN_USER_ID = "t2132-frame-admin";

const weekdayMornings = [
	{ weekday: 1, startMinute: 480, endMinute: 720 },
	{ weekday: 2, startMinute: 480, endMinute: 720 },
];
const overnight = [
	{ weekday: 1, startMinute: 0, endMinute: 360 },
	{ weekday: 7, startMinute: 1320, endMinute: 1440 },
];

describe("on-call frame on terms and templates (PostgreSQL, #2132)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const db = drizzle({
		client: admin,
		schema: { ...authSchema, ...schema },
	}) as unknown as DatabaseClient;

	async function cleanup() {
		await admin.query("DELETE FROM organization WHERE id = $1", [ORG_ID]);
		await admin.query(`DELETE FROM "user" WHERE id LIKE 't2132-frame-%'`);
	}

	beforeEach(async () => {
		await cleanup();
		const now = new Date("2026-01-01T00:00:00.000Z");
		await admin.query(
			`INSERT INTO "user" (id, name, email, created_at, updated_at)
			 VALUES ($1, 'Admin', 't2132-frame-admin@example.test', $2, $2)`,
			[ADMIN_USER_ID, now],
		);
		await admin.query(
			`INSERT INTO organization (id, name, slug, timezone, created_at)
			 VALUES ($1, 'Frame Org', $1, 'Europe/Berlin', $2)`,
			[ORG_ID, now],
		);
		await admin.query(
			`INSERT INTO member (id, organization_id, user_id, role, status, created_at)
			 VALUES ($1, $2, $3, 'owner', 'approved', $4)`,
			[randomUUID(), ORG_ID, ADMIN_USER_ID, now],
		);
	});

	afterAll(cleanup);

	async function seedEmployee(key: string, employeeNumber: string) {
		const userId = `t2132-frame-${key}`;
		const now = new Date("2026-01-01T00:00:00.000Z");
		await admin.query(
			`INSERT INTO "user" (id, name, email, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)`,
			[userId, key, `${userId}@example.test`, now],
		);
		await admin.query(
			`INSERT INTO member (id, organization_id, user_id, role, status, created_at)
			 VALUES ($1, $2, $3, 'member', 'approved', $4)`,
			[randomUUID(), ORG_ID, userId, now],
		);
		const {
			rows: [emp],
		} = await admin.query<{ id: string }>(
			`INSERT INTO employee (
				user_id, organization_id, first_name, last_name, employee_number, role, contract_type,
				is_active, updated_at
			) VALUES ($1, $2, $3, 'Tester', $4, 'employee', 'hourly', true, $5) RETURNING id`,
			[userId, ORG_ID, key, employeeNumber, now],
		);
		await admin.query(
			`INSERT INTO employee_employment_period (
				organization_id, employee_id, status, started_at, start_provenance
			) VALUES ($1, $2, 'open', '2026-01-01T00:00:00Z', 'recorded')`,
			[ORG_ID, emp.id],
		);
		return { employeeId: emp.id };
	}

	async function onCallTerms(employeeId: string, validFromDate: string, onCallFrame?: unknown) {
		return commitContractChange(db, {
			organizationId: ORG_ID,
			employeeId,
			actorUserId: ADMIN_USER_ID,
			validFromDate,
			contractType: "hourly",
			hourlyRate: 15,
			scheduleSource: "on_call",
			onCallHoursKind: "unspecified",
			onCallWeeklyMinutes: null,
			onCallDailyMinutes: null,
			...(onCallFrame !== undefined ? { onCallFrame: onCallFrame as typeof weekdayMornings } : {}),
		});
	}

	const frameOn = async (employeeId: string, date: string) =>
		(await resolveEffectiveContractOnDay(db, { organizationId: ORG_ID, employeeId, date }))
			?.onCallTerms?.frame;

	it("enforces slot validity and the on-call source restriction in database constraints", async () => {
		const { employeeId } = await seedEmployee("db", "F-DB");
		const insertTerms = (scheduleSource: string | null, frame: unknown, kind: string | null) =>
			admin.query(
				`INSERT INTO employee_employment_history (
					employee_id, organization_id, valid_from, valid_from_date, contract_type, hourly_rate,
					schedule_source, on_call_hours_kind, on_call_frame, review_state, created_by, updated_at
				 ) VALUES ($1, $2, '2026-02-01', '2026-02-01', 'hourly', 15, $3, $4, $5::jsonb, 'draft', $6, now())`,
				[employeeId, ORG_ID, scheduleSource, kind, JSON.stringify(frame), ADMIN_USER_ID],
			);

		await expect(insertTerms("on_call", overnight, "unspecified")).resolves.toBeDefined();
		await expect(
			insertTerms(
				"on_call",
				[
					{ weekday: 1, startMinute: 480, endMinute: 720 },
					{ weekday: 1, startMinute: 720, endMinute: 900 },
				],
				"unspecified",
			),
		).resolves.toBeDefined();

		const rejected: unknown[] = [
			[
				{ weekday: 1, startMinute: 480, endMinute: 720 },
				{ weekday: 1, startMinute: 700, endMinute: 900 },
			],
			[{ weekday: 1, startMinute: 720, endMinute: 720 }],
			[{ weekday: 1, startMinute: 0, endMinute: 1441 }],
			[{ weekday: 1, startMinute: -1, endMinute: 60 }],
			[{ weekday: 0, startMinute: 0, endMinute: 60 }],
			[{ weekday: 8, startMinute: 0, endMinute: 60 }],
			[{ weekday: 1, startMinute: 0.5, endMinute: 60 }],
			[{ weekday: 1, startMinute: "08:00", endMinute: 60 }],
			[{ weekday: 1, startMinute: 0 }],
			[{ weekday: 1, startMinute: 0, endMinute: 60, note: "x" }],
			{ weekday: 1, startMinute: 0, endMinute: 60 },
			// One slot over MAX_ON_CALL_FRAME_SLOTS (70): 71 one-minute slots on Monday.
			Array.from({ length: 71 }, (_, i) => ({ weekday: 1, startMinute: i, endMinute: i + 1 })),
		];
		for (const frame of rejected) {
			await expect(
				insertTerms("on_call", frame, "unspecified"),
				JSON.stringify(frame),
			).rejects.toThrow(/employee_employment_history_on_call_frame_check/);
		}
		await expect(insertTerms("published_shifts", weekdayMornings, null)).rejects.toThrow(
			/employee_employment_history_on_call_frame_check/,
		);
		await expect(insertTerms("published_shifts", [], null)).resolves.toBeDefined();
		// Terms without a schedule source are not on-call either, so they cannot carry a frame.
		await expect(insertTerms(null, weekdayMornings, null)).rejects.toThrow(
			/employee_employment_history_on_call_frame_check/,
		);
		await expect(insertTerms(null, [], null)).resolves.toBeDefined();

		const {
			rows: [template],
		} = await admin.query<{ id: string }>(
			`INSERT INTO contract_template (organization_id, name, kind, updated_at)
			 VALUES ($1, 'Raw', 'template', now()) RETURNING id`,
			[ORG_ID],
		);
		let version = 1;
		const insertVersion = (scheduleSource: string, frame: unknown) =>
			admin.query(
				`INSERT INTO contract_template_version (
					organization_id, template_id, version_number, schedule_source, default_on_call_frame
				 ) VALUES ($1, $2, $3, $4, $5::jsonb)`,
				[ORG_ID, template.id, version++, scheduleSource, JSON.stringify(frame)],
			);
		await expect(insertVersion("on_call", overnight)).resolves.toBeDefined();
		await expect(
			insertVersion("on_call", [{ weekday: 3, startMinute: 600, endMinute: 300 }]),
		).rejects.toThrow(/contract_template_version_on_call_frame_check/);
		await expect(insertVersion("policy", weekdayMornings)).rejects.toThrow(
			/contract_template_version_on_call_frame_check/,
		);
	});

	it("migrates rows without a frame to the empty frame, never null", async () => {
		const { rows } = await admin.query<{
			table_name: string;
			column_default: string;
			is_nullable: string;
		}>(
			`SELECT table_name, column_default, is_nullable FROM information_schema.columns
			 WHERE column_name IN ('on_call_frame', 'default_on_call_frame') ORDER BY table_name`,
		);
		expect(rows).toEqual([
			{ table_name: "contract_template_version", column_default: "'[]'::jsonb", is_nullable: "NO" },
			{
				table_name: "employee_employment_history",
				column_default: "'[]'::jsonb",
				is_nullable: "NO",
			},
		]);
		const { employeeId } = await seedEmployee("legacy", "F-LEG");
		await admin.query(
			`INSERT INTO employee_employment_history (
				employee_id, organization_id, valid_from, valid_from_date, contract_type, hourly_rate,
				schedule_source, on_call_hours_kind, review_state, created_by, updated_at
			 ) VALUES ($1, $2, '2026-01-01', '2026-01-01', 'hourly', 15, 'on_call', 'unspecified',
				'confirmed', $3, now())`,
			[employeeId, ORG_ID, ADMIN_USER_ID],
		);
		expect(await frameOn(employeeId, "2026-03-01")).toEqual([]);
	});

	it("writes the frame through the versioned terms writer and exposes it through the resolver", async () => {
		const { employeeId } = await seedEmployee("writer", "F-W");
		const first = await onCallTerms(employeeId, "2026-02-01", [
			weekdayMornings[1],
			weekdayMornings[0],
		]);
		expect(first.employmentHistory.onCallFrame).toEqual(weekdayMornings);
		expect(first.employmentHistory.createdBy).toBe(ADMIN_USER_ID);
		expect(await frameOn(employeeId, "2026-02-10")).toEqual(weekdayMornings);

		// A later change that does not mention the frame keeps it; the earlier version is kept.
		await commitContractChange(db, {
			organizationId: ORG_ID,
			employeeId,
			actorUserId: ADMIN_USER_ID,
			validFromDate: "2026-03-01",
			scheduleSource: "on_call",
			onCallHoursKind: "exact",
			onCallWeeklyMinutes: 600,
			onCallDailyMinutes: null,
		});
		expect(await frameOn(employeeId, "2026-03-10")).toEqual(weekdayMornings);

		await onCallTerms(employeeId, "2026-04-01", overnight);
		expect(await frameOn(employeeId, "2026-04-10")).toEqual(overnight);
		expect(await frameOn(employeeId, "2026-02-10")).toEqual(weekdayMornings);

		// An explicit empty frame records "not recorded" again.
		await onCallTerms(employeeId, "2026-05-01", []);
		expect(await frameOn(employeeId, "2026-05-10")).toEqual([]);

		await expect(
			onCallTerms(employeeId, "2026-06-01", [{ weekday: 1, startMinute: 600, endMinute: 300 }]),
		).rejects.toMatchObject({ _tag: "ValidationError", refusal: "invalid_on_call_frame_slot" });
		await expect(
			commitContractChange(db, {
				organizationId: ORG_ID,
				employeeId,
				actorUserId: ADMIN_USER_ID,
				validFromDate: "2026-06-01",
				scheduleSource: "published_shifts",
				onCallFrame: weekdayMornings,
			}),
		).rejects.toMatchObject({ refusal: "on_call_fields_require_on_call_source" });

		// Leaving on-call clears the frame with the other on-call terms.
		await onCallTerms(employeeId, "2026-06-01", weekdayMornings);
		await commitContractChange(db, {
			organizationId: ORG_ID,
			employeeId,
			actorUserId: ADMIN_USER_ID,
			validFromDate: "2026-07-01",
			scheduleSource: "published_shifts",
		});
		const { rows } = await admin.query<{ on_call_frame: unknown }>(
			`SELECT on_call_frame FROM employee_employment_history
			 WHERE employee_id = $1 AND valid_from_date = '2026-07-01'`,
			[employeeId],
		);
		expect(rows[0].on_call_frame).toEqual([]);
	});

	it("keeps an untouched frame from the on-call terms at valid-from, else records the displayed one", async () => {
		const { employeeId } = await seedEmployee("displayed", "F-D");
		await onCallTerms(employeeId, "2026-02-01", weekdayMornings);
		await onCallTerms(employeeId, "2026-04-01", overnight);

		// Terms at valid-from are on-call: their frame wins over the older frame shown for an as-of date.
		await commitContractChange(db, {
			organizationId: ORG_ID,
			employeeId,
			actorUserId: ADMIN_USER_ID,
			validFromDate: "2026-05-01",
			scheduleSource: "on_call",
			onCallHoursKind: "unspecified",
			onCallFrameDisplayed: weekdayMornings,
		});
		expect(await frameOn(employeeId, "2026-05-10")).toEqual(overnight);

		// Terms at valid-from are not on-call: the frame the editor displayed is recorded.
		await commitContractChange(db, {
			organizationId: ORG_ID,
			employeeId,
			actorUserId: ADMIN_USER_ID,
			validFromDate: "2026-06-01",
			scheduleSource: "published_shifts",
		});
		await commitContractChange(db, {
			organizationId: ORG_ID,
			employeeId,
			actorUserId: ADMIN_USER_ID,
			validFromDate: "2026-07-01",
			scheduleSource: "on_call",
			onCallHoursKind: "unspecified",
			onCallDailyMinutes: 240,
			onCallFrameDisplayed: weekdayMornings,
		});
		expect(await frameOn(employeeId, "2026-07-10")).toEqual(weekdayMornings);

		// The displayed frame is only a fallback and passes the same frame rules.
		await expect(
			commitContractChange(db, {
				organizationId: ORG_ID,
				employeeId,
				actorUserId: ADMIN_USER_ID,
				validFromDate: "2026-08-01",
				scheduleSource: "published_shifts",
				onCallFrameDisplayed: weekdayMornings,
			}),
		).resolves.toBeDefined();
		expect(await frameOn(employeeId, "2026-08-10")).toBeUndefined();
	});

	it("stores a template default frame and copies it into terms created from the template", async () => {
		const { employeeId } = await seedEmployee("tpl", "F-T");
		await onCallTerms(employeeId, "2026-02-01");
		const tpl = await createContractTemplate(db, {
			organizationId: ORG_ID,
			actorUserId: ADMIN_USER_ID,
			name: "On-call nights",
			scheduleSource: "on_call",
			defaultOnCallHoursKind: "unspecified",
			defaultOnCallFrame: [overnight[1], overnight[0]],
		});
		const detail = await getContractTemplate(db, ORG_ID, tpl.templateId);
		expect(detail?.latestVersion?.defaultOnCallFrame).toEqual(overnight);

		await expect(
			createContractTemplate(db, {
				organizationId: ORG_ID,
				actorUserId: ADMIN_USER_ID,
				name: "Not on-call",
				scheduleSource: "published_shifts",
				defaultOnCallFrame: overnight,
			}),
		).rejects.toMatchObject({ refusal: "on_call_fields_require_on_call_source" });

		const preview = await previewTemplateApplication(db, {
			organizationId: ORG_ID,
			employeeId,
			templateVersionId: tpl.templateVersionId,
			effectiveFromDate: "2026-07-01",
		});
		expect(preview.employeeOwnedPrefill.onCallFrame).toEqual(overnight);

		const receipt = await submitBulkContractAction(db, {
			organizationId: ORG_ID,
			actorUserId: ADMIN_USER_ID,
			actionKind: "apply_template_version",
			templateVersionId: tpl.templateVersionId,
			effectiveFromDate: "2026-07-01",
			overwritePersonalDivergences: true,
			target: { employeeIds: [employeeId] },
			runnerOptions: { skipBalanceDirtyNotification: true },
		});
		expect(receipt.batch.status).toBe("completed");
		expect(await frameOn(employeeId, "2026-07-10")).toEqual(overnight);
	});

	it("previews a template's on-call frame and terms as changes exactly when the engine applies them", async () => {
		const { employeeId: framed } = await seedEmployee("pv-framed", "F-P1");
		const { employeeId: frameless } = await seedEmployee("pv-frameless", "F-P2");
		await onCallTerms(framed, "2026-02-01", overnight);
		await onCallTerms(frameless, "2026-02-01");
		const withFrame = await createContractTemplate(db, {
			organizationId: ORG_ID,
			actorUserId: ADMIN_USER_ID,
			name: "On-call nights preview",
			scheduleSource: "on_call",
			defaultOnCallHoursKind: "unspecified",
			defaultOnCallFrame: overnight,
		});
		const withHours = await createContractTemplate(db, {
			organizationId: ORG_ID,
			actorUserId: ADMIN_USER_ID,
			name: "On-call minimum hours preview",
			scheduleSource: "on_call",
			defaultOnCallHoursKind: "minimum",
			defaultOnCallWeeklyMinutes: 600,
		});
		const preview = async (templateVersionId: string) => {
			const result = await previewBulkContractAction(db, {
				organizationId: ORG_ID,
				actionKind: "apply_template_version",
				templateVersionId,
				effectiveFromDate: "2026-07-01",
				overwritePersonalDivergences: true,
				target: { employeeIds: [framed, frameless] },
			});
			return Object.fromEntries(
				result.employees.map((e) => [
					e.employeeId,
					{ status: e.status, onCall: e.changedFields.includes("onCallTerms") },
				]),
			);
		};

		// The frame-less employee gains the template's frame; the framed one already has it.
		expect(await preview(withFrame.templateVersionId)).toEqual({
			[framed]: { status: "unchanged", onCall: false },
			[frameless]: { status: "will_update", onCall: true },
		});
		// A different hours kind changes both, and a template without a frame keeps theirs.
		expect(await preview(withHours.templateVersionId)).toEqual({
			[framed]: { status: "will_update", onCall: true },
			[frameless]: { status: "will_update", onCall: true },
		});

		const receipt = await submitBulkContractAction(db, {
			organizationId: ORG_ID,
			actorUserId: ADMIN_USER_ID,
			actionKind: "apply_template_version",
			templateVersionId: withFrame.templateVersionId,
			effectiveFromDate: "2026-07-01",
			overwritePersonalDivergences: true,
			target: { employeeIds: [framed, frameless] },
			runnerOptions: { skipBalanceDirtyNotification: true },
		});
		expect(receipt.batch.status).toBe("completed");
		expect(await frameOn(frameless, "2026-07-10")).toEqual(overnight);
		expect(await preview(withFrame.templateVersionId)).toEqual({
			[framed]: { status: "unchanged", onCall: false },
			[frameless]: { status: "unchanged", onCall: false },
		});
	});

	it("keeps CSV formats frame-free: imported new terms have none and unrelated updates keep it", async () => {
		await seedEmployee("csv-keep", "F-C1");
		await seedEmployee("csv-new", "F-C2");
		const keep = await admin.query<{ id: string }>(
			`SELECT id FROM employee WHERE employee_number = 'F-C1' AND organization_id = $1`,
			[ORG_ID],
		);
		const keepId = keep.rows[0].id;
		await onCallTerms(keepId, "2026-02-01", weekdayMornings);

		const csv = [
			"employee_number,effective_from_date,contract_type,hourly_rate,schedule_source,on_call_hours_kind,on_call_daily_minutes,change_reason",
			"F-C1,2026-07-01,,,on_call,unspecified,240,Longer calls",
			"F-C2,2026-07-01,hourly,15,on_call,unspecified,,New on-call",
		].join("\n");
		const preview = await previewCsvContractImport(db, { organizationId: ORG_ID, csvText: csv });
		expect(preview, JSON.stringify(preview.rows)).toMatchObject({ canCommit: true });
		const receipt = await commitCsvImportBatch(db, {
			organizationId: ORG_ID,
			actorUserId: ADMIN_USER_ID,
			operationKind: "csv_contract_import",
			csvText: csv,
			confirmationFingerprint: preview.confirmationFingerprint,
			runnerOptions: { skipBalanceDirtyNotification: true },
		});
		expect(receipt.batch.status).toBe("completed");

		const kept = await resolveEffectiveContractOnDay(db, {
			organizationId: ORG_ID,
			employeeId: keepId,
			date: "2026-07-10",
		});
		expect(kept?.onCallTerms?.dailyMinutes).toBe(240);
		expect(kept?.onCallTerms?.frame).toEqual(weekdayMornings);

		const created = await admin.query<{ id: string }>(
			`SELECT id FROM employee WHERE employee_number = 'F-C2' AND organization_id = $1`,
			[ORG_ID],
		);
		expect(await frameOn(created.rows[0].id, "2026-07-10")).toEqual([]);
	});
});

describe("0365 on-call frame migration over existing rows (PostgreSQL, #2132)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const SCHEMA = "t2132_frame_migration";
	const admin = integrationAdminPool();
	const migration = readFileSync(join(process.cwd(), "drizzle/0365_on_call_frame.sql"), "utf8");

	afterAll(async () => {
		await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
	});

	it("gives terms and template versions that existed before it the empty frame", async () => {
		const client = await admin.connect();
		try {
			await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
			await client.query(`CREATE SCHEMA ${SCHEMA}`);
			await client.query(`SET search_path TO ${SCHEMA}, public`);
			// The columns the migration reads, as they stand before it.
			await client.query(
				`CREATE TABLE employee_employment_history (id integer PRIMARY KEY, schedule_source text)`,
			);
			await client.query(
				`CREATE TABLE contract_template_version (
					id integer PRIMARY KEY, schedule_source text DEFAULT 'policy' NOT NULL)`,
			);
			await client.query(
				`INSERT INTO employee_employment_history VALUES (1, 'on_call'), (2, 'policy'), (3, NULL)`,
			);
			await client.query(
				`INSERT INTO contract_template_version VALUES (1, 'on_call'), (2, 'policy')`,
			);

			for (const statement of migration.split("--> statement-breakpoint")) {
				await client.query(statement);
			}

			const terms = await client.query(
				"SELECT id, on_call_frame FROM employee_employment_history ORDER BY id",
			);
			expect(terms.rows).toEqual([
				{ id: 1, on_call_frame: [] },
				{ id: 2, on_call_frame: [] },
				{ id: 3, on_call_frame: [] },
			]);
			const versions = await client.query(
				"SELECT id, default_on_call_frame FROM contract_template_version ORDER BY id",
			);
			expect(versions.rows).toEqual([
				{ id: 1, default_on_call_frame: [] },
				{ id: 2, default_on_call_frame: [] },
			]);
		} finally {
			await client.query("RESET search_path");
			client.release();
		}
	});
});
