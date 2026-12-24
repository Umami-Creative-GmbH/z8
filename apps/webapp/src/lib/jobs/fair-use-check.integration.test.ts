/** PostgreSQL contract for the fair use notice of an installation (#2383). */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const testEnv = vi.hoisted(() => ({
	values: {} as Record<string, string | undefined>,
}));
vi.mock("@/env", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/env")>();
	return {
		...original,
		env: new Proxy(original.env, {
			get: (target, name) =>
				typeof name === "string" && name in testEnv.values
					? testEnv.values[name]
					: Reflect.get(target, name),
		}),
	};
});
const warnings = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@/lib/logger", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/logger")>();
	return {
		...original,
		createLogger: (component: string) =>
			component === "FairUseNotice"
				? { ...original.createLogger(component), warn: warnings.warn }
				: original.createLogger(component),
	};
});
vi.mock("@/lib/email/email-service", async () =>
	(await import("@/test/integration-harness")).emailService(),
);

import { parseInstant } from "@/lib/datetime/temporal-core";
import { sendEmail } from "@/lib/email/email-service";
import { getFairUseNotice } from "@/lib/fair-use/notice";
import { calculateTelemetryMetrics } from "@/lib/telemetry";
import { runFairUseCheck } from "./fair-use-check";

const pool = integrationAdminPool();
// Far from the instants other suites use, so only this suite's sessions count.
const FIRST_DAY = parseInstant("2032-03-01T00:00:00Z");
const suite = randomUUID();

const at = (day: number, hour = 0) => FIRST_DAY.add({ hours: (day - 1) * 24 + hour });

async function seedUser(name: string, input: { role?: string; banned?: boolean } = {}) {
	const id = `${suite}-${name}`;
	await pool.query(
		`insert into "user" (id, name, email, role, banned, created_at, updated_at)
		 values ($1, $2, $3, $4, $5, now(), now())`,
		[id, name, `${id}@fair-use.test`, input.role ?? null, input.banned ?? null],
	);
	return `${id}@fair-use.test`;
}

/** Makes `count` accounts active in the 24 hours before the check of `day`. */
async function seedActiveUsers(day: number, count: number) {
	const active = at(day).subtract({ hours: 6 }).toString();
	await pool.query(`delete from session where user_id like $1`, [`${suite}-user-%`]);
	await pool.query(
		`insert into session (id, token, user_id, expires_at, created_at, updated_at)
		 select $1 || n, $1 || n, $2 || n, $3::timestamp + interval '30 days', $3::timestamp, $3::timestamp
		 from generate_series(1, $4::int) n`,
		[randomUUID(), `${suite}-user-`, active, count],
	);
}

/** The daily check of each day, with that many active users on the day. */
async function runDays(from: number, counts: number[]) {
	for (const [index, count] of counts.entries()) {
		await seedActiveUsers(from + index, count);
		await runFairUseCheck(at(from + index));
	}
}

const days = (length: number, count: number) => Array.from({ length }, () => count);
/** Leaves out administrators that other suites left behind. */
const sentEmails = () =>
	vi
		.mocked(sendEmail)
		.mock.calls.map(([email]) => email)
		.filter((email) => email.to.startsWith(suite));

describe("fair use check", () => {
	beforeEach(async () => {
		await pool.query(`delete from fair_use_daily_count`);
		await pool.query(`delete from fair_use_notice_email`);
		await pool.query(`delete from "user" where id like $1`, [`${suite}-%`]);
		await pool.query(
			`insert into "user" (id, name, email, created_at, updated_at)
			 select $1 || n, 'Active', $1 || n || '@fair-use.test', now(), now()
			 from generate_series(1, 40) n`,
			[`${suite}-user-`],
		);
		vi.mocked(sendEmail).mockReset().mockResolvedValue({ success: true });
		warnings.warn.mockReset();
		testEnv.values = {
			LICENSE_TYPE: "community",
			APP_URL: undefined,
			BETTER_AUTH_URL: "https://time.example.com",
			TELEMETRY_ENABLED: "true",
		};
	});

	afterAll(async () => {
		await pool.query(`delete from fair_use_daily_count`);
		await pool.query(`delete from "user" where id like $1`, [`${suite}-%`]);
	});

	it("starts the notice after more than 7 consecutive days above the limit", async () => {
		await runDays(1, days(7, 26));
		await expect(getFairUseNotice(at(7))).resolves.toBeNull();

		await runDays(8, [31]);
		await expect(getFairUseNotice(at(8))).resolves.toMatchObject({
			activeUsers: 31,
			limit: 25,
			phase: "notification",
		});
	});

	it("counts from the start again after a single day at the limit", async () => {
		await runDays(1, [...days(7, 26), 25, ...days(7, 26)]);
		await expect(getFairUseNotice(at(15))).resolves.toBeNull();

		await runDays(16, [26]);
		await expect(getFairUseNotice(at(16))).resolves.not.toBeNull();
	});

	it("ends the notice with the first count within the limit", async () => {
		await runDays(1, days(9, 26));
		await expect(getFairUseNotice(at(9))).resolves.not.toBeNull();

		await runDays(10, [25]);
		await expect(getFairUseNotice(at(10))).resolves.toBeNull();
	});

	it("needs a count for every day to start, but a missing day does not end the notice", async () => {
		await runDays(1, days(5, 26));
		await runDays(7, days(7, 26));
		await expect(getFairUseNotice(at(13))).resolves.toBeNull();

		await runDays(14, [26]);
		await runDays(17, [28]);
		await expect(getFairUseNotice(at(17))).resolves.toMatchObject({ activeUsers: 28 });
	});

	it("moves from the notification phase to a grace period of 30 days", async () => {
		await runDays(1, days(8, 26));

		await expect(getFairUseNotice(at(14, 23))).resolves.toMatchObject({ phase: "notification" });
		await expect(getFairUseNotice(at(15))).resolves.toMatchObject({ phase: "grace" });
		const lastGraceDay = await getFairUseNotice(at(44, 23));
		expect(lastGraceDay?.phase).toBe("grace");
		expect(lastGraceDay?.gracePeriodEndsOn.toString()).toBe("2032-04-13");
		await expect(getFairUseNotice(at(45))).resolves.toMatchObject({ phase: "graceEnded" });
	});

	it("keeps the first count of a day", async () => {
		await runDays(1, days(8, 26));
		await seedActiveUsers(8, 3);
		await runFairUseCheck(at(8, 1));

		await expect(getFairUseNotice(at(8, 1))).resolves.toMatchObject({ activeUsers: 26 });
	});

	it("counts with telemetry turned off", async () => {
		testEnv.values.TELEMETRY_ENABLED = "false";
		await runDays(1, days(8, 26));

		await expect(getFairUseNotice(at(8))).resolves.not.toBeNull();
	});

	it.each([
		["an enterprise license", { LICENSE_TYPE: "enterprise" }],
		["the hosted service", { BETTER_AUTH_URL: "https://time.offdot.eu" }],
		["a subdomain of the hosted service", { BETTER_AUTH_URL: "https://staging.time.offdot.eu" }],
	])("gives no notice, email or stored count with %s", async (_name, values) => {
		await seedUser("operator", { role: "admin" });
		await runDays(1, days(8, 26));
		vi.mocked(sendEmail).mockClear();

		Object.assign(testEnv.values, values);
		await expect(getFairUseNotice(at(8))).resolves.toBeNull();
		await runDays(9, [26]);
		expect(sentEmails()).toEqual([]);

		// The days before do not count when the limit applies again.
		testEnv.values.LICENSE_TYPE = "community";
		testEnv.values.BETTER_AUTH_URL = "https://time.example.com";
		await runDays(10, [26]);
		await expect(getFairUseNotice(at(10))).resolves.toBeNull();
	});

	it("stores only the days it still needs, as totals", async () => {
		await runDays(1, [...days(8, 26), 10, 11, 26]);

		const { rows } = await pool.query(`select * from fair_use_daily_count order by day`);
		expect(rows.map((row) => row.active_users)).toEqual([11, 26]);
		expect(Object.keys(rows[0])).toEqual(["day", "active_users"]);
	});

	it("emails every platform administrator once per phase", async () => {
		const operator = await seedUser("operator", { role: "admin" });
		const second = await seedUser("second", { role: "admin" });
		await seedUser("banned", { role: "admin", banned: true });
		await seedUser("member", { role: "user" });

		await runDays(1, days(7, 26));
		expect(sentEmails()).toEqual([]);

		await runDays(8, days(7, 27));
		const [notification] = sentEmails();
		expect(
			sentEmails()
				.map(({ to }) => to)
				.sort(),
		).toEqual([operator, second].sort());
		expect(notification?.organizationId).toBeUndefined();
		expect(notification?.subject).toContain("fair use limit");
		for (const text of [
			"27",
			"25",
			"hello@time.offdot.eu",
			"https://time.example.com/platform-admin",
		]) {
			expect(notification?.html).toContain(text);
		}

		vi.mocked(sendEmail).mockClear();
		await runDays(15, days(31, 26));
		expect(
			sentEmails()
				.map(({ to }) => to)
				.sort(),
		).toEqual([operator, second].sort());
		expect(sentEmails()[0]?.html).toContain("Apr 13, 2032");
	});

	it("emails again when the limit is exceeded another time", async () => {
		await seedUser("operator", { role: "admin" });
		await runDays(1, [...days(8, 26), 10, ...days(8, 26)]);

		expect(sentEmails()).toHaveLength(2);
	});

	it("tries a failed email again at the next check, without repeating the others", async () => {
		const operator = await seedUser("operator", { role: "admin" });
		const second = await seedUser("second", { role: "admin" });
		vi.mocked(sendEmail).mockImplementation(async ({ to }) => {
			if (to === operator) throw new Error("connection refused");
			return { success: true };
		});
		await runDays(1, days(8, 26));
		expect(
			sentEmails()
				.map(({ to }) => to)
				.sort(),
		).toEqual([operator, second].sort());

		vi.mocked(sendEmail).mockReset().mockResolvedValueOnce({ success: false });
		await runFairUseCheck(at(8, 1));
		vi.mocked(sendEmail).mockReset().mockResolvedValue({ success: true });
		await runFairUseCheck(at(8, 2));
		await runFairUseCheck(at(8, 3));
		expect(sentEmails().map(({ to }) => to)).toEqual([operator]);
	});

	it("sends each email once when two checks run at the same time", async () => {
		await seedUser("operator", { role: "admin" });
		await runDays(1, days(7, 26));
		await seedActiveUsers(8, 26);

		await Promise.all([runFairUseCheck(at(8)), runFairUseCheck(at(8))]);
		expect(sentEmails()).toHaveLength(1);
	});

	it("logs a warning with count and limit once per day while the notice stands", async () => {
		await runDays(1, days(7, 26));
		expect(warnings.warn).not.toHaveBeenCalled();

		await runDays(8, [31]);
		await runFairUseCheck(at(8, 1));
		expect(warnings.warn).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ activeUsers: 31, limit: 25, phase: "notification" }),
			"Fair use limit exceeded",
		);

		await runDays(9, [26]);
		expect(warnings.warn).toHaveBeenCalledTimes(2);
	});

	it.each([
		["demoted", "role = 'user'"],
		["banned", "banned = true"],
	])(
		"does not email an administrator who is %s while others are emailed",
		async (_name, change) => {
			await seedUser("operator", { role: "admin" });
			await seedUser("second", { role: "admin" });
			vi.mocked(sendEmail).mockImplementation(async ({ to }) => {
				await pool.query(
					`update "user" set ${change} where id like $1 and role = 'admin' and email <> $2`,
					[`${suite}-%`, to],
				);
				return { success: true };
			});

			await runDays(1, days(8, 26));
			expect(sentEmails()).toHaveLength(1);
		},
	);

	it.each(["the fair use check", "the usage report"])(
		"reports the count the limit is checked with when %s counts first",
		async (first) => {
			await runDays(1, days(7, 26));
			await seedActiveUsers(8, 26);
			if (first === "the fair use check") await runFairUseCheck(at(8));
			else await calculateTelemetryMetrics(at(8));

			// Someone's last activity falls out of the 24 hours between the two jobs.
			await seedActiveUsers(8, 25);
			await runFairUseCheck(at(8));
			const report = await calculateTelemetryMetrics(at(8));

			expect(report.activeUsers24h).toBe(26);
			await expect(getFairUseNotice(at(8))).resolves.toMatchObject({ activeUsers: 26 });
			expect(warnings.warn).toHaveBeenCalledOnce();
		},
	);

	it("reports the count of an enterprise installation without storing it", async () => {
		testEnv.values.LICENSE_TYPE = "enterprise";
		await seedActiveUsers(1, 30);

		await expect(calculateTelemetryMetrics(at(1))).resolves.toMatchObject({ activeUsers24h: 30 });
		const { rows } = await pool.query(`select * from fair_use_daily_count`);
		expect(rows).toEqual([]);
	});
});
