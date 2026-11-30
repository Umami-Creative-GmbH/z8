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

	describe("home address, children, emergency contacts and private phone number (#2111)", () => {
		const child = {
			mia: "81100000-0000-4000-8000-000000000f01",
			leo: "81100000-0000-4000-8000-000000000f02",
			removed: "81100000-0000-4000-8000-000000000f03",
			kims: "81100000-0000-4000-8000-000000000f04",
		} as const;

		beforeAll(async () => {
			// Ada's home address: an old one, ended, the current one, and a future move.
			await admin.query(
				`insert into employee_home_address
				   (organization_id, employee_id, valid_from, street, additional_line, postal_code, city, country,
				    created_at, created_by, updated_at, updated_by)
				 values
				   ($1, $2, '2019-01-01', 'Lindenstraße 1', null, '10115', 'Berlin', 'DE',
				    '2019-01-02T09:00:00Z', 't811e-olga', '2019-01-02T09:00:00Z', 't811e-olga'),
				   ($1, $2, '2021-01-01', null, null, null, null, null,
				    '2021-01-02T09:00:00Z', 't811e-olga', '2021-01-02T09:00:00Z', 't811e-olga'),
				   ($1, $2, '2021-06-01', 'Rue de la Paix 4', 'c/o Dupont', '75002', 'Paris', 'FR',
				    '2021-05-20T09:00:00Z', 't811e-olga', '2021-05-21T09:00:00Z', 't811e-ada'),
				   ($1, $2, '2099-01-01', 'Hafenweg 9', null, '20457', 'Hamburg', 'DE',
				    '2026-11-01T09:00:00Z', 't811e-olga', '2026-11-01T09:00:00Z', 't811e-olga')`,
				[ORG, ids.ada],
			);
			await admin.query(
				`insert into employee_child
				   (id, organization_id, employee_id, first_name, last_name, date_of_birth, gender,
				    created_at, created_by, updated_at, updated_by)
				 values
				   ($1, $3, $4, 'Mia', 'King', '2018-04-01', 'female',
				    '2018-05-01T09:00:00Z', 't811e-olga', '2018-05-01T09:00:00Z', 't811e-olga'),
				   ($2, $3, $4, 'Leo', null, '2022-09-15', null,
				    '2022-10-01T09:00:00Z', 't811e-olga', '2023-01-05T09:00:00Z', 't811e-ada')`,
				[child.mia, child.leo, ORG, ids.ada],
			);
			await admin.query(
				`insert into personal_details_change_request
				   (organization_id, employee_id, part, status, original, proposed, valid_from, child_action,
				    child_id, reason, submitted_by, created_at, decided_at, decided_by, decision_reason,
				    self_approved)
				 values
				   ($1, $2, 'home_address', 'open',
				    '{"street":"Rue de la Paix 4","additionalLine":"c/o Dupont","postalCode":"75002","city":"Paris","country":"FR"}',
				    '{"street":"Hafenweg 9","additionalLine":null,"postalCode":"20457","city":"Hamburg","country":"DE"}',
				    '2027-02-01', null, null, 'Moving north t811e', 't811e-ada', '2026-11-13T08:00:00Z',
				    null, null, null, false),
				   ($1, $2, 'child', 'approved', null,
				    '{"firstName":"Leo","lastName":null,"dateOfBirth":"2022-09-15","gender":null}',
				    null, 'add', $5, null, 't811e-ada', '2026-11-14T08:00:00Z',
				    '2026-11-15T08:00:00Z', 't811e-olga', null, false),
				   ($1, $2, 'child', 'open',
				    '{"firstName":"Mia","lastName":"King","dateOfBirth":"2018-04-01","gender":"female"}',
				    '{"firstName":"Mia","lastName":"Lovelace","dateOfBirth":"2018-04-01","gender":"female"}',
				    null, 'correct', $3, null, 't811e-ada', '2026-11-16T08:00:00Z',
				    null, null, null, false),
				   ($1, $2, 'child', 'approved',
				    '{"firstName":"Noah","lastName":"King","dateOfBirth":"2020-02-02","gender":"male"}',
				    null, null, 'remove', $4, 'Recorded on the wrong employee t811e', 't811e-ada',
				    '2026-11-17T08:00:00Z', '2026-11-18T08:00:00Z', 't811e-olga', null, false)`,
				[ORG, ids.ada, child.mia, child.removed, child.leo],
			);
			await admin.query(
				`insert into employee_emergency_contact
				   (organization_id, employee_id, position, name, relationship, phone_number,
				    created_at, created_by, updated_at, updated_by)
				 values
				   ($1, $2, 2, 'Charles Babbage', 'friend', '+44 20 7946 0958',
				    '2026-03-01T09:00:00Z', 't811e-ada', '2026-03-01T09:00:00Z', 't811e-ada'),
				   ($1, $2, 1, 'William King', 'partner', '+49 30 1234567',
				    '2026-02-01T09:00:00Z', 't811e-ada', '2026-04-01T09:00:00Z', 't811e-olga')`,
				[ORG, ids.ada],
			);
			await admin.query(
				`insert into employee_private_phone_number
				   (organization_id, employee_id, phone_number, created_at, created_by, updated_at, updated_by)
				 values ($1, $2, '+49 170 1234567', '2026-02-01T09:00:00Z', 't811e-ada',
				   '2026-02-01T09:00:00Z', 't811e-ada')`,
				[ORG, ids.ada],
			);
			// What Ada's other organization keeps about her never shows here.
			await admin.query(
				`insert into employee_home_address (organization_id, employee_id, valid_from, postal_code, city, country)
				 values ($1, $2, '2021-01-01', '99999', 'Other Org City t811e', 'DE')`,
				[OTHER_ORG, ids.adaElsewhere],
			);
			await admin.query(
				`insert into employee_child (organization_id, employee_id, first_name, date_of_birth)
				 values ($1, $2, 'Other Org Child t811e', '2020-01-01')`,
				[OTHER_ORG, ids.adaElsewhere],
			);
			await admin.query(
				`insert into employee_emergency_contact (organization_id, employee_id, position, name, relationship, phone_number)
				 values ($1, $2, 1, 'Other Org Contact t811e', 'sister', '+49 89 000000')`,
				[OTHER_ORG, ids.adaElsewhere],
			);
			await admin.query(
				`insert into employee_private_phone_number (organization_id, employee_id, phone_number)
				 values ($1, $2, '+49 89 999999')`,
				[OTHER_ORG, ids.adaElsewhere],
			);
		});

		it("exports the home address history, ended and future entries included, in both exports", async () => {
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "home_addresses"), kind).toEqual([
					{
						valid_from: "2019-01-01",
						in_force: false,
						ended: false,
						street: "Lindenstraße 1",
						additional_line: null,
						postal_code: "10115",
						city: "Berlin",
						country: "DE",
						created_at: "2019-01-02T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2019-01-02T09:00:00Z",
						updated_by: "Olga Owner",
					},
					expect.objectContaining({
						valid_from: "2021-01-01",
						in_force: false,
						ended: true,
						street: null,
						postal_code: null,
						city: null,
						country: null,
					}),
					{
						valid_from: "2021-06-01",
						in_force: true,
						ended: false,
						street: "Rue de la Paix 4",
						additional_line: "c/o Dupont",
						postal_code: "75002",
						city: "Paris",
						country: "FR",
						created_at: "2021-05-20T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2021-05-21T09:00:00Z",
						updated_by: "Ada Lovelace",
					},
					expect.objectContaining({
						valid_from: "2099-01-01",
						in_force: false,
						ended: false,
						city: "Hamburg",
					}),
				]);
			}
		});

		it("exports the current children, oldest first, in both exports", async () => {
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "children"), kind).toEqual([
					{
						id: child.mia,
						first_name: "Mia",
						last_name: "King",
						date_of_birth: "2018-04-01",
						gender: "female",
						created_at: "2018-05-01T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2018-05-01T09:00:00Z",
						updated_by: "Olga Owner",
					},
					{
						id: child.leo,
						first_name: "Leo",
						last_name: null,
						date_of_birth: "2022-09-15",
						gender: null,
						created_at: "2022-10-01T09:00:00Z",
						created_by: "Olga Owner",
						updated_at: "2023-01-05T09:00:00Z",
						updated_by: "Ada Lovelace",
					},
				]);
			}
		});

		it("exports the home address and child requests next to the other personal details requests", async () => {
			const requests = (
				await admin.query<{ id: string; part: string; child_action: string | null }>(
					`select id, part, child_action from personal_details_change_request
					 where organization_id = $1 and employee_id = $2 and part in ('home_address', 'child')
					 order by created_at`,
					[ORG, ids.ada],
				)
			).rows;
			const [homeAddress, added, corrected, removed] = requests;

			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "home_address_change_requests"), kind).toEqual([
					{
						id: homeAddress?.id,
						status: "open",
						valid_from: "2027-02-01",
						original_street: "Rue de la Paix 4",
						original_additional_line: "c/o Dupont",
						original_postal_code: "75002",
						original_city: "Paris",
						original_country: "FR",
						requested_street: "Hafenweg 9",
						requested_additional_line: null,
						requested_postal_code: "20457",
						requested_city: "Hamburg",
						requested_country: "DE",
						reason: "Moving north t811e",
						created_at: "2026-11-13T08:00:00Z",
						decided_at: null,
						decided_by: null,
						decision_reason: null,
						self_approved: false,
						approval_workflow_id: null,
					},
				]);
				expect(table(collected, "child_change_requests"), kind).toEqual([
					{
						id: added?.id,
						status: "approved",
						action: "add",
						child_id: child.leo,
						original_first_name: null,
						original_last_name: null,
						original_date_of_birth: null,
						original_gender: null,
						requested_first_name: "Leo",
						requested_last_name: null,
						requested_date_of_birth: "2022-09-15",
						requested_gender: null,
						reason: null,
						created_at: "2026-11-14T08:00:00Z",
						decided_at: "2026-11-15T08:00:00Z",
						decided_by: "Olga Owner",
						decision_reason: null,
						self_approved: false,
						approval_workflow_id: null,
					},
					expect.objectContaining({
						id: corrected?.id,
						status: "open",
						action: "correct",
						child_id: child.mia,
						original_last_name: "King",
						requested_first_name: "Mia",
						requested_last_name: "Lovelace",
					}),
					// A removed child stays readable through what its request captured.
					expect.objectContaining({
						id: removed?.id,
						status: "approved",
						action: "remove",
						child_id: child.removed,
						original_first_name: "Noah",
						original_date_of_birth: "2020-02-02",
						original_gender: "male",
						requested_first_name: null,
						requested_date_of_birth: null,
						reason: "Recorded on the wrong employee t811e",
					}),
				]);
				// The dated parts' request tables keep only their own part.
				for (const key of ["bank_account_change_requests", "health_insurance_change_requests"]) {
					expect(
						table(collected, key).map((row) => row.id),
						`${kind} ${key}`,
					).not.toContain(homeAddress?.id);
				}
			}
		});

		it("exports the emergency contacts in the employee's order and the private phone number, in both exports", async () => {
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, scopeOf(kind));
				expect(table(collected, "emergency_contacts"), kind).toEqual([
					{
						position: 1,
						name: "William King",
						relationship: "partner",
						phone_number: "+49 30 1234567",
						created_at: "2026-02-01T09:00:00Z",
						created_by: "Ada Lovelace",
						updated_at: "2026-04-01T09:00:00Z",
						updated_by: "Olga Owner",
					},
					{
						position: 2,
						name: "Charles Babbage",
						relationship: "friend",
						phone_number: "+44 20 7946 0958",
						created_at: "2026-03-01T09:00:00Z",
						created_by: "Ada Lovelace",
						updated_at: "2026-03-01T09:00:00Z",
						updated_by: "Ada Lovelace",
					},
				]);
				const phone = collected.parts.find((part) => part.key === "private_phone_number");
				expect(phone, kind).toEqual({
					kind: "record",
					key: "private_phone_number",
					record: {
						phone_number: "+49 170 1234567",
						created_at: "2026-02-01T09:00:00Z",
						created_by: "Ada Lovelace",
						updated_at: "2026-02-01T09:00:00Z",
						updated_by: "Ada Lovelace",
					},
				});
			}
		});

		it("still exports the children an External Contractor keeps hidden, and their child requests", async () => {
			// Kim (an External Contractor, seeded above) had a child recorded while an employee.
			await admin.query(
				`insert into employee_child (id, organization_id, employee_id, first_name, date_of_birth)
				 values ($1, $2, $3, 'Kim Junior t811e', '2015-07-07')`,
				[child.kims, ORG, ids.kim],
			);
			await admin.query(
				`insert into personal_details_change_request
				   (organization_id, employee_id, part, original, proposed, child_action, child_id, submitted_by)
				 values ($1, $2, 'child',
				   '{"firstName":"Kim Junior t811e","lastName":null,"dateOfBirth":"2015-07-07","gender":null}',
				   '{"firstName":"Kim Junior t811e","lastName":"Contractor","dateOfBirth":"2015-07-07","gender":null}',
				   'correct', $3, 't811e-kim')`,
				[ORG, ids.kim, child.kims],
			);
			for (const kind of ["employee", "admin"] as const) {
				const collected = await employmentCollector.collect(db, {
					organizationId: ORG,
					employeeId: ids.kim,
					userId: "t811e-kim",
					kind,
				});
				expect(table(collected, "children"), kind).toEqual([
					expect.objectContaining({
						id: child.kims,
						first_name: "Kim Junior t811e",
						date_of_birth: "2015-07-07",
					}),
				]);
				expect(table(collected, "child_change_requests"), kind).toEqual([
					expect.objectContaining({
						status: "open",
						action: "correct",
						child_id: child.kims,
						requested_last_name: "Contractor",
					}),
				]);
			}
		});

		it("has no rows for an employee without them, and none of another organization's", async () => {
			const olga = await employmentCollector.collect(db, {
				organizationId: ORG,
				employeeId: ids.olga,
				userId: "t811e-olga",
				kind: "admin",
			});
			for (const key of [
				"home_addresses",
				"children",
				"home_address_change_requests",
				"child_change_requests",
				"emergency_contacts",
			]) {
				expect(table(olga, key), key).toEqual([]);
			}
			expect(olga.parts.find((part) => part.key === "private_phone_number")).toEqual({
				kind: "record",
				key: "private_phone_number",
				record: null,
			});

			const text = JSON.stringify(await employmentCollector.collect(db, scopeOf("admin")));
			for (const leaked of [
				"Other Org City t811e",
				"Other Org Child t811e",
				"Other Org Contact t811e",
				"+49 89 999999",
			]) {
				expect(text, leaked).not.toContain(leaked);
			}
		});
	});

	it("exports the maternity protection records, voided ones included, in both exports (#2115)", async () => {
		await admin.query(
			`insert into employee_maternity_protection
			   (organization_id, employee_id, record_kind, work_ban_kind, starts_on, ends_on,
			    created_at, created_by, voided_at, voided_by)
			 values
			   ($1, $2, 'work_ban', 'mandatory', '2027-03-10', '2027-05-05',
			    '2027-01-02T09:00:00Z', 't811e-olga', '2027-01-03T09:00:00Z', 't811e-olga'),
			   ($1, $2, 'work_ban', 'mandatory', '2027-03-12', '2027-05-07',
			    '2027-01-03T09:00:00Z', 't811e-olga', null, null),
			   ($1, $2, 'limits_period', null, '2027-05-06', '2027-12-31',
			    '2027-01-04T09:00:00Z', 't811e-olga', null, null),
			   ($3, $4, 'work_ban', 'mandatory', '2029-03-12', '2029-05-07',
			    '2027-01-03T09:00:00Z', 't811e-olga', null, null)`,
			[ORG, ids.ada, OTHER_ORG, ids.adaElsewhere],
		);
		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			expect(table(collected, "maternity_protection_records"), kind).toEqual([
				{
					record_kind: "work_ban",
					work_ban_kind: "mandatory",
					starts_on: "2027-03-10",
					ends_on: "2027-05-05",
					created_at: "2027-01-02T09:00:00Z",
					created_by: "Olga Owner",
					voided_at: "2027-01-03T09:00:00Z",
					voided_by: "Olga Owner",
				},
				{
					record_kind: "work_ban",
					work_ban_kind: "mandatory",
					starts_on: "2027-03-12",
					ends_on: "2027-05-07",
					created_at: "2027-01-03T09:00:00Z",
					created_by: "Olga Owner",
					voided_at: null,
					voided_by: null,
				},
				{
					record_kind: "limits_period",
					work_ban_kind: null,
					starts_on: "2027-05-06",
					ends_on: "2027-12-31",
					created_at: "2027-01-04T09:00:00Z",
					created_by: "Olga Owner",
					voided_at: null,
					voided_by: null,
				},
			]);
		}
	});

	it("exports the willingness declarations and revocations in both exports (#2116)", async () => {
		await admin.query(
			`with record as (
			   insert into employee_maternity_protection
			     (organization_id, employee_id, record_kind, work_ban_kind, starts_on, ends_on,
			      created_at, created_by)
			   values ($1, $2, 'work_ban', 'waivable', '2027-06-01', '2027-07-12',
			           '2027-05-01T09:00:00Z', 't811e-olga')
			   returning id)
			 insert into employee_maternity_willingness_event
			   (organization_id, employee_id, protection_record_id, event_kind, provenance,
			    effective_at, recorded_at, recorded_by)
			 select $1, $2::uuid, id, event.kind, 'org_admin_attestation', event.effective_at::timestamptz,
			        '2027-05-03T09:00:00Z', 't811e-olga'
			 from record, (values (1, 'declaration', '2027-05-02T09:00:00Z'),
			                      (2, 'revocation', '2027-06-10T09:00:00Z'))
			   as event (position, kind, effective_at)
			 order by event.position`,
			[ORG, ids.ada],
		);
		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			const common = {
				period_starts_on: "2027-06-01",
				period_ends_on: "2027-07-12",
				provenance: "org_admin_attestation",
				recorded_at: "2027-05-03T09:00:00Z",
				recorded_by: "Olga Owner",
			};
			expect(table(collected, "maternity_willingness_events"), kind).toEqual([
				{ ...common, event_kind: "declaration", effective_at: "2027-05-02T09:00:00Z" },
				{ ...common, event_kind: "revocation", effective_at: "2027-06-10T09:00:00Z" },
			]);
		}
	});

	it("exports the evening exceptions and what ended them in both exports (#2119)", async () => {
		await admin.query(
			`insert into contract_review_acknowledgement
			   (organization_id, employee_id, review_kind, dedupe_key, acknowledged_by, acknowledged_at,
			    note, finding_kind, subject_key, input_fingerprint, metadata)
			 select org, employee_id::uuid, kind, 't2119-' || org || kind, 't811e-olga',
			        '2027-02-21T09:00:00Z', 'conditions_confirmed', 'muschg_evening_work', 'shift:a', 'v1:f',
			        '{"willingness":true,"medicalClearance":true,"loneWorkRiskRuledOut":true,
			          "applicationReceivedOn":"2027-02-20","workDay":"2027-03-04"}'::jsonb
			 from (values ($1, $2, 'maternity_evening_exception'), ($1, $2, 'jarbschg_sector_exception'),
			              ($3, $4, 'maternity_evening_exception')) as row (org, employee_id, kind)`,
			[ORG, ids.ada, OTHER_ORG, ids.adaElsewhere],
		);
		await admin.query(
			`insert into employee_maternity_evening_ending
			   (organization_id, employee_id, ending_kind, created_by, created_at, voided_at, voided_by)
			 values ($1, $2, 'refusal', 't811e-olga', '2027-02-22T09:00:00Z', null, null),
			        ($1, $2, 'provisional_prohibition', 't811e-olga', '2027-02-23T09:00:00Z',
			         '2027-02-24T09:00:00Z', 't811e-olga'),
			        ($3, $4, 'refusal', 't811e-olga', '2027-02-25T09:00:00Z', null, null)`,
			[ORG, ids.ada, OTHER_ORG, ids.adaElsewhere],
		);
		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			expect(table(collected, "maternity_evening_exceptions"), kind).toEqual([
				{
					work_day: "2027-03-04",
					willingness: true,
					medical_clearance: true,
					lone_work_risk_ruled_out: true,
					application_received_on: "2027-02-20",
					acknowledged_at: "2027-02-21T09:00:00Z",
					acknowledged_by: "Olga Owner",
				},
			]);
			expect(table(collected, "maternity_evening_exception_endings"), kind).toEqual([
				{
					ending_kind: "refusal",
					recorded_at: "2027-02-22T09:00:00Z",
					recorded_by: "Olga Owner",
					withdrawn_at: null,
					withdrawn_by: null,
				},
				{
					ending_kind: "provisional_prohibition",
					recorded_at: "2027-02-23T09:00:00Z",
					recorded_by: "Olga Owner",
					withdrawn_at: "2027-02-24T09:00:00Z",
					withdrawn_by: "Olga Owner",
				},
			]);
		}
	});

	it("exports the authorizations, voided ones included, in both exports (#2121)", async () => {
		await admin.query(
			`insert into employee_maternity_authorization
			   (organization_id, employee_id, covers_overtime, covers_night_work, authority, decided_on,
			    valid_from, valid_until, created_by, created_at, voided_at, voided_by)
			 values ($1, $2, true, false, 'Bezirksregierung', '2027-02-20', '2027-03-01', '2027-03-31',
			         't811e-olga', '2027-02-21T09:00:00Z', '2027-02-22T09:00:00Z', 't811e-olga'),
			        ($3, $4, true, true, 'Elsewhere', '2027-02-20', '2027-03-01', '2027-03-31',
			         't811e-olga', '2027-02-21T09:00:00Z', null, null)`,
			[ORG, ids.ada, OTHER_ORG, ids.adaElsewhere],
		);
		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			expect(table(collected, "maternity_authorizations"), kind).toEqual([
				{
					covers_overtime: true,
					covers_night_work: false,
					authority: "Bezirksregierung",
					decided_on: "2027-02-20",
					valid_from: "2027-03-01",
					valid_until: "2027-03-31",
					created_at: "2027-02-21T09:00:00Z",
					created_by: "Olga Owner",
					voided_at: "2027-02-22T09:00:00Z",
					voided_by: "Olga Owner",
				},
			]);
		}
	});

	it("exports the Sunday and public-holiday exceptions in both exports (#2120)", async () => {
		await admin.query(
			`insert into contract_review_acknowledgement
			   (organization_id, employee_id, review_kind, dedupe_key, acknowledged_by, acknowledged_at,
			    note, finding_kind, subject_key, input_fingerprint, metadata)
			 select org, employee_id::uuid, kind, 't2120-' || org || kind, 't811e-olga',
			        '2027-02-21T09:00:00Z', 'conditions_confirmed', 'muschg_sunday_holiday_work', 'shift:a',
			        'v1:f',
			        '{"willingness":true,"loneWorkRiskRuledOut":true,"arbzgGround":"abs_1_nr_3",
			          "workDay":"2027-03-07"}'::jsonb
			 from (values ($1, $2, 'maternity_sunday_holiday_exception'),
			              ($1, $2, 'jarbschg_sector_exception'),
			              ($3, $4, 'maternity_sunday_holiday_exception')) as row (org, employee_id, kind)`,
			[ORG, ids.ada, OTHER_ORG, ids.adaElsewhere],
		);
		for (const kind of ["employee", "admin"] as const) {
			const collected = await employmentCollector.collect(db, scopeOf(kind));
			expect(table(collected, "maternity_sunday_holiday_exceptions"), kind).toEqual([
				{
					work_day: "2027-03-07",
					willingness: true,
					lone_work_risk_ruled_out: true,
					arbzg_ground: "abs_1_nr_3",
					acknowledged_at: "2027-02-21T09:00:00Z",
					acknowledged_by: "Olga Owner",
				},
			]);
		}
	});
});
