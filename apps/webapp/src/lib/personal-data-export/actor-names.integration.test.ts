/**
 * #2097: the people who acted on an employee's records are named only by
 * name, and only when they belong (or belonged) to the exporting
 * organization. Run against a disposable PostgreSQL database; the collectors
 * are called the way the export worker calls them, for both kinds of export.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import type { CollectedCategory, PersonalDataExportScope, PersonalDataRow } from "./collector";

const { db } = await import("@/db");
const { auditLogCollector } = await import("./collectors/audit-log");
const { absencesCollector } = await import("./collectors/absences");

const ORG = "t2097-org";
const OTHER_ORG = "t2097-other-org";
const PREFIX = "t2097-";

const ids = {
	subject: "20970000-0000-4000-8000-000000000001",
	outsider: "20970000-0000-4000-8000-000000000002",
	departed: "20970000-0000-4000-8000-000000000003",
	namelessEmployee: "20970000-0000-4000-8000-000000000004",
	entry: "20970000-0000-4000-8000-0000000000a1",
	category: "20970000-0000-4000-8000-0000000000a2",
	absence: "20970000-0000-4000-8000-0000000000a3",
} as const;

const admin = integrationAdminPool();

async function cleanup() {
	await admin.query("delete from audit_log where organization_id = any($1)", [[ORG, OTHER_ORG]]);
	await admin.query("delete from organization where id = any($1)", [[ORG, OTHER_ORG]]);
	await admin.query('delete from "user" where id like $1', [`${PREFIX}%`]);
}

async function seedUser(key: string, name: string) {
	await admin.query(
		`insert into "user" (id, name, email, created_at, updated_at) values ($1, $2, $3, now(), now())`,
		[`${PREFIX}${key}`, name, `${PREFIX}${key}@example.test`],
	);
}

async function seedEmployee(key: string, employeeId: string, organizationId: string) {
	await admin.query(
		`insert into employee (id, user_id, organization_id, role, is_active, updated_at)
		 values ($1, $2, $3, 'employee', true, now())`,
		[employeeId, `${PREFIX}${key}`, organizationId],
	);
}

async function seedMember(
	key: string,
	organizationId: string,
	role = "member",
	status: "approved" | "pending" | "rejected" = "approved",
) {
	await admin.query(
		`insert into member (id, organization_id, user_id, role, status, created_at)
		 values ($1, $2, $3, $4, $5, now())`,
		[`${PREFIX}member-${key}-${organizationId}`, organizationId, `${PREFIX}${key}`, role, status],
	);
}

/** When each actor corrected the subject's time entry; the audit rows are told apart by it. */
const actedAt = {
	outsider: "2026-03-01T08:00:00Z",
	nameless: "2026-03-01T09:00:00Z",
	departed: "2026-03-01T10:00:00Z",
	adminOnly: "2026-03-01T11:00:00Z",
	applicant: "2026-03-01T12:00:00Z",
	rejected: "2026-03-01T13:00:00Z",
} as const;

/** An audit row on the subject's time entry, done by `key` at `actedAt[key]`. */
async function actedOnSubject(key: keyof typeof actedAt) {
	await admin.query(
		`insert into audit_log (organization_id, entity_type, entity_id, action, performed_by, timestamp)
		 values ($1, 'time_entry', $2, 'time_entry.corrected', $3, $4)`,
		[ORG, ids.entry, `${PREFIX}${key}`, new Date(actedAt[key])],
	);
}

function scope(kind: PersonalDataExportScope["kind"]): PersonalDataExportScope {
	return { organizationId: ORG, employeeId: ids.subject, userId: `${PREFIX}subject`, kind };
}

function table(category: CollectedCategory, key: string): PersonalDataRow[] {
	const part = category.parts.find((candidate) => candidate.key === key);
	if (part?.kind !== "table") throw new Error(`no table part ${key}`);
	return part.rows;
}

/** The exported `performed_by` of each actor's audit row; undefined when the row is missing. */
async function performedBy(kind: PersonalDataExportScope["kind"]) {
	const collected = await auditLogCollector.collect(db, scope(kind));
	const byTimestamp = new Map(
		table(collected, "entries").map((row) => [row.timestamp, row.performed_by]),
	);
	return Object.fromEntries(
		Object.entries(actedAt).map(([key, at]) => [key, byTimestamp.get(at)]),
	) as Record<keyof typeof actedAt, unknown>;
}

const KINDS = ["employee", "admin"] as const;

describe("personal data export: actor names (#2097)", () => {
	beforeAll(async () => {
		await cleanup();
		for (const id of [ORG, OTHER_ORG]) {
			await admin.query(
				`insert into organization (id, name, slug, timezone, created_at) values ($1, $1, $1, 'Europe/Berlin', now())`,
				[id],
			);
		}
		await seedUser("subject", "Sam Subject");
		await seedEmployee("subject", ids.subject, ORG);
		await seedMember("subject", ORG);
		await admin.query(
			`insert into time_entry (id, employee_id, organization_id, type, timestamp, utc_offset_minutes,
				timezone_source, hash, created_by, created_at)
			 values ($1, $2, $3, 'clock_in', '2026-03-01T07:00:00Z', 60, 'test', md5(random()::text), $4,
				'2026-03-01T07:00:00Z')`,
			[ids.entry, ids.subject, ORG, `${PREFIX}subject`],
		);

		// Belongs only to another organization.
		await seedUser("outsider", "Oscar Outsider");
		await seedEmployee("outsider", ids.outsider, OTHER_ORG);
		await seedMember("outsider", OTHER_ORG, "admin");
		await actedOnSubject("outsider");

		// An admin of the organization with no name on record, only an email address.
		await seedUser("nameless", " ");
		await seedMember("nameless", ORG, "admin");
		await actedOnSubject("nameless");

		// Left the organization since: the membership is gone, the employee record stays.
		await seedUser("departed", "Dora Departed");
		await seedEmployee("departed", ids.departed, ORG);
		await admin.query("update employee set is_active = false where id = $1", [ids.departed]);
		await actedOnSubject("departed");

		// An admin with a membership but no employee record.
		await seedUser("adminOnly", "Ari Admin");
		await seedMember("adminOnly", ORG, "admin");
		await actedOnSubject("adminOnly");

		// Asked to join but was never approved: no membership, no employee record.
		await seedUser("applicant", "Pia Pending");
		await seedMember("applicant", ORG, "member", "pending");
		await actedOnSubject("applicant");
		await seedUser("rejected", "Rex Rejected");
		await seedMember("rejected", ORG, "member", "rejected");
		await actedOnSubject("rejected");

		// A colleague without a name, named by employee id: approved the subject's absence.
		await seedUser("namelessEmployee", "");
		await seedEmployee("namelessEmployee", ids.namelessEmployee, ORG);
		await seedMember("namelessEmployee", ORG);
		await admin.query(
			`insert into absence_category (id, organization_id, type, name, updated_at)
			 values ($1, $2, 'vacation', 'Vacation', now())`,
			[ids.category, ORG],
		);
		await admin.query(
			`insert into absence_entry (id, employee_id, category_id, start_date, end_date, status, organization_id,
			   approved_by, updated_at)
			 values ($1, $2, $3, '2026-03-09', '2026-03-10', 'approved', $4, $5, now())`,
			[ids.absence, ids.subject, ids.category, ORG, ids.namelessEmployee],
		);
	});

	afterAll(cleanup);

	for (const kind of KINDS) {
		it(`leaves the actor empty for a user of another organization (${kind} export)`, async () => {
			const names = await performedBy(kind);
			expect(names.outsider).toBeNull();
			const text = JSON.stringify(await auditLogCollector.collect(db, scope(kind)));
			expect(text).not.toContain("Oscar");
		});

		it(`leaves the actor empty, never their email, for a nameless actor (${kind} export)`, async () => {
			const names = await performedBy(kind);
			expect(names.nameless).toBeNull();
			const text = JSON.stringify(await auditLogCollector.collect(db, scope(kind)));
			expect(text).not.toContain(`${PREFIX}nameless@example.test`);
		});

		it(`leaves the actor empty for a pending or rejected applicant (${kind} export)`, async () => {
			const names = await performedBy(kind);
			expect(names.applicant).toBeNull();
			expect(names.rejected).toBeNull();
		});

		it(`still names an actor who left the organization (${kind} export)`, async () => {
			expect((await performedBy(kind)).departed).toBe("Dora Departed");
		});

		it(`names an admin who has no employee record (${kind} export)`, async () => {
			expect((await performedBy(kind)).adminOnly).toBe("Ari Admin");
		});

		it(`leaves a nameless colleague named by employee id empty, never their email (${kind} export)`, async () => {
			const collected = await absencesCollector.collect(db, scope(kind));
			const [absence] = table(collected, "absences");
			expect(absence?.id).toBe(ids.absence);
			expect(absence?.approved_by).toBeNull();
			expect(JSON.stringify(collected)).not.toContain(`${PREFIX}namelessEmployee@example.test`);
		});
	}
});
