/**
 * #2116: declaring and revoking willingness during a waivable work ban, against PostgreSQL. The
 * employee declares and revokes for her own periods with immediate effect, an org admin attests
 * with an effective time; nobody else reaches either. Events are append-only, a mandatory period
 * accepts none, and the audit log keeps event type, actor, time and an opaque event id alone.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "temporal-polyfill";
import { integrationAdminPool } from "@/test/integration-database";
import type { StubCaller } from "@/test/organization-action";
import { type FixtureEmployee, statutoryFixture } from "@/test/statutory-fixtures";

const harness = vi.hoisted(() => ({
	caller: null as StubCaller | null,
	now: null as Temporal.Instant | null,
}));

vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () => harness.now ?? original.systemClock.nowInstant(),
		}),
	};
});

vi.mock("@/lib/effect/runtime", async () => {
	const { db } = await import("@/db");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		organizationActionStubLayer(() => harness.caller, { db }),
	);
});

const { fetchAuditLogs } = await import("@/lib/export/data-fetchers");
const {
	attestWillingnessAction,
	listMaternityProtectionRecordsAction,
	listOwnMaternityProtectionRecordsAction,
	recordMaternityWorkBanAction,
	recordOwnWillingnessAction,
	voidMaternityProtectionRecordAction,
} = await import("./maternity-protection-actions");

const ZONE = "Europe/Berlin";

describe("willingness actions (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2116-actions");

	beforeEach(async () => {
		harness.caller = null;
		harness.now = null;
		await fx.cleanup();
	});
	afterAll(fx.cleanup);

	/** The organization's day `days` from today. */
	const day = (days: number) => Temporal.Now.plainDateISO(ZONE).add({ days }).toString();

	async function setup() {
		const org = await fx.organization("a");
		const other = await fx.organization("b");
		const orgAdmin = await fx.user("admin");
		await fx.membership(org, orgAdmin, "admin");
		const otherAdmin = await fx.user("other-admin");
		await fx.membership(other, otherAdmin, "admin");
		const employee = await fx.employee(org, "employee");
		await fx.membership(org, employee, "member");
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, orgAdmin.userId],
		);
		const peer = await fx.employee(org, "peer");
		await fx.membership(org, peer, "member");
		const as = (organizationId: string, userId: string, membershipRole: "admin" | "member") =>
			function enter(employeeRef: StubCaller["employee"] = null) {
				harness.caller = {
					userId,
					activeOrganizationId: organizationId,
					membershipRole,
					employee: employeeRef,
				};
			};
		const asAdmin = () => as(org.id, orgAdmin.userId, "admin")();
		const asOtherAdmin = () => as(other.id, otherAdmin.userId, "admin")();
		const asMember = (who: FixtureEmployee, role: "employee" | "manager" = "employee") =>
			as(org.id, who.userId, "member")({ id: who.employeeId, role });
		const record = async (
			banKind: "mandatory" | "waivable" = "waivable",
			startsOn = day(-5),
			endsOn = day(30),
		) => {
			asAdmin();
			const recorded = await recordMaternityWorkBanAction({
				employeeId: employee.employeeId,
				banKind,
				startsOn,
				endsOn,
			});
			if (!recorded.success) throw new Error(JSON.stringify(recorded));
			return recorded.data.id;
		};
		return { org, orgAdmin, employee, manager, peer, asAdmin, asOtherAdmin, asMember, record };
	}

	const events = async (organizationId: string) =>
		(
			await admin.query(
				`select id, protection_record_id, event_kind, provenance, effective_at, recorded_at, recorded_by
				 from employee_maternity_willingness_event where organization_id = $1 order by sequence`,
				[organizationId],
			)
		).rows;

	/** An org-local time as an instant. */
	const at = (days: number, time: string) =>
		new Date(
			Temporal.PlainDateTime.from(`${day(days)}T${time}`).toZonedDateTime(ZONE).epochMilliseconds,
		);

	const willingness = async (): Promise<unknown[]> => {
		const listed = await listOwnMaternityProtectionRecordsAction();
		if (!listed.success) throw new Error(JSON.stringify(listed));
		return listed.data.map((entry) => entry.willingness);
	};

	it("lets the employee declare and revoke, effective immediately, and read her events", async () => {
		const { org, employee, asMember, record } = await setup();
		const recordId = await record();
		asMember(employee);
		expect(await willingness()).toEqual([
			{
				status: "not_willing",
				changesAt: null,
				accepts: { declarationNow: true, attestedDeclaration: true, revocation: false },
				announcedRevocationAt: null,
				timezone: ZONE,
				events: [],
			},
		]);

		expect(await recordOwnWillingnessAction({ recordId, eventKind: "declaration" })).toMatchObject({
			success: true,
		});
		expect(await willingness()).toMatchObject([
			{
				status: "willing",
				events: [{ eventKind: "declaration", provenance: "employee_declaration" }],
			},
		]);
		expect(await recordOwnWillingnessAction({ recordId, eventKind: "revocation" })).toMatchObject({
			success: true,
		});
		expect(await willingness()).toMatchObject([
			{
				status: "not_willing",
				events: [
					{ eventKind: "declaration", provenance: "employee_declaration" },
					{ eventKind: "revocation", provenance: "employee_declaration" },
				],
			},
		]);

		const rows = await events(org.id);
		expect(rows).toHaveLength(2);
		for (const row of rows) {
			expect(row).toMatchObject({
				protection_record_id: recordId,
				provenance: "employee_declaration",
				recorded_by: employee.userId,
			});
			expect(row.effective_at).toEqual(row.recorded_at);
		}
	});

	it("revokes a willingness that was attested for later, so it never takes effect", async () => {
		const { employee, asAdmin, asMember, record } = await setup();
		const recordId = await record();
		asAdmin();
		expect(
			await attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind: "declaration",
				effectiveAt: { date: day(3), time: "08:00" },
			}),
		).toMatchObject({ success: true });
		asMember(employee);
		expect(await willingness()).toMatchObject([{ status: "scheduled", changesAt: at(3, "08:00") }]);
		expect(await recordOwnWillingnessAction({ recordId, eventKind: "revocation" })).toMatchObject({
			success: true,
		});
		expect(await willingness()).toMatchObject([{ status: "not_willing" }]);
	});

	it("lets her declare now although willingness was attested for later, and revoke all of it", async () => {
		const { org, employee, asAdmin, asMember, record } = await setup();
		const recordId = await record();
		asAdmin();
		expect(
			await attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind: "declaration",
				effectiveAt: { date: day(3), time: "08:00" },
			}),
		).toMatchObject({ success: true });
		asMember(employee);
		expect(await recordOwnWillingnessAction({ recordId, eventKind: "declaration" })).toMatchObject({
			success: true,
		});
		expect(await willingness()).toMatchObject([{ status: "willing", changesAt: null }]);
		expect(await recordOwnWillingnessAction({ recordId, eventKind: "revocation" })).toMatchObject({
			success: true,
		});
		expect(await willingness()).toMatchObject([{ status: "not_willing", changesAt: null }]);
		expect(await events(org.id)).toHaveLength(3);
	});

	it("counts willingness for a period still to come from its first day", async () => {
		const { employee, asAdmin, asMember, record } = await setup();
		const whole = await record("waivable", day(5), day(20));
		const part = await record("waivable", day(30), day(40));
		asAdmin();
		for (const [recordId, date] of [
			[whole, day(2)],
			[part, day(33)],
		]) {
			expect(
				await attestWillingnessAction({
					employeeId: employee.employeeId,
					recordId,
					eventKind: "declaration",
					effectiveAt: { date, time: "08:00" },
				}),
			).toMatchObject({ success: true });
		}
		asMember(employee);
		expect(await willingness()).toMatchObject([
			{ status: "willing", changesAt: null },
			{ status: "scheduled", changesAt: at(33, "08:00") },
		]);
		// Only the second can be brought forward.
		expect(
			await recordOwnWillingnessAction({ recordId: whole, eventKind: "declaration" }),
		).toMatchObject({ success: false, refusal: "maternity_willingness_unchanged" });
		expect(
			await recordOwnWillingnessAction({ recordId: part, eventKind: "declaration" }),
		).toMatchObject({ success: true });
	});

	it("keeps a voided record's events readable for the admin and the employee", async () => {
		const { employee, asAdmin, asMember, record } = await setup();
		const recordId = await record();
		asMember(employee);
		await recordOwnWillingnessAction({ recordId, eventKind: "declaration" });
		asAdmin();
		await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId });
		const history = [{ willingness: { events: [{ eventKind: "declaration" }] } }];
		expect(
			await listMaternityProtectionRecordsAction({ employeeId: employee.employeeId }),
		).toMatchObject({ success: true, data: history });
		asMember(employee);
		expect(await listOwnMaternityProtectionRecordsAction()).toMatchObject({ data: history });
	});

	it("lets an org admin attest with an effective time in the organization's timezone", async () => {
		const { org, orgAdmin, employee, asAdmin, asMember, record } = await setup();
		const recordId = await record();
		asAdmin();
		expect(
			await attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind: "declaration",
				effectiveAt: { date: day(-2), time: "08:30" },
			}),
		).toMatchObject({ success: true });
		expect(
			await attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind: "revocation",
				effectiveAt: { date: day(4), time: "12:00" },
			}),
		).toMatchObject({ success: true });

		const rows = await events(org.id);
		expect(rows).toMatchObject([
			{
				event_kind: "declaration",
				provenance: "org_admin_attestation",
				effective_at: at(-2, "08:30"),
				recorded_by: orgAdmin.userId,
			},
			{ event_kind: "revocation", effective_at: at(4, "12:00"), recorded_by: orgAdmin.userId },
		]);
		expect(rows[0].recorded_at.getTime()).toBeGreaterThan(rows[0].effective_at.getTime());

		// Both the admin and the employee read them, with who it came from.
		const listed = await listMaternityProtectionRecordsAction({ employeeId: employee.employeeId });
		expect(listed).toMatchObject({
			success: true,
			data: [{ willingness: { status: "willing", changesAt: at(4, "12:00"), events: [{}, {}] } }],
		});
		asMember(employee);
		expect(await willingness()).toEqual(
			listed.success ? listed.data.map((entry) => entry.willingness) : [],
		);
	});

	it("refuses a revocation effective in the past, and a time that does not exist", async () => {
		const { org, employee, asAdmin, record } = await setup();
		const recordId = await record();
		asAdmin();
		const attest = (
			eventKind: "declaration" | "revocation",
			effectiveAt?: { date: string; time: string },
		) =>
			attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind,
				effectiveAt,
			});
		expect(await attest("declaration")).toMatchObject({ success: true });
		expect(await attest("revocation", { date: day(-1), time: "08:00" })).toMatchObject({
			success: false,
			refusal: "maternity_willingness_effective_time",
		});
		// 02:30 does not exist on 28 March 2027 in Berlin.
		expect(await attest("revocation", { date: "2027-03-28", time: "02:30" })).toMatchObject({
			success: false,
			refusal: "maternity_willingness_effective_time",
		});
		expect(await attest("revocation", { date: "2027-02-30", time: "08:00" })).toMatchObject({
			success: false,
		});
		expect(await events(org.id)).toHaveLength(1);
	});

	it("accepts no event for a mandatory period, a limits period, or a voided record", async () => {
		const { org, orgAdmin, employee, asAdmin, asMember, record } = await setup();
		const mandatory = await record("mandatory");
		const voided = await record();
		expect(
			await voidMaternityProtectionRecordAction({
				employeeId: employee.employeeId,
				recordId: voided,
			}),
		).toMatchObject({ success: true });
		const limits = (
			await admin.query<{ id: string }>(
				`insert into employee_maternity_protection
				 (organization_id, employee_id, record_kind, starts_on, ends_on, created_by)
				 values ($1, $2, 'limits_period', $3, $4, $5) returning id`,
				[org.id, employee.employeeId, day(-5), day(30), orgAdmin.userId],
			)
		).rows[0].id;
		for (const eventKind of ["declaration", "revocation"] as const) {
			for (const [recordId, expected] of [
				[mandatory, { refusal: "maternity_willingness_not_accepted" }],
				[limits, { refusal: "maternity_willingness_not_accepted" }],
				[voided, { code: "NotFoundError" }],
				[crypto.randomUUID(), { code: "NotFoundError" }],
			] as const) {
				asMember(employee);
				expect(await recordOwnWillingnessAction({ recordId, eventKind })).toMatchObject({
					success: false,
					...expected,
				});
				asAdmin();
				expect(
					await attestWillingnessAction({
						employeeId: employee.employeeId,
						recordId,
						eventKind,
					}),
				).toMatchObject({ success: false, ...expected });
			}
		}
		expect(await events(org.id)).toEqual([]);
	});

	it("refuses an event that changes nothing", async () => {
		const { org, employee, asMember, record } = await setup();
		const recordId = await record();
		const past = await record("waivable", day(-60), day(-40));
		asMember(employee);
		const unchanged = { success: false, refusal: "maternity_willingness_unchanged" };
		const own = (eventKind: "declaration" | "revocation", id = recordId) =>
			recordOwnWillingnessAction({ recordId: id, eventKind });
		expect(await own("revocation")).toMatchObject(unchanged);
		expect(await own("declaration")).toMatchObject({ success: true });
		expect(await own("declaration")).toMatchObject(unchanged);
		expect(await own("declaration", past)).toMatchObject(unchanged);
		expect(await willingness()).toMatchObject([{ status: "ended" }, { status: "willing" }]);
		expect(await events(org.id)).toHaveLength(1);
	});

	describe("offers only what the server accepts", () => {
		const unchanged = { success: false, refusal: "maternity_willingness_unchanged" };

		async function scenario(startsOn: string, endsOn: string) {
			const fixture = await setup();
			const recordId = await fixture.record("waivable", startsOn, endsOn);
			const attest = (
				eventKind: "declaration" | "revocation",
				effectiveAt?: { date: string; time: string },
			) => {
				fixture.asAdmin();
				return attestWillingnessAction({
					employeeId: fixture.employee.employeeId,
					recordId,
					eventKind,
					effectiveAt,
				});
			};
			const own = (eventKind: "declaration" | "revocation") => {
				fixture.asMember(fixture.employee);
				return recordOwnWillingnessAction({ recordId, eventKind });
			};
			const views = () => {
				fixture.asMember(fixture.employee);
				return willingness();
			};
			return { attest, own, views };
		}

		it("takes an attested declaration from an announced revocation on, none before it", async () => {
			const { attest, own, views } = await scenario(day(-5), day(30));
			await own("declaration");
			expect(await attest("declaration", { date: day(-5), time: "00:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([
				{ accepts: { declarationNow: false, attestedDeclaration: false, revocation: true } },
			]);
			expect(await attest("revocation", { date: day(4), time: "12:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([
				{
					status: "willing",
					changesAt: at(4, "12:00"),
					announcedRevocationAt: null,
					accepts: { declarationNow: false, attestedDeclaration: true, revocation: true },
				},
			]);
			expect(await attest("declaration", { date: day(4), time: "11:59" })).toMatchObject(unchanged);
			expect(await own("declaration")).toMatchObject(unchanged);
			expect(await attest("declaration", { date: day(4), time: "12:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([
				{ status: "willing", changesAt: null, accepts: { attestedDeclaration: false } },
			]);
		});

		it("names the revocation announced before a future period, which refuses a declaration now", async () => {
			const { attest, own, views } = await scenario(day(5), day(20));
			await own("declaration");
			expect(await attest("revocation", { date: day(4), time: "12:00" })).toMatchObject({
				success: true,
			});
			const waiting = {
				announcedRevocationAt: at(4, "12:00"),
				accepts: { declarationNow: false, attestedDeclaration: true },
			};
			expect(await views()).toMatchObject([
				{ ...waiting, status: "not_willing", accepts: { ...waiting.accepts, revocation: false } },
			]);
			expect(await own("declaration")).toMatchObject(unchanged);
			expect(await own("revocation")).toMatchObject(unchanged);
			// Attested for a later day of the period, it still cannot be brought forward to now.
			expect(await attest("declaration", { date: day(8), time: "08:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([
				{ ...waiting, status: "scheduled", accepts: { ...waiting.accepts, revocation: true } },
			]);
			expect(await own("declaration")).toMatchObject(unchanged);
			// Once the whole period is covered there is nothing left to wait for.
			expect(await attest("declaration", { date: day(4), time: "12:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([
				{
					status: "willing",
					announcedRevocationAt: null,
					accepts: { declarationNow: false, attestedDeclaration: false, revocation: true },
				},
			]);
			expect(await own("revocation")).toMatchObject({ success: true });
		});

		it("takes a backdated paper declaration while she is willing", async () => {
			const { attest, own, views } = await scenario(day(-5), day(30));
			await own("declaration");
			expect(await views()).toMatchObject([
				{ status: "willing", accepts: { declarationNow: false, attestedDeclaration: true } },
			]);
			expect(await attest("declaration")).toMatchObject(unchanged);
			expect(await attest("declaration", { date: day(-3), time: "08:00" })).toMatchObject({
				success: true,
			});
		});

		it("takes a backdated paper declaration after the period, until it is covered", async () => {
			const { attest, own, views } = await scenario(day(-60), day(-40));
			const ended = { status: "ended", announcedRevocationAt: null };
			expect(await views()).toMatchObject([
				{
					...ended,
					accepts: { declarationNow: false, attestedDeclaration: true, revocation: false },
				},
			]);
			expect(await own("declaration")).toMatchObject(unchanged);
			expect(await attest("declaration", { date: day(-50), time: "08:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([{ ...ended, accepts: { attestedDeclaration: true } }]);
			expect(await attest("declaration", { date: day(-60), time: "00:00" })).toMatchObject({
				success: true,
			});
			expect(await views()).toMatchObject([{ ...ended, accepts: { attestedDeclaration: false } }]);
		});

		it("offers no attestation for a gap that holds no minute to enter", async () => {
			const { attest, own, views } = await scenario(day(-5), day(30));
			expect(await attest("declaration", { date: day(-5), time: "00:00" })).toMatchObject({
				success: true,
			});
			try {
				harness.now = Temporal.Instant.from(`${day(0)}T10:00:10Z`);
				expect(await own("revocation")).toMatchObject({ success: true });
				harness.now = Temporal.Instant.from(`${day(0)}T10:00:40Z`);
				expect(await own("declaration")).toMatchObject({ success: true });
				expect(await views()).toMatchObject([
					{ status: "willing", accepts: { declarationNow: false, attestedDeclaration: false } },
				]);
			} finally {
				harness.now = null;
			}
			expect(await attest("declaration", { date: day(0), time: "00:00" })).toMatchObject(unchanged);
		});
	});

	it("records one of two declarations entered at the same time", async () => {
		const { org, employee, asMember, record } = await setup();
		const recordId = await record();
		asMember(employee);
		const results = await Promise.all(
			[1, 2].map(() => recordOwnWillingnessAction({ recordId, eventKind: "declaration" })),
		);
		expect(results.filter((result) => result.success)).toHaveLength(1);
		expect(await events(org.id)).toHaveLength(1);
	});

	it("refuses everybody else: managers, other employees, another organization", async () => {
		const { org, employee, manager, peer, asOtherAdmin, asMember, record } = await setup();
		const recordId = await record();
		const attempts = async () => [
			await attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind: "declaration",
			}),
			await recordOwnWillingnessAction({ recordId, eventKind: "declaration" }),
		];
		asMember(manager, "manager");
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		asMember(peer);
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		asOtherAdmin();
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		// The employee attests nothing herself, and an org admin without an employee declares nothing.
		asMember(employee);
		expect(
			await attestWillingnessAction({
				employeeId: employee.employeeId,
				recordId,
				eventKind: "declaration",
			}),
		).toMatchObject({ success: false, code: "AuthorizationError" });
		expect(await events(org.id)).toEqual([]);
	});

	it("takes no note, reason, or effective time from the employee", async () => {
		const { employee, asAdmin, asMember, record } = await setup();
		const recordId = await record();
		asMember(employee);
		const own = { recordId, eventKind: "declaration" as const };
		for (const extra of [
			{ note: "feeling well" },
			{ effectiveAt: { date: day(-2), time: "08:00" } },
			{ provenance: "org_admin_attestation" },
			{ employeeId: employee.employeeId },
		]) {
			expect(await recordOwnWillingnessAction({ ...own, ...extra } as never)).toMatchObject({
				success: false,
			});
		}
		asAdmin();
		expect(
			await attestWillingnessAction({
				...own,
				employeeId: employee.employeeId,
				reason: "miscarriage",
			} as never),
		).toMatchObject({ success: false });
	});

	it("audits events with type, actor, time and an opaque event id only, in their transaction", async () => {
		const { org, orgAdmin, employee, asAdmin, asMember, record } = await setup();
		const recordId = await record();
		await admin.query("delete from audit_log where organization_id = $1", [org.id]);
		asMember(employee);
		await recordOwnWillingnessAction({ recordId, eventKind: "declaration" });
		asAdmin();
		await attestWillingnessAction({
			employeeId: employee.employeeId,
			recordId,
			eventKind: "revocation",
			effectiveAt: { date: day(4), time: "12:00" },
		});
		const { rows } = await admin.query(
			`select entity_type, entity_id, action, performed_by, employee_id, changes, metadata
			 from audit_log where organization_id = $1 order by timestamp`,
			[org.id],
		);
		const stored = await events(org.id);
		expect(rows).toMatchObject([
			{
				entity_id: stored[0].id,
				action: "statutory.protection_declaration_recorded",
				performed_by: employee.userId,
			},
			{
				entity_id: stored[1].id,
				action: "statutory.protection_revocation_recorded",
				performed_by: orgAdmin.userId,
			},
		]);
		for (const row of rows) {
			expect(row).toMatchObject({ employee_id: null, changes: null });
			const serialized = JSON.stringify(row);
			expect(serialized).not.toMatch(/waivable|willing|work_ban|muschg|maternity|§|attest/i);
			expect(serialized).not.toContain(employee.employeeId);
			expect(serialized).not.toContain(recordId);
			expect(serialized).not.toContain(day(4));
		}
		const exported = JSON.stringify(await fetchAuditLogs(org.id));
		expect(exported).toContain(stored[0].id);
		expect(exported).not.toMatch(/waivable|willing|work_ban|muschg|maternity|§/i);

		// Nothing is stored without its audit entry.
		await admin.query(`
			create function t2116_refuse_audit() returns trigger language plpgsql as $$
			begin raise exception 'audit refused'; end $$;
			create trigger t2116_refuse_audit before insert on audit_log for each row
			when (new.action like 'statutory.protection_%') execute function t2116_refuse_audit();
		`);
		try {
			asMember(employee);
			expect(await recordOwnWillingnessAction({ recordId, eventKind: "revocation" })).toMatchObject(
				{ success: false },
			);
		} finally {
			await admin.query(
				"drop trigger t2116_refuse_audit on audit_log; drop function t2116_refuse_audit()",
			);
		}
		expect(await events(org.id)).toHaveLength(2);
	});

	it("keeps events append-only, until their record is deleted", async () => {
		const { org, employee, asMember, record } = await setup();
		const recordId = await record();
		asMember(employee);
		await recordOwnWillingnessAction({ recordId, eventKind: "declaration" });
		const table = "employee_maternity_willingness_event";
		await expect(
			admin.query(`update ${table} set effective_at = now() where organization_id = $1`, [org.id]),
		).rejects.toThrow(/append-only/);
		await expect(
			admin.query(`delete from ${table} where organization_id = $1`, [org.id]),
		).rejects.toThrow(/append-only/);
		expect(await events(org.id)).toHaveLength(1);
		await admin.query("delete from employee_maternity_protection where id = $1", [recordId]);
		expect(await events(org.id)).toEqual([]);
	});

	it("stores no event for another employee's record, nor a backdated revocation", async () => {
		const { org, employee, peer, record } = await setup();
		const recordId = await record();
		const insert = (employeeId: string, kind: string, effective: string) =>
			admin.query(
				`insert into employee_maternity_willingness_event
				 (organization_id, employee_id, protection_record_id, event_kind, provenance,
				  effective_at, recorded_at, recorded_by)
				 values ($1, $2, $3, $4, 'org_admin_attestation', $5, '2027-01-01T00:00:00Z', $6)`,
				[org.id, employeeId, recordId, kind, effective, employee.userId],
			);
		await expect(insert(peer.employeeId, "declaration", "2027-01-01T00:00:00Z")).rejects.toThrow(
			/record_fk/,
		);
		await expect(insert(employee.employeeId, "revocation", "2026-12-31T00:00:00Z")).rejects.toThrow(
			/effective_check/,
		);
		await insert(employee.employeeId, "revocation", "2027-01-01T00:00:00Z");
	});
});
