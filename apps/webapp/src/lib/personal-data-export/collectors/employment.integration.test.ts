/**
 * #811 code review: Employment category additions against a disposable
 * PostgreSQL database: holiday and holiday-category assignments, the
 * departure history, and the names of other teams in team permissions. The
 * collector is called the way the export worker calls it.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import type { CollectedCategory, PersonalDataExportScope, PersonalDataRow } from "../collector";

const { db } = await import("@/db");
const { employmentCollector } = await import("./employment");

const ORG = "t811e-org";

const ids = {
	ada: "81100000-0000-4000-8000-000000000e01",
	olga: "81100000-0000-4000-8000-000000000e02",
	teamAda: "81100000-0000-4000-8000-000000000e11",
	teamOther: "81100000-0000-4000-8000-000000000e12",
	categoryCompany: "81100000-0000-4000-8000-000000000e21",
	categorySecret: "81100000-0000-4000-8000-000000000e22",
	holidayFounders: "81100000-0000-4000-8000-000000000e31",
	holidayTeam: "81100000-0000-4000-8000-000000000e32",
	holidaySecret: "81100000-0000-4000-8000-000000000e33",
	period: "81100000-0000-4000-8000-000000000e41",
	departure: "81100000-0000-4000-8000-000000000e42",
	vanOwn: "81100000-0000-4000-8000-000000000e51",
	vanTeam: "81100000-0000-4000-8000-000000000e52",
	vanSecret: "81100000-0000-4000-8000-000000000e53",
	kim: "81100000-0000-4000-8000-000000000e03",
	adaElsewhere: "81100000-0000-4000-8000-000000000e04",
} as const;

/** Another organization Ada also works for (#2074): its personal details never show here. */
const OTHER_ORG = "t811e-other-org";

const admin = integrationAdminPool();

async function cleanup() {
	await admin.query("delete from organization where id = any($1)", [[ORG, OTHER_ORG]]);
	await admin.query('delete from "user" where id like $1', ["t811e-%"]);
}

async function seedPerson(name: string, employeeId: string, displayName: string) {
	await admin.query(
		`insert into "user" (id, name, email, created_at, updated_at) values ($1, $2, $3, now(), now())`,
		[`t811e-${name}`, displayName, `t811e-${name}@example.test`],
	);
	await admin.query(
		`insert into employee (id, user_id, organization_id, role, is_active, updated_at)
		 values ($1, $2, $3, 'employee', true, now())`,
		[employeeId, `t811e-${name}`, ORG],
	);
}

function scopeOf(kind: PersonalDataExportScope["kind"]): PersonalDataExportScope {
	return { organizationId: ORG, employeeId: ids.ada, userId: "t811e-ada", kind };
}

function table(category: CollectedCategory, key: string): PersonalDataRow[] {
	const part = category.parts.find((candidate) => candidate.key === key);
	if (part?.kind !== "table") throw new Error(`no table part ${key}`);
	return part.rows;
}

describe("personal data export: Employment additions (#811 review)", () => {
	beforeAll(async () => {
		await cleanup();
		await admin.query(
			`insert into organization (id, name, slug, timezone, created_at) values ($1, 'Acme GmbH', $1, 'Europe/Berlin', now())`,
			[ORG],
		);
		await seedPerson("ada", ids.ada, "Ada Lovelace");
		await seedPerson("olga", ids.olga, "Olga Owner");
		await admin.query(
			`insert into team (id, organization_id, name, updated_at) values
			   ($1, $3, 'Platform', now()), ($2, $3, 'Secret Team', now())`,
			[ids.teamAda, ids.teamOther, ORG],
		);
		await admin.query("update employee set team_id = $1 where id = $2", [ids.teamAda, ids.ada]);

		// Holidays: one assigned to Ada, one to her team, one to another team; and categories.
		await admin.query(
			`insert into holiday_category (id, organization_id, type, name, updated_at) values
			   ($1, $3, 'company_holiday', 'Company days', now()), ($2, $3, 'company_holiday', 'Secret days', now())`,
			[ids.categoryCompany, ids.categorySecret, ORG],
		);
		await admin.query(
			`insert into holiday (id, organization_id, category_id, name, start_date, end_date, created_by, updated_at) values
			   ($1, $4, $5, 'Founders day', '2026-06-01 00:00:00', '2026-06-01 23:59:59', 't811e-olga', now()),
			   ($2, $4, $5, 'Platform day', '2026-07-01 00:00:00', '2026-07-01 23:59:59', 't811e-olga', now()),
			   ($3, $4, $6, 'Secret team day', '2026-08-01 00:00:00', '2026-08-01 23:59:59', 't811e-olga', now())`,
			[
				ids.holidayFounders,
				ids.holidayTeam,
				ids.holidaySecret,
				ORG,
				ids.categoryCompany,
				ids.categorySecret,
			],
		);
		await admin.query(
			`insert into holiday_assignment (holiday_id, organization_id, assignment_type, team_id, employee_id,
			   created_by, updated_at) values
			   ($1, $4, 'employee', null, $5, 't811e-olga', now()),
			   ($2, $4, 'team', $6, null, 't811e-olga', now()),
			   ($3, $4, 'team', $7, null, 't811e-olga', now())`,
			[
				ids.holidayFounders,
				ids.holidayTeam,
				ids.holidaySecret,
				ORG,
				ids.ada,
				ids.teamAda,
				ids.teamOther,
			],
		);
		await admin.query(
			`insert into holiday_category_assignment (category_id, organization_id, assignment_type, team_id,
			   employee_id, created_by, updated_at) values
			   ($1, $3, 'employee', null, $4, 't811e-olga', now()),
			   ($2, $3, 'team', $5, null, 't811e-olga', now())`,
			[ids.categoryCompany, ids.categorySecret, ORG, ids.ada, ids.teamOther],
		);

		// Ada may manage the members of a team she is not in.
		await admin.query(
			`insert into team_permissions (organization_id, employee_id, team_id, can_manage_team_members, granted_by,
			   updated_at)
			 values ($1, $2, $3, true, $4, now())`,
			[ORG, ids.ada, ids.teamOther, ids.olga],
		);

		// Departure history: a scheduled departure, then a review resolved on it.
		await admin.query(
			`insert into employee_employment_period (id, organization_id, employee_id, status, started_at, start_provenance)
			 values ($1, $2, $3, 'open', '2025-01-01T00:00:00Z', 'recorded')`,
			[ids.period, ORG, ids.ada],
		);
		await admin.query(
			`insert into employee_departure (id, organization_id, employee_id, employment_period_id, mode,
			   last_working_day, timezone, cutoff_at, revision, status, created_by, request_id, request_fingerprint)
			 values ($1, $2, $3, $4, 'scheduled', '2026-12-31', 'Europe/Berlin', '2026-12-31T23:00:00Z', 1,
			   'pending', 't811e-olga', gen_random_uuid(), 'fp-t811e')`,
			[ids.departure, ORG, ids.ada, ids.period],
		);
		await admin.query(
			`insert into employee_departure_event (organization_id, employee_id, departure_id, employment_period_id,
			   request_id, event_index, revision, kind, actor_user_id, occurred_at, metadata, request_fingerprint, result)
			 values
			   ($1, $2, $3, $4, gen_random_uuid(), 0, 1, 'departure_scheduled', 't811e-olga', '2026-10-01T08:00:00Z',
			    '{"note":"event-meta-t811e"}', 'event-fp-t811e', '{"secret":"event-result-t811e"}'),
			   ($1, $2, $3, $4, gen_random_uuid(), 0, 1, 'review_resolved', 't811e-olga', '2026-10-02T08:00:00Z',
			    '{"resolution":"review-content-t811e"}', null, null)`,
			[ORG, ids.ada, ids.departure, ids.period],
		);

		// Assigned drivers (#807): a van for Ada, an archived one for her team, one for another team.
		await admin.query(
			`insert into organization_vehicle (id, organization_id, name, licence_plate, archived_at) values
			   ($1, $4, 'Caddy 1', 'M AB 1', null),
			   ($2, $4, 'Sprinter 2', 'M AB 2', '2026-09-01T00:00:00Z'),
			   ($3, $4, 'Secret van', 'M SE 3', null)`,
			[ids.vanOwn, ids.vanTeam, ids.vanSecret, ORG],
		);
		await admin.query(
			`insert into organization_vehicle_driver (organization_id, vehicle_id, employee_id, team_id, created_at, created_by) values
			   ($1, $2, $5, null, '2026-08-01T08:00:00Z', 't811e-olga'),
			   ($1, $3, null, $6, '2026-08-02T08:00:00Z', 't811e-olga'),
			   ($1, $4, null, $7, '2026-08-03T08:00:00Z', 't811e-olga')`,
			[ORG, ids.vanOwn, ids.vanTeam, ids.vanSecret, ids.ada, ids.teamAda, ids.teamOther],
		);
	});

	it("exports the organization vehicles assigned to the employee or her teams, archived ones too", async () => {
		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			expect(table(collected, "assigned_vehicles"), kind).toEqual([
				{
					vehicle: "Caddy 1",
					licence_plate: "M AB 1",
					archived: false,
					assignment_type: "employee",
					team: null,
					assigned_at: "2026-08-01T08:00:00Z",
					assigned_by: "Olga Owner",
				},
				{
					vehicle: "Sprinter 2",
					licence_plate: "M AB 2",
					archived: true,
					assignment_type: "team",
					team: "Platform",
					assigned_at: "2026-08-02T08:00:00Z",
					assigned_by: "Olga Owner",
				},
			]);
			const text = JSON.stringify(table(collected, "assigned_vehicles"));
			expect(text, kind).not.toContain("Secret van");
			expect(text, kind).not.toContain(ids.vanSecret);
		}
	});

	afterAll(cleanup);

	it("exports the holidays and holiday categories assigned to the employee, her team or the organization", async () => {
		const collected = await employmentCollector.collect(db, scopeOf("employee"));
		const holidayRows = table(collected, "policy_assignments")
			.filter((row) => String(row.policy_kind).startsWith("holiday"))
			.map((row) => [row.policy_kind, row.policy, row.assignment_type, row.team]);
		expect(holidayRows).toEqual([
			["holiday_assignment", "Founders day", "employee", null],
			["holiday_assignment", "Platform day", "team", "Platform"],
			["holiday_category", "Company days", "employee", null],
		]);
		const text = JSON.stringify(table(collected, "policy_assignments"));
		for (const leaked of ["Secret team day", "Secret days"]) {
			expect(text, leaked).not.toContain(leaked);
		}
	});

	it("names other teams in the employee's team permissions instead of their ids", async () => {
		const collected = await employmentCollector.collect(db, scopeOf("employee"));
		expect(table(collected, "team_permissions")).toEqual([
			expect.objectContaining({
				team: "Secret Team",
				can_manage_team_members: true,
				granted_by: "Olga Owner",
			}),
		]);
		expect(JSON.stringify(collected)).not.toContain(ids.teamOther);
	});

	it("exports the departure history with actor names, review events in the admin export only", async () => {
		const own = await employmentCollector.collect(db, scopeOf("employee"));
		expect(table(own, "departure_events")).toEqual([
			{
				departure_id: ids.departure,
				kind: "departure_scheduled",
				revision: 1,
				occurred_at: "2026-10-01T08:00:00Z",
				actor: "Olga Owner",
			},
		]);

		const byAdmin = await employmentCollector.collect(db, scopeOf("admin"));
		expect(table(byAdmin, "departure_events").map((row) => row.kind)).toEqual([
			"departure_scheduled",
			"review_resolved",
		]);
		for (const collected of [own, byAdmin]) {
			const text = JSON.stringify(collected);
			for (const leaked of [
				"event-meta-t811e",
				"event-result-t811e",
				"event-fp-t811e",
				"review-content-t811e",
			]) {
				expect(text, leaked).not.toContain(leaked);
			}
		}
	});

	it("exports the employee's go-live exclusions with their reason, without anyone's name (#1513)", async () => {
		await admin.query(
			`insert into go_live_exclusion
			   (organization_id, employee_id, reason, created_at, created_by, lifted_at, lifted_by)
			 values
			   ($1, $2, 'Pilot without the platform team', '2026-05-01T08:00:00Z', 't811e-olga',
			    '2026-05-20T08:00:00Z', 't811e-olga'),
			   ($1, $2, 'Director, does not track time', '2026-06-01T08:00:00Z', 't811e-olga', null, null),
			   ($1, $3, 'Olga-only exclusion t811e', '2026-06-01T08:00:00Z', 't811e-ada', null, null)`,
			[ORG, ids.ada, ids.olga],
		);

		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			expect(table(collected, "go_live_exclusions")).toEqual([
				{
					reason: "Pilot without the platform team",
					created_at: "2026-05-01T08:00:00Z",
					lifted_at: "2026-05-20T08:00:00Z",
					ended_at: null,
				},
				{
					reason: "Director, does not track time",
					created_at: "2026-06-01T08:00:00Z",
					lifted_at: null,
					ended_at: null,
				},
			]);
			expect(JSON.stringify(table(collected, "go_live_exclusions"))).not.toContain("Olga");
		}
	});

	describe("personal details (#2074)", () => {
		beforeAll(async () => {
			// Ada's bank account: an old one, ended, a new one in force today, and a future one.
			await admin.query(
				`insert into employee_bank_account
				   (organization_id, employee_id, valid_from, account_holder, iban, bic,
				    created_at, created_by, updated_at, updated_by)
				 values
				   ($1, $2, '2020-01-01', 'Ada Lovelace', 'DE89370400440532013000', 'COBADEFFXXX',
				    '2020-01-02T09:00:00Z', 't811e-olga', '2020-01-02T09:00:00Z', 't811e-olga'),
				   ($1, $2, '2024-01-01', null, null, null,
				    '2024-01-02T09:00:00Z', 't811e-olga', '2024-01-02T09:00:00Z', 't811e-olga'),
				   ($1, $2, '2024-03-01', 'Ada King', 'DE02120300000000202051', null,
				    '2024-02-20T09:00:00Z', 't811e-olga', '2024-02-21T09:00:00Z', 't811e-ada'),
				   ($1, $2, '2099-01-01', 'Ada King', 'DE75512108001245126199', 'PBNKDEFFXXX',
				    '2026-11-01T09:00:00Z', 't811e-olga', '2026-11-01T09:00:00Z', 't811e-olga')`,
				[ORG, ids.ada],
			);
			// Ada's health insurance: a statutory insurer picked from the list, then a private one.
			await admin.query(
				`insert into employee_health_insurance
				   (organization_id, employee_id, valid_from, kind, insurer_name, insurer_betriebsnummer,
				    created_at, created_by, updated_at, updated_by)
				 values
				   ($1, $2, '2020-01-01', 'statutory', 'AOK Bayern', '87880235',
				    '2020-01-02T09:00:00Z', 't811e-olga', '2020-01-02T09:00:00Z', 't811e-olga'),
				   ($1, $2, '2025-01-01', 'private', 'Hanse Private', null,
				    '2024-12-01T09:00:00Z', 't811e-olga', '2024-12-01T09:00:00Z', 't811e-olga')`,
				[ORG, ids.ada],
			);

			// Ada also works for another organization, which keeps its own personal details for her.
			await admin.query(
				`insert into organization (id, name, slug, timezone, created_at)
				 values ($1, 'Other GmbH', $1, 'Europe/Berlin', now())`,
				[OTHER_ORG],
			);
			await admin.query(
				`insert into employee (id, user_id, organization_id, role, is_active, updated_at)
				 values ($1, 't811e-ada', $2, 'employee', true, now())`,
				[ids.adaElsewhere, OTHER_ORG],
			);
			await admin.query(
				`insert into employee_bank_account (organization_id, employee_id, valid_from, account_holder, iban)
				 values ($1, $2, '2021-01-01', 'Other Org Holder t811e', 'DE44500105175407324931')`,
				[OTHER_ORG, ids.adaElsewhere],
			);
			await admin.query(
				`insert into employee_health_insurance (organization_id, employee_id, valid_from, kind, insurer_name)
				 values ($1, $2, '2021-01-01', 'private', 'Other Org Insurer t811e')`,
				[OTHER_ORG, ids.adaElsewhere],
			);
		});

		it("exports every bank account with its history, ended and future values included, in both exports", async () => {
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "bank_accounts"), kind).toEqual([
					{
						valid_from: "2020-01-01",
						in_force: false,
						ended: false,
						account_holder: "Ada Lovelace",
						iban: "DE89370400440532013000",
						bic: "COBADEFFXXX",
						created_at: "2020-01-02T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2020-01-02T09:00:00Z",
						updated_by: "Olga Owner",
					},
					{
						valid_from: "2024-01-01",
						in_force: false,
						ended: true,
						account_holder: null,
						iban: null,
						bic: null,
						created_at: "2024-01-02T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2024-01-02T09:00:00Z",
						updated_by: "Olga Owner",
					},
					{
						valid_from: "2024-03-01",
						in_force: true,
						ended: false,
						account_holder: "Ada King",
						iban: "DE02120300000000202051",
						bic: null,
						created_at: "2024-02-20T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2024-02-21T09:00:00Z",
						updated_by: "Ada Lovelace",
					},
					{
						valid_from: "2099-01-01",
						in_force: false,
						ended: false,
						account_holder: "Ada King",
						iban: "DE75512108001245126199",
						bic: "PBNKDEFFXXX",
						created_at: "2026-11-01T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2026-11-01T09:00:00Z",
						updated_by: "Olga Owner",
					},
				]);
			}
		});

		it("exports the health insurance history, ended values included, in both exports", async () => {
			await admin.query(
				`insert into employee_health_insurance (organization_id, employee_id, valid_from, created_by, updated_by)
				 values ($1, $2, '2099-06-01', 't811e-olga', 't811e-olga')`,
				[ORG, ids.ada],
			);
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "health_insurances"), kind).toEqual([
					{
						valid_from: "2020-01-01",
						in_force: false,
						ended: false,
						kind: "statutory",
						insurer_name: "AOK Bayern",
						betriebsnummer: "87880235",
						created_at: "2020-01-02T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2020-01-02T09:00:00Z",
						updated_by: "Olga Owner",
					},
					{
						valid_from: "2025-01-01",
						in_force: true,
						ended: false,
						kind: "private",
						insurer_name: "Hanse Private",
						betriebsnummer: null,
						created_at: "2024-12-01T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2024-12-01T09:00:00Z",
						updated_by: "Olga Owner",
					},
					expect.objectContaining({
						valid_from: "2099-06-01",
						in_force: false,
						ended: true,
						kind: null,
						insurer_name: null,
						betriebsnummer: null,
					}),
				]);
			}
		});

		it("still exports the health insurance an External Contractor keeps hidden, none of it in force, and the requests", async () => {
			// Kim was an employee with a health insurance and is now an External Contractor.
			await admin.query(
				`insert into "user" (id, name, email, created_at, updated_at)
				 values ('t811e-kim', 'Kim Contractor', 't811e-kim@example.test', now(), now())`,
			);
			await admin.query(
				`insert into employee (id, user_id, organization_id, role, is_active, engagement_kind, updated_at)
				 values ($1, 't811e-kim', $2, 'employee', true, 'contractor', now())`,
				[ids.kim, ORG],
			);
			await admin.query(
				`insert into employee_health_insurance (organization_id, employee_id, valid_from, kind, insurer_name,
				   insurer_betriebsnummer)
				 values ($1, $2, '2022-01-01', 'statutory', 'Techniker Krankenkasse', '15027365')`,
				[ORG, ids.kim],
			);
			// Asked for while still an employee; open since.
			await admin.query(
				`insert into personal_details_change_request
				   (organization_id, employee_id, part, original, proposed, valid_from, submitted_by)
				 values ($1, $2, 'health_insurance',
				   '{"kind":"statutory","insurerName":"Techniker Krankenkasse","betriebsnummer":"15027365"}',
				   '{"kind":"private","insurerName":"Kim Private t811e","betriebsnummer":null}',
				   '2027-01-01', 't811e-kim')`,
				[ORG, ids.kim],
			);
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, {
					organizationId: ORG,
					employeeId: ids.kim,
					userId: "t811e-kim",
					kind,
				});
				expect(table(collected, "health_insurances"), kind).toEqual([
					expect.objectContaining({
						valid_from: "2022-01-01",
						in_force: false,
						ended: false,
						kind: "statutory",
						insurer_name: "Techniker Krankenkasse",
						betriebsnummer: "15027365",
					}),
				]);
				expect(table(collected, "health_insurance_change_requests"), kind).toEqual([
					expect.objectContaining({
						status: "open",
						original_insurer_name: "Techniker Krankenkasse",
						requested_kind: "private",
						requested_insurer_name: "Kim Private t811e",
					}),
				]);
			}
		});

		it("exports only the exporting organization's personal details", async () => {
			const collected = await employmentCollector.collect(db, scopeOf("admin"));
			const text = JSON.stringify(collected);
			for (const leaked of [
				"Other Org Holder t811e",
				"DE44500105175407324931",
				"Other Org Insurer t811e",
			]) {
				expect(text, leaked).not.toContain(leaked);
			}

			const elsewhere = await employmentCollector.collect(db, {
				organizationId: OTHER_ORG,
				employeeId: ids.adaElsewhere,
				userId: "t811e-ada",
				kind: "employee",
			});
			expect(table(elsewhere, "bank_accounts").map((row) => row.iban)).toEqual([
				"DE44500105175407324931",
			]);
			expect(JSON.stringify(elsewhere)).not.toContain("DE02120300000000202051");
		});

		it("has no personal details rows for an employee without personal details", async () => {
			const collected = await employmentCollector.collect(db, {
				organizationId: ORG,
				employeeId: ids.olga,
				userId: "t811e-olga",
				kind: "admin",
			});
			for (const key of [
				"bank_accounts",
				"health_insurances",
				"bank_account_change_requests",
				"health_insurance_change_requests",
			]) {
				expect(table(collected, key), key).toEqual([]);
			}
		});

		it("exports the employee's own change requests with both values, the note and the decision", async () => {
			await admin.query(
				`insert into personal_details_change_request
				   (organization_id, employee_id, part, status, original, proposed, valid_from, reason,
				    submitted_by, created_at, decided_at, decided_by, decision_reason)
				 values
				   ($1, $2, 'bank_account', 'rejected',
				    '{"accountHolder":"Ada King","iban":"DE02120300000000202051","bic":null}',
				    '{"accountHolder":"Ada King","iban":"DE89370400440532013000","bic":"COBADEFFXXX"}',
				    '2026-12-01', 'Moved to my old bank t811e', 't811e-ada', '2026-11-10T08:00:00Z',
				    '2026-11-11T08:00:00Z', 't811e-olga', 'Please use your salary account t811e'),
				   ($1, $2, 'health_insurance', 'open',
				    '{"kind":"private","insurerName":"Hanse Private","betriebsnummer":null}',
				    '{"kind":"statutory","insurerName":"AOK Bayern","betriebsnummer":"87880235"}',
				    '2027-01-01', null, 't811e-ada', '2026-11-12T08:00:00Z', null, null, null),
				   ($3, $4, 'bank_account', 'open', null,
				    '{"accountHolder":"Other Org Request t811e","iban":"DE44500105175407324931","bic":null}',
				    '2027-01-01', null, 't811e-ada', '2026-11-12T08:00:00Z', null, null, null)`,
				[ORG, ids.ada, OTHER_ORG, ids.adaElsewhere],
			);
			const [bankRequest, healthRequest] = (
				await admin.query<{ id: string }>(
					`select id from personal_details_change_request
					 where organization_id = $1 and employee_id = $2 order by created_at`,
					[ORG, ids.ada],
				)
			).rows;

			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "bank_account_change_requests"), kind).toEqual([
					{
						id: bankRequest?.id,
						status: "rejected",
						valid_from: "2026-12-01",
						original_account_holder: "Ada King",
						original_iban: "DE02120300000000202051",
						original_bic: null,
						requested_account_holder: "Ada King",
						requested_iban: "DE89370400440532013000",
						requested_bic: "COBADEFFXXX",
						reason: "Moved to my old bank t811e",
						created_at: "2026-11-10T08:00:00Z",
						decided_at: "2026-11-11T08:00:00Z",
						decided_by: "Olga Owner",
						decision_reason: "Please use your salary account t811e",
						self_approved: false,
						approval_workflow_id: null,
					},
				]);
				expect(table(collected, "health_insurance_change_requests"), kind).toEqual([
					{
						id: healthRequest?.id,
						status: "open",
						valid_from: "2027-01-01",
						original_kind: "private",
						original_insurer_name: "Hanse Private",
						original_betriebsnummer: null,
						requested_kind: "statutory",
						requested_insurer_name: "AOK Bayern",
						requested_betriebsnummer: "87880235",
						reason: null,
						created_at: "2026-11-12T08:00:00Z",
						decided_at: null,
						decided_by: null,
						decision_reason: null,
						self_approved: false,
						approval_workflow_id: null,
					},
				]);
				expect(JSON.stringify(collected), kind).not.toContain("Other Org Request t811e");
			}
		});
	});
});
