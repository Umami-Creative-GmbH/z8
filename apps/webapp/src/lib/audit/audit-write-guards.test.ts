// @vitest-environment node

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { AuditAction } from "@/lib/audit-logger";
import { type AuditInsertSite, type AuditWriteScan, scanAuditWrites } from "./audit-write-scan";
import { auditDeclarations } from "./rules";

/**
 * Files outside `lib/audit/` that write `audit_log`. Remove a file once it records through
 * `AuditTrail` instead; never add one (#2206). A raw insert moves when its file is next touched.
 */
const WRITERS_OUTSIDE_AUDIT: readonly string[] = [
	"scripts/approval-workflow-rollout.ts",
	"src/app/[locale]/(app)/settings/audit-export/actions.ts",
	"src/app/[locale]/(app)/settings/contracts/statutory-actions.ts",
	"src/app/[locale]/(app)/settings/customers/actions.ts",
	"src/app/[locale]/(app)/settings/employees/employee-mutations.actions.ts",
	"src/app/[locale]/(app)/settings/locations/actions.ts",
	"src/app/[locale]/(app)/settings/projects/actions.ts",
	"src/app/[locale]/(app)/settings/projects/from-template-actions.ts",
	"src/app/[locale]/(app)/settings/projects/project-template-access.ts",
	"src/app/[locale]/(app)/settings/projects/task-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/allowance-override-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/conversion-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/mileage-policy-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/per-diem-policy-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/project-exception-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/receipt-exception-actions.ts",
	"src/app/[locale]/(app)/settings/travel-expenses/reference-rate-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/adjustment-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/conversion-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/finance-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/finance-export-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/finance-recovery-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/legacy-draft-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/mileage-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/report-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/report-reopen-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/report-review-actions.ts",
	"src/app/[locale]/(app)/travel-expenses/work-period-mileage-actions.ts",
	"src/app/api/travel-expenses/exports/[batchId]/route.ts",
	"src/lib/absences/change-request-records.ts",
	"src/lib/absences/historical-leave-loss.ts",
	"src/lib/absences/historical-vacation.ts",
	"src/lib/absences/leave-notice-correction-store.ts",
	"src/lib/absences/leave-review.ts",
	"src/lib/absences/vacation-carryover.ts",
	"src/lib/absences/vacation-reconciliation.ts",
	"src/lib/absences/vacation.service.ts",
	"src/lib/approvals/deputy/deputy-decision-store.ts",
	"src/lib/approvals/escalation/attention-store.ts",
	"src/lib/approvals/escalation/legacy-transfer.ts",
	"src/lib/approvals/escalation/policy-store.ts",
	"src/lib/approvals/escalation/transfer.ts",
	"src/lib/audit-logger.ts",
	"src/lib/billable-time/accounting/connection-store.ts",
	"src/lib/billable-time/accounting/customer-accounting.ts",
	"src/lib/billable-time/hand-off/hand-off-store.ts",
	"src/lib/billable-time/hand-off/resolution-store.ts",
	"src/lib/billable-time/rate-period-writer.ts",
	"src/lib/calendar-sync/ics-feed-audit.ts",
	"src/lib/chat-installations/recovery-lifecycle.ts",
	"src/lib/chat-installations/setup-utils.ts",
	"src/lib/chat-installations/switch-lifecycle.ts",
	"src/lib/chat-installations/teams-switch.ts",
	"src/lib/chat-installations/telegram-installation-routes.ts",
	"src/lib/contractor-compensation/store.ts",
	"src/lib/effect/services/pending-member.service.ts",
	"src/lib/effect/services/shift-request.service.ts",
	"src/lib/employee-lifecycle/commands.ts",
	"src/lib/import-review/csv-work-import.ts",
	"src/lib/import-review/customer-committer.ts",
	"src/lib/jobs/carryover-automation.ts",
	"src/lib/organization-mfa/store.ts",
	"src/lib/organization/custom-fields/definitions.ts",
	"src/lib/organization/custom-fields/values.ts",
	"src/lib/organization/driving-licence/intended-drivers.ts",
	"src/lib/organization/equipment/item-correction.ts",
	"src/lib/organization/equipment/photo-subject.ts",
	"src/lib/organization/vehicles/vehicle-photos.ts",
	"src/lib/organization/vehicles/vehicles.ts",
	"src/lib/payroll-access/grant-store.ts",
	"src/lib/payroll-export/baseline-access.ts",
	"src/lib/payroll-export/comparison-service.ts",
	"src/lib/payroll-export/expense-wage-type.ts",
	"src/lib/payroll-period/settlement.ts",
	"src/lib/personnel-file/audit.ts",
	"src/lib/personnel-file/document-request-purge.ts",
	"src/lib/personnel-file/document-request-store.ts",
	"src/lib/personnel-file/officer-grant-store.ts",
	"src/lib/personnel-file/retention-store.ts",
	"src/lib/personnel-file/sick-note-attach.ts",
	"src/lib/personnel-file/zip-download.ts",
	"src/lib/public-api/keys/key-store.ts",
	"src/lib/statutory/on-call/frame-changes.ts",
	"src/lib/time-tracking/admin-work-period-time-edit.ts",
	"src/lib/time-tracking/closed-months/automatic-close.ts",
	"src/lib/time-tracking/closed-months/store.ts",
	"src/lib/time-tracking/period-submissions/submission-store.ts",
	"src/lib/time-tracking/position-capture/store.ts",
	"src/lib/time-tracking/vehicle-use/store.ts",
	"src/lib/travel-expenses/bulk-reimbursement.ts",
	"src/lib/travel-expenses/expense-officer-grant-store.ts",
	"src/lib/travel-expenses/payroll-run-confirmation.ts",
	"src/lib/travel-expenses/payroll-run.ts",
	"src/lib/travel-expenses/reimbursement-channel.ts",
	"src/lib/work-policy/versioned-policy-writer.ts",
];

/**
 * Migrations that write `audit_log`, once or through a trigger, with every action they write. Each has
 * one insert. Applied migrations never change, so a new writer is a new file.
 */
const MIGRATION_ACTIONS: Readonly<Record<string, AuditAction[]>> = {
	"0139_retire_travel_expense_finance_custom_role.sql": [
		AuditAction.EXPENSE_OFFICER_GRANT_CREATED,
		AuditAction.EXPENSE_OFFICER_GRANT_CHANGED,
	],
	"0258_organization_local_mfa.sql": [AuditAction.MFA_AUTHENTICATION_INVALIDATED],
};

/** The one place that may write a `statutory_context` row: `AuditTrail.record`. */
const RECORD = "src/lib/audit/trail.ts";

const FIXTURE = "src/lib/__audit-write-fixture__.ts";
const TABLES = "src/lib/__write-fixture-tables__.ts";
const ALIAS = "src/lib/__write-fixture-alias__.ts";
/** Writes through a re-export, so the writer never names the table. */
const ALIAS_SOURCES = {
	[TABLES]: `export { auditLog as events } from "@/db/schema";`,
	[ALIAS]: `
import { db } from "@/db";
import { events } from "./__write-fixture-tables__";
export const write = () => db.insert(events).values({ organizationId: "o", entityId: "e", performedBy: "u", entityType: "employee", action: "fixture.alias" });
`,
};
const FIXTURE_SOURCE = `
import { sql } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { auditLog as renamed } from "@/db/schema";
import { AuditAction, logAudit } from "@/lib/audit-logger";
const row = { organizationId: "o", entityId: "e", performedBy: "u" };
const ENTITY = "statutory_context";
export async function write(flag: boolean, open: string, verb: "one" | "two") {
	await db.insert(renamed).values({ ...row, entityType: ENTITY, action: flag ? "fixture.a" : "fixture.b" });
	await db.insert(schema.auditLog).values([1].map(() => ({ ...row, entityType: "employee", action: \`fixture.\${verb}\` as const })));
	await db.insert(renamed).values({ ...row, entityType: open, action: open });
	await db.insert(renamed).values({ ...row, entityType: "employee", action: "fixture.cast" as AuditAction });
	await db.insert(renamed).values({ entityType: "employee", action: "fixture.c", ...({} as typeof renamed.$inferInsert) });
	await db.execute(sql\`insert into public.audit_log (organization_id, entity_type, action) values (\${open}, 'employee', \${"fixture.sql"})\`);
	await db.execute(sql\`insert into \${renamed} (entity_type, action) values ('employee', 'fixture.table')\`);
	await db.execute(sql\`insert into audit_log (entity_type, action) values ('employee', 'fixture.first'), ('statutory_context', 'fixture.second')\`);
	await db.execute(sql\`insert into audit_log (entity_type, action, timestamp) values ('employee', 'fixture.first', now()), ('statutory_context', 'fixture.second', now())\`);
	await db.execute(sql\`insert into audit_log (entity_type, action) select 'statutory_context', 'fixture.first'; insert into audit_log (entity_type, action) values ('employee', 'fixture.second')\`);
	await db.execute(sql\`insert into \${schema.employee} (entity_type, action) values ('employee', 'not.audit')\`);
	await db.execute(sql\`insert into audit_log_archive (entity_type, action) values ('employee', 'not.audit')\`);
	await db.insert(schema.platformAdminAuditLog).values({} as never);
}
export const log = logAudit;
`;

let scan: AuditWriteScan;
const isFixture = ({ file }: { file: string }) => file === FIXTURE || file === ALIAS;
const inserts = () => scan.inserts.filter((site) => !isFixture(site));
const place = ({ file, line }: AuditInsertSite) => `${file}:${line}`;

describe("audit write guards (#2208)", () => {
	beforeAll(() => {
		scan = scanAuditWrites(resolve(import.meta.dirname, "../../.."), {
			[FIXTURE]: FIXTURE_SOURCE,
			...ALIAS_SOURCES,
		});
	}, 180_000);

	it("finds every way to write audit_log, with each value the type allows", () => {
		const found = scan.inserts
			.filter(({ file }) => file === FIXTURE)
			.map(({ kind, entityTypes, actions }) => [kind, entityTypes, actions?.toSorted() ?? null]);
		expect(found).toEqual([
			["orm", ["statutory_context"], ["fixture.a", "fixture.b"]],
			["orm", ["employee"], ["fixture.one", "fixture.two"]],
			["orm", null, null],
			["orm", ["employee"], ["fixture.cast"]],
			["orm", null, null],
			["sql", ["employee"], ["fixture.sql"]],
			["sql", ["employee"], ["fixture.table"]],
			// Several rows or statements: not read, so not trusted.
			["sql", null, null],
			["sql", null, null],
			["sql", null, null],
		]);
		expect(scan.inserts.filter(({ file }) => file === ALIAS)).toMatchObject([
			{ kind: "orm", entityTypes: ["employee"], actions: ["fixture.alias"] },
		]);
		expect(scan.logAuditFiles).toContain(FIXTURE);
		expect(scan.actionCasts.filter((cast) => cast.startsWith(FIXTURE))).toHaveLength(1);
	});

	it("declares every action it writes, a generic verb with its entity type", () => {
		const declared = new Set<string>(Object.values(AuditAction));
		const undeclared = inserts().flatMap((site) => {
			// Its parameter type allows only declared actions, and a generic verb only with its entity type.
			if (site.file === RECORD) return [];
			if (!site.actions) return [`${place(site)} action of type string: narrow it`];
			return site.actions
				.filter((action) => !declared.has(action))
				.flatMap((action) => (site.entityTypes ?? ["?"]).map((type) => `${type}:${action}`))
				.filter((pair) => !auditDeclarations.pairs.has(pair))
				.map((pair) => `${place(site)} ${pair}`);
		});
		expect(undeclared).toEqual([]);
		// logAudit and AuditTrail.record take an AuditAction, which only a cast gets around.
		expect(scan.actionCasts.filter((cast) => !cast.startsWith(FIXTURE))).toEqual([]);
	});

	it("writes audit_log outside lib/audit only in the files still listed", () => {
		const writers = new Set([...inserts().map(({ file }) => file), ...scan.logAuditFiles]);
		writers.delete(FIXTURE);
		expect([...writers].filter((file) => !file.startsWith("src/lib/audit/")).toSorted()).toEqual(
			WRITERS_OUTSIDE_AUDIT.toSorted(),
		);
	});

	it("writes audit_log in no migration but the listed ones, whose actions are declared", () => {
		const directory = resolve(import.meta.dirname, "../../../drizzle");
		const writers = readdirSync(directory)
			.filter((name) => name.endsWith(".sql"))
			.map((name) => ({ name, text: readFileSync(join(directory, name), "utf8") }))
			.filter(({ text }) => /\binsert\s+into\s+(?:"?public"?\s*\.\s*)?"?audit_log\b/i.test(text));
		expect(writers.map(({ name }) => name).toSorted()).toEqual(Object.keys(MIGRATION_ACTIONS));
		for (const { name, text } of writers) {
			expect(text.match(/\binto\s+(?:"?public"?\s*\.\s*)?"?audit_log\b/gi), name).toHaveLength(1);
			for (const action of MIGRATION_ACTIONS[name] ?? [])
				expect(text, name).toContain(`'${action}'`);
		}
	});

	it("builds no trail and forwards nothing outside lib/audit (#2209)", () => {
		const root = resolve(import.meta.dirname, "../../..");
		const offenders = ["src", "scripts"].flatMap((directory) =>
			readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
				.map((name) => `${directory}/${name.replaceAll("\\", "/")}`)
				.filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name))
				.filter((name) => !name.startsWith("src/lib/audit/") && name !== "src/lib/audit-logger.ts")
				.filter((name) =>
					/\bnew AuditTrail\(|\bforwardCommitted\b|\bforwardAuditToExternalService\b|\bsendToExternalAuditSink\b/.test(
						readFileSync(join(root, name), "utf8"),
					),
				),
		);
		expect(offenders).toEqual([]);
	});

	it("writes statutory_context only through AuditTrail.record", () => {
		// An entity type typed string could be statutory_context, so it counts.
		const others = inserts().filter(
			({ file, entityTypes }) =>
				file !== RECORD && (entityTypes?.includes("statutory_context") ?? true),
		);
		expect(others.map(place)).toEqual([]);
		expect(inserts().filter(({ file }) => file === RECORD)).toHaveLength(1);
	});
});
