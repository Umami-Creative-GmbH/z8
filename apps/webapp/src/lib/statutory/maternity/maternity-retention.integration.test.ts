/**
 * #2122: an employee's maternity data is erased when its retention expires (real PostgreSQL), two years
 * after the later of the last record's end date and the last substantive change, and not before. The
 * rows are seeded with their times in the past, at the clock the job reads: the guard of the
 * acknowledgements also asks the database's own clock.
 */
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import type { PoolClient } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";

const clock = vi.hoisted(() => ({ now: null as string | null, output: [] as unknown[] }));

vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () =>
				clock.now ? original.parseInstant(clock.now) : original.systemClock.nowInstant(),
		}),
	};
});
vi.mock("@/lib/logger", () => {
	const write = (...args: unknown[]) => clock.output.push(...args);
	const logger = { error: write, warn: write, info: write, debug: write, child: () => logger };
	return { logger, createLogger: () => logger };
});

const { statutoryAcknowledgementKindDomains } = await import("../acknowledgement-kinds");
const { runMaternityRetentionJob } = await import("@/lib/jobs/maternity-retention");
const { listMaternityAuthorizations } = await import("./authorization-records");
const { listEveningEndings } = await import("./evening-exception-endings");
const { maternityScheduleContributor } = await import("./maternity-contributor");
const { lockProtectionRecordsForWrite } = await import("./protection-lock");
const {
	listMaternityProtectionRecords,
	loadActiveProtection,
	readMaternityProtectionRecordsForExport,
	recordMaternityLimitsPeriod,
	recordMaternityWorkBan,
	voidMaternityProtectionRecord,
} = await import("./protection-records");
const { recordOwnWillingness } = await import("./willingness-events");
const { recordEveningEnding, withdrawEveningEnding } = await import("./evening-exception-endings");
const { recordMaternityAuthorization, voidMaternityAuthorization } =
	await import("./authorization-records");

/** The last record ends on 10 May 2021; its two years end with 10 May 2023, in Berlin. */
const ENDS_ON = "2021-05-10";
const LAST_KEPT = "2023-05-10T21:59:59.999Z";
const EXPIRED = "2023-05-10T22:00:00Z";
const RECORDED_AT = "2021-01-04T09:00:00Z";
const MATERNITY_KINDS = Object.entries(statutoryAcknowledgementKindDomains).flatMap(
	([kind, domain]) => (domain === "maternity_protection" ? [kind] : []),
);

describe("maternity retention (#2122)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2122");
	let org: FixtureOrganization;
	let employee: FixtureEmployee;
	let orgAdmin: FixtureEmployee;

	beforeEach(async () => {
		clock.now = EXPIRED;
		clock.output = [];
		await fx.cleanup();
		org = await fx.organization("a");
		employee = await fx.employee(org, "employee");
		orgAdmin = await fx.employee(org, "admin", { role: "admin" });
	});
	afterEach(async () => {
		await admin.query(`drop function if exists t2122_refuse() cascade`);
	});
	afterAll(fx.cleanup);

	const own = (who: FixtureEmployee) => ({
		organizationId: who.organizationId,
		employeeId: who.employeeId,
	});

	async function insert(table: string, values: Record<string, unknown>): Promise<string> {
		const columns = Object.keys(values);
		const { rows } = await admin.query<{ id: string }>(
			`insert into ${table} (${columns.join(", ")})
			 values (${columns.map((_, index) => `$${index + 1}`).join(", ")}) returning id`,
			Object.values(values),
		);
		return rows[0].id;
	}
	const scoped = (who: FixtureEmployee) => ({
		organization_id: who.organizationId,
		employee_id: who.employeeId,
	});
	const seed = {
		record: (who: FixtureEmployee, values: Record<string, unknown> = {}) =>
			insert("employee_maternity_protection", {
				...scoped(who),
				record_kind: "work_ban",
				work_ban_kind: "waivable",
				starts_on: "2021-04-01",
				ends_on: ENDS_ON,
				created_by: orgAdmin.userId,
				created_at: RECORDED_AT,
				...values,
			}),
		limits: (who: FixtureEmployee, values: Record<string, unknown> = {}) =>
			seed.record(who, {
				record_kind: "limits_period",
				work_ban_kind: null,
				starts_on: "2021-01-01",
				...values,
			}),
		event: (who: FixtureEmployee, recordId: string, at = RECORDED_AT) =>
			insert("employee_maternity_willingness_event", {
				...scoped(who),
				protection_record_id: recordId,
				event_kind: "declaration",
				provenance: "employee_declaration",
				effective_at: at,
				recorded_at: at,
				recorded_by: who.userId,
			}),
		acknowledgement: (who: FixtureEmployee, kind: string, at = RECORDED_AT) =>
			insert("contract_review_acknowledgement", {
				...scoped(who),
				review_kind: kind,
				dedupe_key: `t2122:${randomUUID()}`,
				acknowledged_by: orgAdmin.userId,
				acknowledged_at: at,
				note: "conditions_confirmed",
				finding_kind: "finding",
				subject_key: `shift:${randomUUID()}`,
				input_fingerprint: randomUUID(),
			}),
		ending: (who: FixtureEmployee, values: Record<string, unknown> = {}) =>
			insert("employee_maternity_evening_ending", {
				...scoped(who),
				ending_kind: "refusal",
				created_by: orgAdmin.userId,
				created_at: RECORDED_AT,
				...values,
			}),
		authorization: (who: FixtureEmployee, values: Record<string, unknown> = {}) =>
			insert("employee_maternity_authorization", {
				...scoped(who),
				covers_overtime: true,
				covers_night_work: false,
				authority: "Bezirksregierung Teststadt",
				decided_on: "2021-01-04",
				valid_from: "2021-01-04",
				valid_until: "2021-12-31",
				created_by: orgAdmin.userId,
				created_at: RECORDED_AT,
				...values,
			}),
	};

	/** One of everything, recorded before the last record's end. */
	async function seedAll(who: FixtureEmployee) {
		const record = await seed.record(who);
		await seed.limits(who);
		const event = await seed.event(who, record);
		for (const kind of MATERNITY_KINDS) await seed.acknowledgement(who, kind);
		const ending = await seed.ending(who);
		const authorization = await seed.authorization(who);
		return { record, event, ending, authorization };
	}

	const TABLES = [
		"employee_maternity_protection",
		"employee_maternity_willingness_event",
		"contract_review_acknowledgement",
		"employee_maternity_evening_ending",
		"employee_maternity_authorization",
	];
	async function held(who: FixtureEmployee): Promise<number[]> {
		const counts: number[] = [];
		for (const table of TABLES) {
			const { rows } = await admin.query<{ count: number }>(
				`select count(*)::int as count from ${table}
				 where organization_id = $1 and employee_id = $2`,
				[who.organizationId, who.employeeId],
			);
			counts.push(rows[0].count);
		}
		return counts;
	}
	const ALL = [2, 1, MATERNITY_KINDS.length, 1, 1];
	const NONE = [0, 0, 0, 0, 0];

	const runAt = async (now: string) => {
		clock.now = now;
		return runMaternityRetentionJob();
	};

	it("erases all of it at expiry, and nothing immediately before", async () => {
		await seedAll(employee);

		expect(await runAt(LAST_KEPT)).toMatchObject({ erasedCount: 0, errors: [] });
		expect(await held(employee)).toEqual(ALL);

		expect(await runAt(EXPIRED)).toMatchObject({ erasedCount: 1, errors: [] });
		expect(await held(employee)).toEqual(NONE);

		// Nothing is left to do.
		expect(await runAt(EXPIRED)).toEqual({ organizationsChecked: 0, erasedCount: 0, errors: [] });
	});

	it("judges each organization by its own calendar, and each employee alone", async () => {
		const peer = await fx.employee(org, "peer");
		const west = await fx.organization("b", "America/New_York");
		// The same person, employed in both organizations.
		const elsewhere = await fx.employee(west, "employee");
		await seedAll(employee);
		await seedAll(peer);
		await seed.record(peer, { ends_on: "2021-05-11" });
		await seedAll(elsewhere);

		expect(await runAt(EXPIRED)).toMatchObject({ organizationsChecked: 2, erasedCount: 1 });
		expect(await held(employee)).toEqual(NONE);
		expect(await held(peer)).toEqual([3, ...ALL.slice(1)]);
		expect(await held(elsewhere)).toEqual(ALL);

		expect(await runAt("2023-05-11T03:59:59Z")).toMatchObject({ erasedCount: 0 });
		expect(await runAt("2023-05-11T04:00:00Z")).toMatchObject({ erasedCount: 1 });
		expect(await held(elsewhere)).toEqual(NONE);
		expect(await held(peer)).toEqual([3, ...ALL.slice(1)]);
	});

	it("keeps 29 February's records until the end of 28 February", async () => {
		await seed.record(employee, {
			starts_on: "2020-02-01",
			ends_on: "2020-02-29",
			created_at: "2020-02-01T09:00:00Z",
		});
		expect(await runAt("2022-02-28T22:59:59Z")).toMatchObject({ erasedCount: 0 });
		expect(await runAt("2022-02-28T23:00:00Z")).toMatchObject({ erasedCount: 1 });
	});

	// Each is made on 1 July 2021 in Berlin: kept until the end of 1 July 2023.
	const CHANGED_AT = "2021-06-30T22:30:00Z";
	const CHANGE_KEPT = "2023-07-01T21:59:59Z";
	const CHANGE_EXPIRED = "2023-07-01T22:00:00Z";
	it.each<[string, (ids: Awaited<ReturnType<typeof seedAll>>) => Promise<unknown>]>([
		["a record", () => seed.record(employee, { created_at: CHANGED_AT, ends_on: "2021-04-02" })],
		[
			"a voided record",
			({ record }) =>
				admin.query(
					`update employee_maternity_protection set voided_at = $2, voided_by = $3 where id = $1`,
					[record, CHANGED_AT, orgAdmin.userId],
				),
		],
		["a declaration", ({ record }) => seed.event(employee, record, CHANGED_AT)],
		...MATERNITY_KINDS.map(
			(kind) =>
				[`a ${kind}`, () => seed.acknowledgement(employee, kind, CHANGED_AT)] as [
					string,
					() => Promise<unknown>,
				],
		),
		["an ending", () => seed.ending(employee, { created_at: CHANGED_AT })],
		[
			"an ending's withdrawal",
			({ ending }) =>
				admin.query(
					`update employee_maternity_evening_ending set voided_at = $2, voided_by = $3 where id = $1`,
					[ending, CHANGED_AT, orgAdmin.userId],
				),
		],
		["an authorization", () => seed.authorization(employee, { created_at: CHANGED_AT })],
		[
			"a voided authorization",
			({ authorization }) =>
				admin.query(
					`update employee_maternity_authorization set voided_at = $2, voided_by = $3 where id = $1`,
					[authorization, CHANGED_AT, orgAdmin.userId],
				),
		],
	])("keeps everything two years from a later change: %s", async (_, change) => {
		await change(await seedAll(employee));

		expect(await runAt(CHANGE_KEPT)).toMatchObject({ erasedCount: 0 });
		expect(await runAt(CHANGE_EXPIRED)).toMatchObject({ erasedCount: 1 });
		expect(await held(employee)).toEqual(NONE);
	});

	it("is extended by what the stores write, at the time they write it", async () => {
		const scope = { ...own(employee), actorUserId: orgAdmin.userId };
		const hers = { ...own(employee), actorUserId: employee.userId };
		await seed.limits(employee);
		const authorization = {
			...scope,
			coversOvertime: true,
			coversNightWork: false,
			authority: "Bezirksregierung Teststadt",
			decidedOn: "2021-05-02",
			validFrom: "2021-05-02",
			validUntil: "2021-05-09",
		};
		const recordId = await seed.record(employee, {
			starts_on: "2021-04-01",
			ends_on: "2021-05-10",
		});

		clock.now = "2021-05-03T10:00:00Z";
		await recordOwnWillingness(db, { ...hers, recordId, eventKind: "declaration" });
		clock.now = "2021-06-01T10:00:00Z";
		const ending = await recordEveningEnding(db, { ...scope, endingKind: "refusal" });
		expect(await runAt("2023-06-01T21:59:59Z")).toMatchObject({ erasedCount: 0 });
		clock.now = "2021-06-02T10:00:00Z";
		await withdrawEveningEnding(db, { ...scope, endingId: ending.id });
		expect(await runAt("2023-06-02T21:59:59Z")).toMatchObject({ erasedCount: 0 });
		clock.now = "2021-06-03T10:00:00Z";
		const { id } = await recordMaternityAuthorization(db, authorization);
		expect(await runAt("2023-06-03T21:59:59Z")).toMatchObject({ erasedCount: 0 });
		clock.now = "2021-06-04T10:00:00Z";
		await voidMaternityAuthorization(db, { ...scope, authorizationId: id });
		expect(await runAt("2023-06-04T21:59:59Z")).toMatchObject({ erasedCount: 0 });
		expect(await runAt("2023-06-04T22:00:00Z")).toMatchObject({ erasedCount: 1 });
		expect(await held(employee)).toEqual(NONE);
	});

	it("is not extended by reads and recomputation", async () => {
		const { record } = await seedAll(employee);
		clock.now = LAST_KEPT;
		await listMaternityProtectionRecords(db, own(employee));
		await listMaternityAuthorizations(db, own(employee));
		await listEveningEndings(db, own(employee));
		await readMaternityProtectionRecordsForExport(db, own(employee));
		await loadActiveProtection(db, {
			organizationId: org.id,
			employeeIds: [employee.employeeId],
		});
		const { loadOrganizationStatutoryPreferences } = await import("../preferences");
		const { systemClock } = await import("@/lib/datetime/temporal-core");
		await maternityScheduleContributor.evaluate({
			organizationId: org.id,
			timezone: org.timezone,
			now: systemClock.nowInstant(),
			employeeIds: [employee.employeeId],
			window: { start: "2021-04-01", endExclusive: "2021-05-11" },
			db,
			proposedShifts: [],
			replacesShiftId: null,
			preferences: await loadOrganizationStatutoryPreferences(db, org.id),
		});
		// A refused write changes nothing either.
		await expect(
			recordOwnWillingness(db, {
				...own(employee),
				actorUserId: employee.userId,
				recordId: record,
				eventKind: "declaration",
			}),
		).rejects.toThrow();

		expect(await runAt(EXPIRED)).toMatchObject({ erasedCount: 1 });
	});

	it("counts no end date of a voided record, only its void", async () => {
		// Entered by mistake with a far end, voided the next day.
		await seed.record(employee, {
			starts_on: "2031-01-01",
			ends_on: "2031-12-31",
			voided_at: "2021-01-05T09:00:00Z",
			voided_by: orgAdmin.userId,
		});
		expect(await runAt("2023-01-05T22:59:59Z")).toMatchObject({ erasedCount: 0 });
		expect(await runAt("2023-01-05T23:00:00Z")).toMatchObject({ erasedCount: 1 });
		expect(await held(employee)).toEqual(NONE);
	});

	it("keeps everything while a record in force has a later end, however old the rest is", async () => {
		await seedAll(employee);
		await seed.limits(employee, { starts_on: "2026-01-01", ends_on: "2027-06-30" });
		expect(await runAt("2029-06-30T21:59:59Z")).toMatchObject({ erasedCount: 0 });
		expect(await held(employee)).toEqual([3, ...ALL.slice(1)]);
	});

	it("does not keep them for the validity of an authorization alone", async () => {
		// Valid beyond the protection, on whose days alone it can apply.
		await seedAll(employee);
		await seed.authorization(employee, { valid_until: "2022-12-31" });
		expect(await runAt(EXPIRED)).toMatchObject({ erasedCount: 1 });
	});

	it("leaves the employee's other acknowledgements", async () => {
		await seedAll(employee);
		await seed.acknowledgement(employee, "jarbschg_sector_exception");
		await runAt(EXPIRED);
		const { rows } = await admin.query(
			`select review_kind from contract_review_acknowledgement where employee_id = $1`,
			[employee.employeeId],
		);
		expect(rows).toEqual([{ review_kind: "jarbschg_sector_exception" }]);
	});

	it("goes on past an employee it cannot erase, keeps her data whole and names no value", async () => {
		const peer = await fx.employee(org, "peer");
		await seedAll(employee);
		await seedAll(peer);
		await admin.query(`
			create function t2122_refuse() returns trigger language plpgsql as $$
			begin
				if old.employee_id = '${employee.employeeId}' then
					raise exception 'refused %', old using errcode = 'P2122';
				end if;
				return old;
			end $$;
			create trigger t2122_refuse before delete on employee_maternity_protection
				for each row execute function t2122_refuse();
		`);

		const result = await runAt(EXPIRED);
		expect(result).toEqual({
			organizationsChecked: 1,
			erasedCount: 1,
			errors: [{ organizationId: org.id, error: "Maternity retention failed", failedCount: 1 }],
		});
		expect(await held(peer)).toEqual(NONE);
		expect(await held(employee)).toEqual(ALL);
		const told = inspect([clock.output, result], { depth: 12 });
		expect(told).toContain("P2122");
		for (const value of [employee.employeeId, employee.userId, ENDS_ON, "refused", "waivable"]) {
			expect(told).not.toContain(value);
		}

		// The next run takes up what is left.
		await admin.query(`drop function t2122_refuse() cascade`);
		expect(await runAt(EXPIRED)).toMatchObject({ erasedCount: 1, errors: [] });
		expect(await held(employee)).toEqual(NONE);
	});

	it.each([
		["end date", { ends_on: "infinity" }],
		["time", { created_at: "infinity" }],
	])("goes on past an employee with an unreadable %s and keeps her data", async (_, values) => {
		const peer = await fx.employee(org, "peer");
		await seedAll(employee);
		await seedAll(peer);
		await seed.limits(employee, values);

		expect(await runAt(EXPIRED)).toEqual({
			organizationsChecked: 1,
			erasedCount: 1,
			errors: [{ organizationId: org.id, error: "Maternity retention failed", failedCount: 1 }],
		});
		expect(await held(peer)).toEqual(NONE);
		expect(await held(employee)).toEqual([3, ...ALL.slice(1)]);
	});

	/** Runs the job while `gate` holds the organization's row, until the erasure waits for it. */
	async function whileOrganizationIsChanged(
		change: (gate: PoolClient) => Promise<unknown>,
		meanwhile: () => Promise<unknown> = async () => {},
	) {
		const gate = await admin.connect();
		try {
			await gate.query("begin");
			await gate.query(`select 1 from organization where id = $1 for no key update`, [org.id]);
			await change(gate);
			const running = runAt(EXPIRED);
			await vi.waitFor(
				async () => {
					const { rows } = await admin.query(
						`select 1 from pg_locks where not granted and locktype in ('transactionid', 'tuple')`,
					);
					expect(rows.length).toBeGreaterThan(0);
				},
				{ timeout: 15_000 },
			);
			await meanwhile();
			await gate.query("commit");
			return await running;
		} finally {
			gate.release(true);
		}
	}

	it("judges again under the lock, so a change being written meanwhile keeps the data", async () => {
		await seedAll(employee);
		const result = await whileOrganizationIsChanged(
			async () => {},
			// A record write does not wait for who changes the organization.
			() =>
				db.transaction(async (tx) => {
					await lockProtectionRecordsForWrite(tx, own(employee));
					await tx.execute(
						`insert into employee_maternity_evening_ending
							(organization_id, employee_id, ending_kind, created_by, created_at)
						 values ('${org.id}', '${employee.employeeId}', 'refusal', '${orgAdmin.userId}', '2023-05-10T21:00:00Z')`,
					);
				}),
		);
		expect(result).toMatchObject({ erasedCount: 0, errors: [] });
		expect(await held(employee)).toEqual([2, 1, MATERNITY_KINDS.length, 2, 1]);
	});

	it("judges by the timezone an organization is being given meanwhile", async () => {
		await seedAll(employee);
		const result = await whileOrganizationIsChanged((gate) =>
			gate.query(`update organization set timezone = 'America/New_York' where id = $1`, [org.id]),
		);
		expect(result).toMatchObject({ erasedCount: 0, errors: [] });
		expect(await held(employee)).toEqual(ALL);
	});

	it("gives way to who holds the employee, rather than keep the organization's row from them", async () => {
		await seedAll(employee);
		const gate = await admin.connect();
		try {
			await gate.query("begin");
			await gate.query(`select 1 from employee where id = $1 for update`, [employee.employeeId]);
			expect(await runAt(EXPIRED)).toMatchObject({
				erasedCount: 0,
				errors: [{ organizationId: org.id, failedCount: 1 }],
			});
			await gate.query(`select 1 from organization where id = $1 for no key update nowait`, [
				org.id,
			]);
			await gate.query("commit");
		} finally {
			gate.release(true);
		}
		expect(await held(employee)).toEqual(ALL);
		expect(await runAt(EXPIRED)).toMatchObject({ erasedCount: 1, errors: [] });
	});

	it("lets a write wait for the erasure, which then finds nothing to change", async () => {
		const { record } = await seedAll(employee);
		const { eraseExpiredMaternityProtection } = await import("./retention");
		// Stops the erasure at its last statement, its lock held.
		const gate: PoolClient = await admin.connect();
		try {
			await gate.query("begin");
			await gate.query(`select 1 from employee_maternity_protection where id = $1 for update`, [
				record,
			]);
			const erasing = eraseExpiredMaternityProtection(db, { organizationId: org.id });
			await vi.waitFor(
				async () => {
					const { rows } = await admin.query(
						`select 1 from pg_locks where not granted and locktype in ('transactionid', 'tuple')`,
					);
					expect(rows.length).toBeGreaterThan(0);
				},
				{ timeout: 15_000 },
			);
			const voiding = voidMaternityProtectionRecord(db, {
				...own(employee),
				recordId: record,
				actorUserId: orgAdmin.userId,
			}).then(
				() => "voided",
				(error: Error) => error.message,
			);
			await gate.query("commit");
			expect(await erasing).toEqual({ erasedCount: 1, failedCount: 0 });
			expect(await voiding).toBe("Record not found");
		} finally {
			gate.release(true);
		}
		expect(await held(employee)).toEqual(NONE);
	});

	it("keeps audit entries of event type, actor, time and opaque record id only", async () => {
		clock.now = "2021-05-01T09:00:00Z";
		const scope = { ...own(employee), actorUserId: orgAdmin.userId };
		const period = { ...scope, startsOn: "2021-05-01", endsOn: ENDS_ON };
		const ban = await recordMaternityWorkBan(db, { ...period, banKind: "waivable" });
		await recordMaternityLimitsPeriod(db, period);
		const declaration = await recordOwnWillingness(db, {
			...own(employee),
			actorUserId: employee.userId,
			recordId: ban.id,
			eventKind: "declaration",
		});
		const ending = await recordEveningEnding(db, { ...scope, endingKind: "refusal" });
		await withdrawEveningEnding(db, { ...scope, endingId: ending.id });
		const authorization = await recordMaternityAuthorization(db, {
			...scope,
			coversOvertime: false,
			coversNightWork: true,
			authority: "Bezirksregierung Teststadt",
			decidedOn: "2021-04-30",
			validFrom: "2021-05-01",
			validUntil: "2021-05-09",
		});
		await voidMaternityAuthorization(db, { ...scope, authorizationId: authorization.id });
		await voidMaternityProtectionRecord(db, { ...scope, recordId: ban.id });
		// The records' own times are the database's; put them where the clock was.
		await admin.query(
			`update employee_maternity_protection set created_at = $2, voided_at = case when voided_at is null then null else $2::timestamptz end
			 where organization_id = $1`,
			[org.id, "2021-05-01T09:00:00Z"],
		);
		const entries = async () =>
			(
				await admin.query<Record<string, unknown>>(
					`select * from audit_log where organization_id = $1 order by timestamp, id`,
					[org.id],
				)
			).rows;
		const before = await entries();
		expect(before).toHaveLength(8);

		expect(await runAt(EXPIRED)).toMatchObject({ erasedCount: 1 });
		const after = await entries();
		// The erasure adds none: it has no actor, and an entry would outlive what it erased.
		expect(after).toEqual(before);
		for (const { id, timestamp, ...entry } of after) {
			expect(id).toEqual(expect.any(String));
			expect(timestamp).toBeInstanceOf(Date);
			expect(entry).toEqual({
				organization_id: org.id,
				entity_type: "statutory_context",
				entity_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
				action: expect.stringMatching(
					/^statutory\.protection_(record|declaration|exception)(_ending)?_(created|voided|recorded|ended|withdrawn)$/,
				),
				performed_by: entry.entity_id === declaration.id ? employee.userId : orgAdmin.userId,
				employee_id: null,
				changes: null,
				metadata: null,
				ip_address: null,
				user_agent: null,
			});
		}
		expect(JSON.stringify(after)).not.toMatch(
			/muschg|maternity|§|work_ban|waivable|limits_period|refusal|night|evening|2021-0\d-|2023-05-/i,
		);
	});

	describe("the acknowledgements' guard", () => {
		const remove = (ids: string[], setting: string | null) =>
			db.transaction(async (tx) => {
				if (setting !== null) {
					await tx.execute(
						`select set_config('z8.maternity_retention_erasure', '${setting}', true)`,
					);
				}
				await tx.execute(
					`delete from contract_review_acknowledgement where id in (${ids.map((id) => `'${id}'`).join(", ")})`,
				);
			});
		const refused = expect.objectContaining({
			cause: expect.objectContaining({ code: "42501" }),
		});
		const count = async () => (await held(employee))[2];
		const named = (who: FixtureEmployee) => `${who.organizationId}:${who.employeeId}`;

		it("admits every maternity kind, for the named employee alone", async () => {
			const peer = await fx.employee(org, "peer");
			const ids: string[] = [];
			for (const kind of MATERNITY_KINDS) ids.push(await seed.acknowledgement(employee, kind));
			await expect(remove(ids, null)).rejects.toEqual(refused);
			for (const setting of ["", "on", employee.employeeId, named(peer)]) {
				await expect(remove(ids, setting)).rejects.toEqual(refused);
			}
			expect(await count()).toBe(MATERNITY_KINDS.length);
			await remove(ids, named(employee));
			expect(await count()).toBe(0);
		});

		it("refuses other kinds and whatever is younger than two years", async () => {
			const other = await seed.acknowledgement(employee, "jarbschg_sector_exception");
			const fresh = await seed.acknowledgement(
				employee,
				MATERNITY_KINDS[0],
				new Date().toISOString(),
			);
			await expect(remove([other], named(employee))).rejects.toEqual(refused);
			await expect(remove([fresh], named(employee))).rejects.toEqual(refused);
			expect(await count()).toBe(2);
		});

		const NOW = new Date().toISOString();
		it.each<[string, (ids: Awaited<ReturnType<typeof seedAll>>) => Promise<unknown>]>([
			["a record that ends later", () => seed.limits(employee, { ends_on: "2031-12-31" })],
			["a record that never ends", () => seed.limits(employee, { ends_on: "infinity" })],
			["a new record", () => seed.limits(employee, { created_at: NOW })],
			[
				"a new void",
				({ record }) =>
					admin.query(
						`update employee_maternity_protection set voided_at = $2, voided_by = $3 where id = $1`,
						[record, NOW, orgAdmin.userId],
					),
			],
			["a new declaration", ({ record }) => seed.event(employee, record, NOW)],
			...MATERNITY_KINDS.map(
				(kind) =>
					[`a new ${kind}`, () => seed.acknowledgement(employee, kind, NOW)] as [
						string,
						() => Promise<unknown>,
					],
			),
			["a new ending", () => seed.ending(employee, { created_at: NOW })],
			[
				"a new withdrawal of an ending",
				() => seed.ending(employee, { voided_at: NOW, voided_by: orgAdmin.userId }),
			],
			["a new authorization", () => seed.authorization(employee, { created_at: NOW })],
			[
				"a new void of an authorization",
				() => seed.authorization(employee, { voided_at: NOW, voided_by: orgAdmin.userId }),
			],
		])("refuses an old one while the employee has %s", async (_, change) => {
			const ids = await seedAll(employee);
			const old = await seed.acknowledgement(employee, MATERNITY_KINDS[0]);
			await change(ids);
			await expect(remove([old], named(employee))).rejects.toEqual(refused);
		});

		it("asks for nothing but what the deadline counts, of no one else", async () => {
			await seedAll(employee);
			const old = await seed.acknowledgement(employee, MATERNITY_KINDS[0]);
			await seed.limits(employee, {
				ends_on: "2031-12-31",
				voided_at: RECORDED_AT,
				voided_by: orgAdmin.userId,
			});
			await seed.authorization(employee, { valid_until: "2031-12-31" });
			await seed.acknowledgement(employee, "jarbschg_sector_exception", NOW);
			const peer = await fx.employee(org, "peer");
			const { record } = await seedAll(peer);
			await seed.limits(peer, { created_at: NOW, ends_on: "2031-12-31" });
			await seed.event(peer, record, NOW);
			await seed.acknowledgement(peer, MATERNITY_KINDS[0], NOW);
			await seed.ending(peer, { created_at: NOW });
			await seed.authorization(peer, { created_at: NOW });
			await remove([old], named(employee));
			expect(await count()).toBe(MATERNITY_KINDS.length + 1);
		});

		it("refuses updates with the setting too", async () => {
			await seed.acknowledgement(employee, MATERNITY_KINDS[0]);
			await expect(
				db.transaction(async (tx) => {
					await tx.execute(
						`select set_config('z8.maternity_retention_erasure', '${named(employee)}', true)`,
					);
					await tx.execute(`update contract_review_acknowledgement set note = 'changed'`);
				}),
			).rejects.toEqual(refused);
		});

		it("leaves the setting of no transaction behind", async () => {
			await seedAll(employee);
			await runAt(EXPIRED);
			const id = await seed.acknowledgement(employee, MATERNITY_KINDS[0]);
			for (let attempt = 0; attempt < 5; attempt++) {
				await expect(remove([id], null)).rejects.toEqual(refused);
			}
		});

		it("still goes with the employee and with the organization, whatever their age", async () => {
			const { id } = { id: await seed.record(employee) };
			await seed.event(employee, id);
			await seed.acknowledgement(employee, MATERNITY_KINDS[0], new Date().toISOString());
			await admin.query(`delete from employee where id = $1`, [employee.employeeId]);
			expect(await held(employee)).toEqual(NONE);

			const peer = await fx.employee(org, "peer");
			await seedAll(peer);
			await seed.acknowledgement(peer, MATERNITY_KINDS[0], new Date().toISOString());
			await admin.query(`delete from organization where id = $1`, [org.id]);
			expect(await held(peer)).toEqual(NONE);
		});
	});
});
