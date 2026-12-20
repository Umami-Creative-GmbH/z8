/**
 * Probe 5 (Requirement #5):
 * Smoke test against Z8's REAL PostgreSQL schema (pushed via `drizzle-kit push --force` +
 * `install-on-call-frame-function.ts` + `install-employee-departure-access.ts`):
 * 1. `@better-auth/drizzle-adapter@1.7.27` on `drizzle-orm/bun-sql` + Z8's real `auth-schema.ts`
 *    + `captureAuthTransactions(db)` + `runCoordinatedAuthMutation` (commit & rollback)
 *    through PgBouncer (`prepare: false`) + `createInstrumentedBunSqlClient`.
 * 2. Z8's real `time_entry` (OID 1114 + `utcOffsetMinutes`) and `absence_entry` (`date({ mode: "string" })`)
 *    round-tripped under `TZ=America/New_York` + `prepare: false` (PgBouncer).
 * 3. Z8's real `countBillableSeatsByType(drizzle({ client: reserved }), ...)` on `ReservedSQL`:
 *    - Unshimmed (empirically demonstrates the `.rows` crash on `Bun.SQL`)
 *    - With a thin `.rows`/`.rowCount` compatibility shim on `Bun.SQL` result arrays (returns `{ full: 1, kiosk: 0 }`).
 * 4. Empirical check of Vitest `integration` runner compatibility with `drizzle-orm/bun-sql`
 *    (`import { SQL } from "bun"` under Node vs Bun, plus `bun --bun` Vitest smoke).
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { SQL } from "bun";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { Pool } from "pg";
import * as authSchema from "../../src/db/auth-schema";
import { createInstrumentedBunSqlClient } from "../../src/db/bun-sql.prototype";
import * as appSchema from "../../src/db/schema";
import {
	captureAuthTransactions,
	queueAfterAuthTransactionCommit,
	runCoordinatedAuthMutation,
} from "../../src/lib/auth/auth-transaction";
import { countBillableSeatsByType } from "../../src/lib/effect/services/billing/billable-seat-count";
// @ts-expect-error plain JS helper
import { runBoundaryAwareMigrations } from "../boundary-migration-engine.js";

const DIRECT_URL = process.env.PROTO_PG_DIRECT_URL!;
const PGBOUNCER_URL = process.env.PROTO_PGBOUNCER_URL!;

type CheckResult = { id: string; pass: boolean; details: Record<string, unknown> };
const results: CheckResult[] = [];

function record(id: string, pass: boolean, details: Record<string, unknown>) {
	results.push({ id, pass, details });
	const tag = pass ? "PASS" : "FAIL";
	console.log(`[${tag}] ${id}: ${JSON.stringify(details)}`);
}

async function migrateDatabaseWithBoundaryEngine(databaseUrl: string) {
	const pool = new Pool({ connectionString: databaseUrl, options: "-c timezone=UTC" });
	try {
		await runBoundaryAwareMigrations({
			pool,
			migrationsFolder: path.resolve(process.cwd(), "drizzle"),
			allowContractConstraints: true,
			allowPolicyV1Seal: true,
		});
	} finally {
		await pool.end();
	}
}

async function pushRealZ8Schema() {
	console.log("[probe-5] Running real Z8 full boundary-aware migration chain under Bun 1.5.0...");
	await migrateDatabaseWithBoundaryEngine(DIRECT_URL);
	record("SMOKE-5-migrate:bun-runs-boundary-migrations", true, {
		note: "Full Z8 Drizzle boundary-aware migration chain (allowContractConstraints=true, allowPolicyV1Seal=true) completed under Bun 1.5.0",
	});
}

/**
 * Wraps a Bun.SQL client (or ReservedSQL) so array query results also expose
 * non-enumerable `.rows` and `.rowCount` properties for pg-compatible `db.execute()` callers.
 */
function withPgRowsCompat<T extends object>(client: T): T {
	const attach = (result: unknown) => {
		if (Array.isArray(result) && !("rows" in result)) {
			Object.defineProperty(result, "rows", { value: result, enumerable: false });
			const meta = result as unknown[] & { affectedRows?: number; count?: number };
			const rowCount =
				typeof meta.affectedRows === "number"
					? meta.affectedRows
					: typeof meta.count === "number"
						? meta.count
						: result.length;
			Object.defineProperty(result, "rowCount", { value: rowCount, enumerable: false });
		}
		return result;
	};
	return new Proxy(client, {
		get(target, prop) {
			if (prop === "unsafe") {
				return (query: string, params?: unknown[]) => {
					const q = (target as unknown as SQL).unsafe(query, params as never);
					return new Proxy(q as unknown as object, {
						get(qTarget, qProp) {
							if (qProp === "then") {
								return (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
									(qTarget as PromiseLike<unknown>).then((v) => attach(v)).then(onFulfilled, onRejected);
							}
							const v = Reflect.get(qTarget, qProp, qTarget);
							return typeof v === "function" ? v.bind(qTarget) : v;
						},
					});
				};
			}
			const v = Reflect.get(target, prop, target);
			return typeof v === "function" ? v.bind(target) : v;
		},
	});
}

async function runBetterAuthAndZ8Smoke() {
	const combinedSchema = { ...authSchema, ...appSchema };
	const baseSql = new SQL({
		url: PGBOUNCER_URL,
		max: 4,
		prepare: false,
		connection: { timezone: "UTC" },
	});
	const directSql = new SQL({
		url: DIRECT_URL,
		max: 4,
		connection: { timezone: "UTC" },
	});

	let observedCount = 0;
	const instrumentedSql = createInstrumentedBunSqlClient(baseSql, {
		onQueryObserved: () => {
			observedCount++;
		},
	});
	const db = drizzle({ client: instrumentedSql, schema: combinedSchema });
	const authDb = captureAuthTransactions(db);

	try {
		const auth = betterAuth({
			secret: "prototype-2310-secret-key-at-least-32-chars!!",
			baseURL: "http://localhost:3000",
			database: drizzleAdapter(authDb, {
				provider: "pg",
				schema: authSchema,
				transaction: true,
			}),
			emailAndPassword: { enabled: true },
			plugins: [organization()],
		});

		// 5a. Better Auth signUpEmail + organization creation + coordinated auth mutation (commit & rollback)
		const signUp = await auth.api.signUpEmail({
			body: {
				email: "proto2310@example.com",
				password: "Proto2310!StrongPassword",
				name: "Proto User",
			},
		});

		const userId = signUp.user.id;
		let afterCommitCalled = false;
		const orgId = "org-proto-2310";

		await runCoordinatedAuthMutation(auth.$context, async () => {
			await authDb.insert(authSchema.organization).values({
				id: orgId,
				name: "Proto Org",
				slug: "proto-org-2310",
				createdAt: new Date("2026-06-01T08:00:00.000Z"),
			});
			await authDb.insert(authSchema.member).values({
				id: "mem-proto-2310",
				organizationId: orgId,
				userId,
				role: "owner",
				status: "approved",
				createdAt: new Date("2026-06-01T08:00:00.000Z"),
			});
			await queueAfterAuthTransactionCommit(async () => {
				afterCommitCalled = true;
			});
		});

		// Coordinated rollback test
		let rollbackCommitHookFired = false;
		try {
			await runCoordinatedAuthMutation(auth.$context, async () => {
				await authDb.insert(authSchema.organization).values({
					id: "org-proto-rollback",
					name: "Rollback Org",
					slug: "rollback-org-2310",
					createdAt: new Date(),
				});
				await queueAfterAuthTransactionCommit(async () => {
					rollbackCommitHookFired = true;
				});
				throw new Error("force-coordinated-rollback");
			});
		} catch {
			// expected
		}

		const [orgRow] = await db
			.select()
			.from(authSchema.organization)
			.where(eq(authSchema.organization.id, orgId));
		const [rbRow] = await db
			.select()
			.from(authSchema.organization)
			.where(eq(authSchema.organization.id, "org-proto-rollback"));

		record(
			"SMOKE-5a:better-auth-drizzle-adapter-and-captureAuthTransactions",
			Boolean(userId) &&
				orgRow?.slug === "proto-org-2310" &&
				afterCommitCalled &&
				!rollbackCommitHookFired &&
				rbRow === undefined &&
				observedCount > 0,
			{
				userId,
				orgSlug: orgRow?.slug,
				afterCommitCalled,
				rollbackCommitHookFired,
				rolledBackOrgAbsent: rbRow === undefined,
				observedQueryCount: observedCount,
			},
		);

		// 5b. Z8 Timekeeping (`time_entry` OID 1114 + offset) & Absence (`date` string mode) through PgBouncer
		const empId = crypto.randomUUID();
		await db.insert(appSchema.employee).values({
			id: empId,
			userId,
			organizationId: orgId,
			role: "employee",
			firstName: "Proto",
			lastName: "Worker",
			isActive: true,
		});

		const clockInInstant = new Date("2026-03-08T07:30:00.123Z"); // DST boundary in NY
		const entryId = crypto.randomUUID();
		await db.insert(appSchema.timeEntry).values({
			id: entryId,
			employeeId: empId,
			organizationId: orgId,
			type: "clock_in",
			timestamp: clockInInstant,
			utcOffsetMinutes: 60,
			timezone: "Europe/Berlin",
			timezoneSource: "browser",
			hash: "proto-hash-1",
			createdBy: userId,
		});

		const catId = crypto.randomUUID();
		await db.insert(appSchema.absenceCategory).values({
			id: catId,
			organizationId: orgId,
			type: "vacation",
			name: "Vacation",
		});

		const absId = crypto.randomUUID();
		await db.insert(appSchema.absenceEntry).values({
			id: absId,
			employeeId: empId,
			organizationId: orgId,
			categoryId: catId,
			startDate: "2026-07-01",
			endDate: "2026-07-05",
			status: "approved",
		});

		const [te] = await db.select().from(appSchema.timeEntry).where(eq(appSchema.timeEntry.id, entryId));
		const [ae] = await db.select().from(appSchema.absenceEntry).where(eq(appSchema.absenceEntry.id, absId));

		record(
			"SMOKE-5b:z8-timekeeping-and-absence-pgbouncer",
			te?.timestamp.toISOString() === clockInInstant.toISOString() &&
				te?.utcOffsetMinutes === 60 &&
				ae?.startDate === "2026-07-01" &&
				ae?.endDate === "2026-07-05",
			{
				hostTz: process.env.TZ,
				expectedTs: clockInInstant.toISOString(),
				actualTs: te?.timestamp.toISOString(),
				utcOffsetMinutes: te?.utcOffsetMinutes,
				absenceStartDate: ae?.startDate,
				absenceEndDate: ae?.endDate,
			},
		);

		// 5c. Real Z8 `countBillableSeatsByType(drizzle({ client: reserved }), ...)` on direct ReservedSQL!
		const reserved = await directSql.reserve();
		try {
			// First: unshimmed — proves production caller crashes reading `result.rows[0]`!
			let unshimmedError: string | null = null;
			try {
				const rawPinnedDb = drizzle({ client: reserved as unknown as SQL });
				await countBillableSeatsByType(rawPinnedDb as never, orgId, {
					kioskSeats: false,
					requireEmployeeProfile: true,
				});
			} catch (err) {
				unshimmedError = String(err);
			}

			// Second: with non-enumerable `.rows`/`.rowCount` compat shim on Bun.SQL result arrays
			const shimmedPinnedDb = drizzle({ client: withPgRowsCompat(reserved as unknown as SQL) });
			const seats = await countBillableSeatsByType(shimmedPinnedDb as never, orgId, {
				kioskSeats: false,
				requireEmployeeProfile: true,
			});

			record(
				"SMOKE-5c:z8-countBillableSeatsByType-on-ReservedSQL",
				unshimmedError !== null && seats.full === 1 && seats.kiosk === 0,
				{
					unshimmedError,
					shimmedSeats: seats,
					note: "Unshimmed production `countBillableSeatsByType` crashes on `result.rows[0]`; with `.rows` compat shim (or caller refactor), real Z8 SQL functions + ReservedSQL return exact count.",
				},
			);
		} finally {
			reserved.release();
		}
	} finally {
		await baseSql.close();
		await directSql.close();
	}
}

async function runVitestCompatibilityCheck() {
	// Check whether Node.js (current Vitest runtime) can import `drizzle-orm/bun-sql` vs `bun`!
	const nodeCheck = spawnSync(
		"node",
		[
			"--input-type=module",
			"-e",
			"import('drizzle-orm/bun-sql').then(() => console.log('NODE_OK')).catch((e) => { console.error(e.message); process.exit(1); })",
		],
		{ cwd: process.cwd(), encoding: "utf8" },
	);
	const bunCheck = spawnSync(
		"bun",
		["-e", "import('drizzle-orm/bun-sql').then(() => console.log('BUN_OK'))"],
		{ cwd: process.cwd(), encoding: "utf8" },
	);

	// Test running a real Z8 unit test under `bun --bun vitest` (default forks pool vs --pool=threads)
	const bunVitestForks = spawnSync(
		"bun",
		["--bun", "./node_modules/vitest/vitest.mjs", "run", "--project", "unit", "src/db/postgres-utc.test.ts"],
		{ cwd: process.cwd(), encoding: "utf8" },
	);
	const bunVitestThreads = spawnSync(
		"bun",
		["--bun", "./node_modules/vitest/vitest.mjs", "run", "--pool=threads", "--project", "unit", "src/db/postgres-utc.test.ts"],
		{ cwd: process.cwd(), encoding: "utf8" },
	);

	// Create a disposable sibling DB matching Z8's `approval_workflow_repository_test_*` sentinel
	// and run a representative real Z8 PostgreSQL integration test under `bun --bun vitest --pool=threads`!
	const parsed = new URL(DIRECT_URL);
	const integDbName = "approval_workflow_repository_test_proto2310";
	const adminSql = new SQL({ url: DIRECT_URL, max: 1 });
	try {
		await adminSql.unsafe(`DROP DATABASE IF EXISTS ${integDbName}`);
		await adminSql.unsafe(`CREATE DATABASE ${integDbName}`);
	} finally {
		await adminSql.close();
	}
	const integUrl = new URL(DIRECT_URL);
	integUrl.pathname = `/${integDbName}`;
	await migrateDatabaseWithBoundaryEngine(integUrl.toString());

	const bunVitestInteg = spawnSync(
		"bun",
		[
			"--bun",
			"./node_modules/vitest/vitest.mjs",
			"run",
			"--pool=threads",
			"--project",
			"integration",
			"src/lib/effect/services/billing/billable-seat-count.integration.test.ts",
		],
		{
			cwd: process.cwd(),
			encoding: "utf8",
			env: {
				...process.env,
				POSTGRES_HOST: parsed.hostname,
				POSTGRES_PORT: parsed.port,
				POSTGRES_DB: integDbName,
				POSTGRES_USER: decodeURIComponent(parsed.username),
				POSTGRES_PASSWORD: decodeURIComponent(parsed.password),
				POSTGRES_SSL_MODE: "disable",
				APPROVAL_WORKFLOW_REPOSITORY_TEST_DATABASE_URL: integUrl.toString(),
				APPROVAL_WORKFLOW_REPOSITORY_TEST_SENTINEL: "approval-workflow-repository-test",
			},
		},
	);

	record(
		"SMOKE-5d:drizzle-bun-sql-and-vitest-runtime-boundary",
		bunCheck.status === 0 && bunVitestThreads.status === 0 && bunVitestInteg.status === 0,
		{
			nodeImportExitCode: nodeCheck.status,
			nodeImportError: (nodeCheck.stderr || nodeCheck.stdout).trim().slice(0, 180),
			bunImportExitCode: bunCheck.status,
			bunVitestForksExitCode: bunVitestForks.status,
			bunVitestForksError: (bunVitestForks.stderr || bunVitestForks.stdout)
				.split(/\r?\n/)
				.find((l) => /TypeError:|Error:/.test(l))
				?.trim(),
			bunVitestThreadsUnitExitCode: bunVitestThreads.status,
			bunVitestThreadsIntegrationExitCode: bunVitestInteg.status,
			bunVitestThreadsIntegrationSummary: (bunVitestInteg.stdout || bunVitestInteg.stderr)
				.split(/\r?\n/)
				.filter((l) => /Test Files|Tests|Error|FAIL|PASS|✓/.test(l))
				.slice(-6),
		},
	);
}

await pushRealZ8Schema();
await runBetterAuthAndZ8Smoke();
await runVitestCompatibilityCheck();

console.log(`PROBE5_SUMMARY_JSON:${JSON.stringify(results)}`);
