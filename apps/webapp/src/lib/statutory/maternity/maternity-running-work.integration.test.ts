/**
 * #2119: clocking in against a shift does not let the rest of it go live (real PostgreSQL). Publication
 * and edits are judged by the scheduled time still ahead, for night work (§ 5), the working-time limits
 * (§ 4) and work bans (§ 3); what was already worked blocks nothing. The real clock-out always records.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { youthSeed } from "../youth/testing/youth-seed";
import { recordMaternityLimitsPeriod, recordMaternityWorkBan } from "./protection-records";

const clock = vi.hoisted(() => ({ now: null as string | null }));

/** The instant everything happens at; null: the real time. */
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

const caller = vi.hoisted(() => ({ userId: "", organizationId: "" }));

vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: caller.userId, role: "user" },
				session: {
					id: `integration-${caller.userId}`,
					userId: caller.userId,
					activeOrganizationId: caller.organizationId,
				},
			}),
		},
	},
}));
vi.mock("@/lib/auth-helpers", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/auth-helpers")>();
	const { db } = await import("@/db");
	const { loadOrganizationPrincipalContext } = await import("@/lib/authorization/principal-loader");
	return {
		...original,
		getPrincipalContext: async () => loadOrganizationPrincipalContext(db, caller),
	};
});
vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);
vi.mock("@/lib/notifications/triggers", async (importOriginal) =>
	(await import("@/test/integration-harness")).notificationTriggers(importOriginal),
);

/** The planner's actions run as the organization's owner. */
vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { db } = await import("@/db");
	const { ShiftServiceLive } = await import("@/lib/effect/services/shift.service");
	const { CoverageServiceLive } = await import("@/lib/effect/services/coverage.service");
	const { WorkPolicyServiceLive } = await import("@/lib/effect/services/work-policy.service");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	const boundary = organizationActionStubLayer(
		() => ({
			userId: caller.userId,
			activeOrganizationId: caller.organizationId,
			membershipRole: "owner" as const,
			employee: null,
		}),
		{ db },
	);
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		Layer.mergeAll(ShiftServiceLive, CoverageServiceLive, WorkPolicyServiceLive).pipe(
			Layer.provideMerge(boundary),
		),
	);
});

const { publishShifts, upsertShift } =
	await import("@/app/[locale]/(app)/scheduling/actions/shift-actions");
const { clockIn, clockOut } = await import("@/app/[locale]/(app)/time-tracking/actions/clocking");

/** A Thursday in winter time: an hour ahead of UTC. */
const DAY = "2027-03-04";
const at = (time: string) => `${DAY}T${time}:00+01:00`;
const PUBLISHED = { success: true, data: { published: true } };
const REFUSED = { success: false, code: "ValidationError" };

describe("publishing a shift that is being worked (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2119rw");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let employee: FixtureEmployee;
	let subareaId: string;

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
		subareaId = await seed.subarea(org, owner);
		employee = await fx.employee(org, "protected", { birthday: "1990-01-01" });
		await fx.membership(org, employee, "member");
		caller.organizationId = org.id;
		caller.userId = owner.userId;
		clock.now = at("09:00");
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(fx.cleanup);

	const period = (startsOn = "2027-02-01", endsOn = "2027-06-30") => ({
		organizationId: org.id,
		employeeId: employee.employeeId,
		actorUserId: owner.userId,
		startsOn,
		endsOn,
	});
	const limited = () => recordMaternityLimitsPeriod(db, period());
	const shift = (startTime: string, endTime: string, status: "draft" | "published" = "draft") =>
		seed.shift(org, employee, {
			subareaId,
			creatorUserId: owner.userId,
			date: DAY,
			startTime,
			endTime,
			status,
		});
	const shiftStatus = async (id: string) =>
		(await admin.query<{ status: string }>("select status from shift where id = $1", [id])).rows[0]
			?.status;
	const publish = async () => {
		caller.userId = owner.userId;
		const range = { startDate: DAY, endDateExclusive: "2027-03-05" };
		const handshake = await publishShifts(range);
		return handshake.success && !handshake.data.published
			? publishShifts(range, { evaluationFingerprint: handshake.data.evaluationFingerprint })
			: handshake;
	};
	const asEmployee = async <T>(time: string, act: () => Promise<T>) => {
		clock.now = at(time);
		caller.userId = employee.userId;
		const result = await act();
		caller.userId = owner.userId;
		return result;
	};
	const clocksIn = async (time: string) => {
		expect(await asEmployee(time, () => clockIn(undefined, {}))).toMatchObject({ success: true });
	};
	const clocksOut = async (time: string) => {
		expect(
			await asEmployee(time, () => clockOut(undefined, undefined, { submissionId: randomUUID() })),
		).toMatchObject({ success: true });
	};
	const recordedWork = async () =>
		(
			await admin.query<{ start_time: Date; end_time: Date | null }>(
				"select start_time, end_time from work_period where employee_id = $1 order by start_time",
				[employee.employeeId],
			)
		).rows.map((row) => row.end_time !== null);

	it("refuses a draft whose rest lies past 22:00, and clock-out records the work", async () => {
		await limited();
		const id = await shift("16:00", "23:00");
		await clocksIn("16:00");
		clock.now = at("16:05");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await shiftStatus(id)).toBe("draft");
		await clocksOut("16:30");
		expect(await recordedWork()).toEqual([true]);
		expect(await publish()).toMatchObject(REFUSED);
	});

	it("refuses a draft whose rest lies past 20:00 while nothing covers it", async () => {
		await limited();
		await shift("16:00", "21:00");
		await clocksIn("16:00");
		expect(await publish()).toMatchObject(REFUSED);
	});

	it("lets a draft go live whose hours before 06:00 were already worked", async () => {
		await limited();
		const id = await shift("05:00", "12:00");
		await clocksIn("05:00");
		expect(await publish()).toMatchObject(REFUSED);
		clock.now = at("06:00");
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(id)).toBe("published");
		await clocksOut("12:00");
	});

	it("refuses an edit that takes a published shift being worked past 22:00, or further", async () => {
		await limited();
		const id = await shift("16:00", "20:00", "published");
		await clocksIn("16:00");
		const edit = (endTime: string) =>
			upsertShift({
				id,
				employeeId: employee.employeeId,
				subareaId,
				date: DAY,
				startTime: "16:00",
				endTime,
			});
		expect(await edit("23:00")).toMatchObject(REFUSED);
		expect(await edit("19:30")).toMatchObject({ success: true });
		await admin.query("update shift set end_time = '23:00' where id = $1", [id]);
		expect(await edit("23:30")).toMatchObject(REFUSED);
		expect(await edit("22:30")).toMatchObject({ success: true });
	});

	it("refuses a draft whose rest takes the day past its hours", async () => {
		await limited();
		const id = await shift("08:00", "18:00");
		await clocksIn("08:00");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await shiftStatus(id)).toBe("draft");
		await clocksOut("12:00");
		expect(await recordedWork()).toEqual([true]);
	});

	it("refuses a draft whose rest takes the 14 days past their hours", async () => {
		await limited();
		for (let day = 19; day <= 28; day += 1) {
			await seed.work(org, employee, `2027-02-${day}`, "08:00", 510);
		}
		await shift("08:00", "14:00");
		await clocksIn("08:00");
		expect(await publish()).toMatchObject(REFUSED);
		await clocksOut("12:00");
	});

	it("refuses a draft worked into the rest before it, also once its work was clocked out of", async () => {
		await limited();
		await seed.work(org, employee, "2027-03-03", "14:00", 360);
		await shift("06:00", "12:00");
		await clocksIn("06:00");
		expect(await publish()).toMatchObject(REFUSED);
		await clocksOut("06:15");
		expect(await publish()).toMatchObject(REFUSED);
		// The 11 hours since 20:00 are over: the time still ahead cuts no rest.
		clock.now = at("07:00");
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("lets a draft go live that keeps the rest an early clock-in cut", async () => {
		await limited();
		await seed.work(org, employee, "2027-03-03", "14:00", 360);
		await shift("07:00", "12:00");
		await clocksIn("06:30");
		expect(await publish()).toMatchObject(PUBLISHED);
		await clocksOut("12:00");
	});

	it("refuses a draft in a work ban, clocked in or not", async () => {
		await recordMaternityWorkBan(db, {
			...period("2027-03-03", "2027-04-20"),
			banKind: "mandatory",
		});
		const id = await shift("08:00", "12:00");
		expect(await publish()).toMatchObject(REFUSED);
		await clocksIn("08:00");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await shiftStatus(id)).toBe("draft");
		await clocksOut("10:00");
		expect(await recordedWork()).toEqual([true]);
	});
});
