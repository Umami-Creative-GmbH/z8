/**
 * #2115: clock-out inside a mandatory work-ban period (real PostgreSQL). The work is recorded and
 * the clock-out answers with a neutral warning: that the work conflicts with a work restriction,
 * and the operative limit, never the law, a rule, the record kind or its reason.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { runtime } from "@/lib/effect/runtime";
import { checkComplianceAfterClockOut } from "@/lib/time-tracking/clock-out-effects";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { youthSeed } from "../youth/testing/youth-seed";
import { recordMaternityWorkBan } from "./protection-records";
import { recordOwnWillingness } from "./willingness-events";

const clock = vi.hoisted(() => ({ now: null as string | null }));

/** The instant willingness events take effect by; null: the real time. */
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

vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { DatabaseServiceLive } = await import("@/lib/effect/services/database.service");
	const { WorkPolicyServiceLive } = await import("@/lib/effect/services/work-policy.service");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		WorkPolicyServiceLive.pipe(Layer.provide(DatabaseServiceLive)),
	);
});

const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|mandatory|waivable|v1:[0-9a-f]{16}/i;

describe("maternity work-ban periods at clock-out (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115co");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(async () => {
		try {
			await fx.cleanup();
		} finally {
			await runtime.dispose();
		}
	});

	async function clockOut(who: FixtureEmployee, date: string, time: string, minutes: number) {
		const work = await seed.work(org, who, date, time, minutes);
		const warnings = await checkComplianceAfterClockOut(
			{
				organizationId: org.id,
				employeeId: who.employeeId,
				workPeriodId: work.id,
				work,
				timezone: org.timezone,
			},
			{ throwOnError: true },
		);
		return { work, warnings };
	}

	it("records the work and warns neutrally when it falls in a work-ban period", async () => {
		const employee = await fx.employee(org, "protected");
		await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn: "2027-03-03",
			endsOn: "2027-04-20",
		});

		const { work, warnings } = await clockOut(employee, "2027-03-04", "09:00", 150);
		expect(warnings).toContainEqual({
			type: "work_restriction",
			message:
				"This work conflicts with a work restriction: no work may be planned in this period.",
			actualValue: 150,
			limitValue: 0,
			severity: "violation",
		});
		expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
		const { rows } = await admin.query("select id from work_period where id = $1", [work.id]);
		expect(rows).toHaveLength(1);

		// A night shift into the period: the warning gives the whole work, not the overlap with it.
		const night = await clockOut(employee, "2027-03-02", "22:00", 480);
		expect(night.warnings).toContainEqual(
			expect.objectContaining({ type: "work_restriction", actualValue: 480, limitValue: 0 }),
		);

		// Work before the period: no warning.
		const before = await clockOut(employee, "2027-03-02", "09:00", 60);
		expect(before.warnings.filter((warning) => warning.type === "work_restriction")).toEqual([]);
	});

	it("warns nobody without a record", async () => {
		const employee = await fx.employee(org, "unprotected");
		const { warnings } = await clockOut(employee, "2027-03-04", "09:00", 150);
		expect(warnings.filter((warning) => warning.type === "work_restriction")).toEqual([]);
	});

	it("warns in a waivable period as in a mandatory one, unless she was willing (#2116)", async () => {
		const employee = await fx.employee(org, "declaring");
		const record = await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "waivable",
			startsOn: "2027-03-03",
			endsOn: "2027-04-20",
		});
		const write = (at: string, eventKind: "declaration" | "revocation") => {
			clock.now = at;
			return recordOwnWillingness(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: employee.userId,
				recordId: record.id,
				eventKind,
			});
		};
		const restrictions = async (date: string) => {
			const { work, warnings } = await clockOut(employee, date, "09:00", 120);
			const { rows } = await admin.query("select id from work_period where id = $1", [work.id]);
			expect(rows).toHaveLength(1);
			expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
			expect(JSON.stringify(warnings)).not.toMatch(/willing|revo/i);
			return warnings.filter((warning) => warning.type === "work_restriction");
		};
		const warned = [
			{
				type: "work_restriction",
				message:
					"This work conflicts with a work restriction: no work may be planned in this period.",
				actualValue: 120,
				limitValue: 0,
				severity: "violation",
			},
		];
		expect(await restrictions("2027-03-04")).toEqual(warned);
		await write("2027-03-05T07:00:00Z", "declaration");
		expect(await restrictions("2027-03-05")).toEqual([]);
		// Revoked at 10:00, in the middle of 09:00–11:00: the whole work is given, not the part after.
		await write("2027-03-06T09:00:00Z", "revocation");
		expect(await restrictions("2027-03-06")).toEqual(warned);
		expect(await restrictions("2027-03-05")).toEqual([]);
		expect(await restrictions("2027-03-07")).toEqual(warned);
	});
});
