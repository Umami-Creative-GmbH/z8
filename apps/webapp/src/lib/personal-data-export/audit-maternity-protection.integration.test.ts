/**
 * #2116, #2119, #2121, #2122: audit rows on maternity protection records, willingness events, evening exceptions
 * and authorizations
 * name only the record or event, never the employee. The personal data export still knows whose they are: hers are entries
 * about her in both export kinds, an org admin's are actions on a colleague. The rows are the ones
 * the records module writes; the Audit log collector is called the way the export worker calls it.
 */

import { Temporal } from "temporal-polyfill";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { systemClock } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import { type FixtureEmployee, statutoryFixture } from "@/test/statutory-fixtures";
import type { CollectedCategory, PersonalDataExportScope, PersonalDataRow } from "./collector";

const { db } = await import("@/db");
const { recordMaternityLimitsPeriod, recordMaternityWorkBan, voidMaternityProtectionRecord } =
	await import("@/lib/statutory/maternity/protection-records");
const { recordMaternityAuthorization, voidMaternityAuthorization } =
	await import("@/lib/statutory/maternity/authorization-records");
const { recordEveningEnding, withdrawEveningEnding } =
	await import("@/lib/statutory/maternity/evening-exception-endings");
const { acknowledgeEveningException } =
	await import("@/lib/statutory/maternity/evening-exception-review");
const { loadExceptionReviews } =
	await import("@/lib/statutory/maternity/testing/exception-reviews");
const { youthSeed } = await import("@/lib/statutory/youth/testing/youth-seed");
const { attestWillingness, recordOwnWillingness } =
	await import("@/lib/statutory/maternity/willingness-events");
const { auditLogCollector } = await import("./collectors/audit-log");

const ZONE = "Europe/Berlin";

describe("personal data export: audit rows on maternity protection (#2116)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2116-export");

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	const day = (days: number) => Temporal.Now.plainDateISO(ZONE).add({ days }).toString();

	async function setup() {
		const org = await fx.organization("a");
		const employee = await fx.employee(org, "employee");
		const orgAdmin = await fx.employee(org, "admin", { role: "admin" });
		return { org, employee, orgAdmin };
	}

	const recordFor = async (employee: FixtureEmployee, actor: { userId: string }) =>
		(
			await recordMaternityWorkBan(db, {
				organizationId: employee.organizationId,
				employeeId: employee.employeeId,
				actorUserId: actor.userId,
				banKind: "waivable",
				startsOn: day(-5),
				endsOn: day(30),
			})
		).id;

	const eventFor = (employee: FixtureEmployee, recordId: string, actor: { userId: string }) => ({
		organizationId: employee.organizationId,
		employeeId: employee.employeeId,
		recordId,
		actorUserId: actor.userId,
	});

	const collect = (who: FixtureEmployee, kind: PersonalDataExportScope["kind"]) =>
		auditLogCollector.collect(db, {
			organizationId: who.organizationId,
			employeeId: who.employeeId,
			userId: who.userId,
			kind,
		});

	function table(category: CollectedCategory, key: string): PersonalDataRow[] {
		const part = category.parts.find((candidate) => candidate.key === key);
		if (part?.kind !== "table") throw new Error(`no table part ${key}`);
		return part.rows;
	}

	const entries = (category: CollectedCategory) =>
		table(category, "entries").map((row) => [
			row.action,
			row.entity_id,
			row.performed_by,
			row.performed_by_you,
		]);

	const EXPORTS = ["employee", "admin"] as const;

	it("exports her own declaration and revocation as entries about her", async () => {
		const { employee, orgAdmin } = await setup();
		const recordId = await recordFor(employee, orgAdmin);
		await admin.query("delete from audit_log where organization_id = $1", [
			employee.organizationId,
		]);
		const write = eventFor(employee, recordId, employee);
		const declaration = await recordOwnWillingness(db, { ...write, eventKind: "declaration" });
		const revocation = await recordOwnWillingness(db, { ...write, eventKind: "revocation" });

		for (const kind of EXPORTS) {
			const collected = await collect(employee, kind);
			expect(entries(collected), kind).toEqual([
				["statutory.protection_declaration_recorded", declaration.id, "employee", true],
				["statutory.protection_revocation_recorded", revocation.id, "employee", true],
			]);
			expect(table(collected, "actions_on_others"), kind).toEqual([]);
		}
	});

	it("exports an attested event and an admin-written record to her, and to the admin only as actions on a colleague", async () => {
		const { employee, orgAdmin } = await setup();
		const recordId = await recordFor(employee, orgAdmin);
		const attested = await attestWillingness(db, {
			...eventFor(employee, recordId, orgAdmin),
			eventKind: "declaration",
			effectiveAt: null,
		});
		await voidMaternityProtectionRecord(db, eventFor(employee, recordId, orgAdmin));

		for (const kind of EXPORTS) {
			const hers = await collect(employee, kind);
			expect(entries(hers), kind).toEqual([
				["statutory.protection_record_created", recordId, "admin", false],
				["statutory.protection_declaration_recorded", attested.id, "admin", false],
				["statutory.protection_record_voided", recordId, "admin", false],
			]);
			expect(table(hers, "actions_on_others"), kind).toEqual([]);

			const theirs = await collect(orgAdmin, kind);
			expect(table(theirs, "entries"), kind).toEqual([]);
			const actions = table(theirs, "actions_on_others");
			expect(
				actions.map((row) => row.action),
				kind,
			).toEqual([
				"statutory.protection_record_created",
				"statutory.protection_declaration_recorded",
				"statutory.protection_record_voided",
			]);
			// One colleague throughout, by an anonymous id.
			expect(new Set(actions.map((row) => row.other_person)).size, kind).toBe(1);
			expect(actions[0]?.other_person, kind).toEqual(expect.any(String));
			for (const hidden of [recordId, attested.id, employee.employeeId, employee.userId]) {
				expect(JSON.stringify(theirs), kind).not.toContain(hidden);
			}
		}
	});

	it("keeps another employee's and another organization's rows out", async () => {
		const { employee, orgAdmin, org } = await setup();
		const peer = await fx.employee(org, "peer");
		const otherOrg = await fx.organization("b");
		// The same person, employed in both organizations.
		const elsewhere = await fx.employee(otherOrg, "employee");
		const otherAdmin = await fx.employee(otherOrg, "other-admin", { role: "admin" });

		const peerRecord = await recordFor(peer, orgAdmin);
		const otherRecord = await recordFor(elsewhere, otherAdmin);
		const otherEvent = await recordOwnWillingness(db, {
			...eventFor(elsewhere, otherRecord, elsewhere),
			eventKind: "declaration",
		});
		// A row of this organization that names the other organization's records is nobody's here.
		for (const id of [otherRecord, otherEvent.id]) {
			await admin.query(
				`insert into audit_log (organization_id, entity_type, entity_id, action, performed_by, timestamp)
				 values ($1, 'statutory_context', $2, 'statutory.protection_record_created', $3, now())`,
				[org.id, id, orgAdmin.userId],
			);
		}

		for (const kind of EXPORTS) {
			const here = await collect(employee, kind);
			expect(table(here, "entries"), kind).toEqual([]);
			expect(table(here, "actions_on_others"), kind).toEqual([]);
			const there = await collect(elsewhere, kind);
			expect(entries(there), kind).toEqual([
				["statutory.protection_record_created", otherRecord, "other-admin", false],
				["statutory.protection_declaration_recorded", otherEvent.id, "employee", true],
			]);
			expect(JSON.stringify(there), kind).not.toContain(peerRecord);
			// The admin's rows on foreign ids have no subject in this organization.
			expect(
				table(await collect(orgAdmin, kind), "actions_on_others").map(
					(row) => row.other_person !== null,
				),
				kind,
			).toEqual([true, false, false]);
		}
	});

	it("exports evening exceptions and what ended them to her as entries about her (#2119)", async () => {
		const { employee, orgAdmin } = await setup();
		const scope = {
			organizationId: employee.organizationId,
			employeeId: employee.employeeId,
			actorUserId: orgAdmin.userId,
		};
		await recordMaternityLimitsPeriod(db, { ...scope, startsOn: day(-5), endsOn: day(30) });
		// Yesterday's work in the evening.
		await youthSeed(admin).work(
			{ id: employee.organizationId, timezone: ZONE },
			employee,
			day(-1),
			"18:00",
			180,
		);
		const items = await loadExceptionReviews(
			db,
			{ organizationId: employee.organizationId, now: systemClock.nowInstant() },
			"maternity_evening_exception",
		);
		await admin.query("delete from audit_log where organization_id = $1", [
			employee.organizationId,
		]);
		const acknowledged = await acknowledgeEveningException(db, {
			organizationId: scope.organizationId,
			actorUserId: scope.actorUserId,
			now: systemClock.nowInstant(),
			target: {
				employeeId: scope.employeeId,
				subjectKey: items[0].subjectKey,
				periodStart: items[0].periodStart,
			},
			expectedFingerprint: items[0].inputFingerprint,
			evidence: {
				willingness: true,
				medicalClearance: true,
				loneWorkRiskRuledOut: true,
				applicationReceivedOn: day(-2),
			},
		});
		const ending = await recordEveningEnding(db, { ...scope, endingKind: "refusal" });
		await withdrawEveningEnding(db, { ...scope, endingId: ending.id });
		const authorization = await recordMaternityAuthorization(db, {
			...scope,
			coversOvertime: true,
			coversNightWork: false,
			authority: "Bezirksregierung Teststadt",
			decidedOn: day(-2),
			validFrom: day(-2),
			validUntil: day(2),
		});
		await voidMaternityAuthorization(db, { ...scope, authorizationId: authorization.id });

		for (const kind of EXPORTS) {
			const hers = await collect(employee, kind);
			expect(entries(hers), kind).toEqual([
				["statutory.protection_exception_recorded", acknowledged.id, "admin", false],
				["statutory.protection_exception_ended", ending.id, "admin", false],
				["statutory.protection_exception_ending_withdrawn", ending.id, "admin", false],
				["statutory.protection_exception_recorded", authorization.id, "admin", false],
				["statutory.protection_exception_voided", authorization.id, "admin", false],
			]);
			const theirs = await collect(orgAdmin, kind);
			expect(table(theirs, "entries"), kind).toEqual([]);
			const actions = table(theirs, "actions_on_others");
			expect(actions, kind).toHaveLength(5);
			expect(new Set(actions.map((row) => row.other_person)).size, kind).toBe(1);
			for (const hidden of [acknowledged.id, ending.id, authorization.id, employee.employeeId]) {
				expect(JSON.stringify(theirs), kind).not.toContain(hidden);
			}
		}
	});

	it("attributes nothing once the records are erased (#2122)", async () => {
		const { employee, orgAdmin } = await setup();
		const recordId = await recordFor(employee, orgAdmin);
		const attested = await attestWillingness(db, {
			...eventFor(employee, recordId, orgAdmin),
			eventKind: "declaration",
			effectiveAt: null,
		});
		const revocation = await recordOwnWillingness(db, {
			...eventFor(employee, recordId, employee),
			eventKind: "revocation",
		});
		// As the retention job erases them; the willingness events go with their record.
		await admin.query("delete from employee_maternity_protection where id = $1", [recordId]);

		for (const kind of EXPORTS) {
			const hers = await collect(employee, kind);
			expect(table(hers, "entries"), kind).toEqual([]);
			// What she did herself stays hers, with nobody it was about.
			expect(
				table(hers, "actions_on_others").map((row) => [row.action, row.other_person]),
				kind,
			).toEqual([["statutory.protection_revocation_recorded", null]]);

			const theirs = await collect(orgAdmin, kind);
			expect(table(theirs, "entries"), kind).toEqual([]);
			expect(
				table(theirs, "actions_on_others").map((row) => [row.action, row.other_person]),
				kind,
			).toEqual([
				["statutory.protection_record_created", null],
				["statutory.protection_declaration_recorded", null],
			]);
			for (const hidden of [recordId, attested.id, revocation.id, employee.employeeId]) {
				expect(JSON.stringify(theirs), kind).not.toContain(hidden);
			}
			expect(JSON.stringify(hers), kind).not.toContain(revocation.id);
		}
	});
});
