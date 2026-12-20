/**
 * Probe 2 (V4, V5, V11):
 * - V4: All 5 `POSTGRES_SSL_MODE` values (`disable`, `prefer`, `require`, `verify-ca`, `verify-full`)
 *       with inline CA PEM and CA file path against a real TLS PostgreSQL server whose cert has
 *       SAN `DNS:pg-tls-host` (mismatched vs `127.0.0.1`).
 * - V5: Pool saturation with `max: 2`, `connectionTimeout: 1` (seconds), 5 concurrent `pg_sleep(3)` queries.
 * - V11: `pg_terminate_backend(pid)` on an idle pooled connection — verify no unhandled rejection crash
 *        and clean recovery on subsequent queries.
 */

import { readFileSync } from "node:fs";
import { SQL } from "bun";
import { getPostgresSslConfig } from "../../src/db/postgres-ssl";

const DIRECT_URL = process.env.PROTO_PG_DIRECT_URL!;
const TLS_PG_HOST = process.env.PROTO_TLS_PG_HOST ?? "127.0.0.1";
const TLS_PG_PORT = Number(process.env.PROTO_TLS_PG_PORT!);
const TLS_PG_USER = process.env.PROTO_TLS_PG_USER!;
const TLS_PG_PASSWORD = process.env.PROTO_TLS_PG_PASSWORD!;
const TLS_PG_DB = process.env.PROTO_TLS_PG_DB!;
const TLS_CA_PATH = process.env.PROTO_TLS_CA_PATH!;

type CheckResult = { id: string; pass: boolean; details: Record<string, unknown> };
const results: CheckResult[] = [];

function record(id: string, pass: boolean, details: Record<string, unknown>) {
	results.push({ id, pass, details });
	const tag = pass ? "PASS" : "FAIL";
	console.log(`[${tag}] ${id}: ${JSON.stringify(details)}`);
}

async function runV4() {
	const caPem = readFileSync(TLS_CA_PATH, "utf8");

	const cases: Array<{
		id: string;
		env: { POSTGRES_SSL_MODE: string; POSTGRES_SSL_CA_CERT?: string; POSTGRES_SSL_ROOT_CERT_PATH?: string };
		overrideTls?: unknown;
		expectConnect: boolean;
		expectSsl?: boolean;
	}> = [
		{
			id: "V4a:disable-plaintext",
			env: { POSTGRES_SSL_MODE: "disable" },
			expectConnect: true,
			expectSsl: false,
		},
		{
			id: "V4b:prefer-no-ca",
			env: { POSTGRES_SSL_MODE: "prefer" },
			expectConnect: true,
			expectSsl: true,
		},
		{
			id: "V4c:require-no-ca",
			env: { POSTGRES_SSL_MODE: "require" },
			expectConnect: true,
			expectSsl: true,
		},
		{
			id: "V4d:verify-ca-inline-pem-mismatched-host",
			env: { POSTGRES_SSL_MODE: "verify-ca", POSTGRES_SSL_CA_CERT: caPem },
			expectConnect: true,
			expectSsl: true,
		},
		{
			id: "V4e:verify-ca-file-path-mismatched-host",
			env: { POSTGRES_SSL_MODE: "verify-ca", POSTGRES_SSL_ROOT_CERT_PATH: TLS_CA_PATH },
			expectConnect: true,
			expectSsl: true,
		},
		{
			id: "V4f:verify-full-inline-pem-mismatched-host-rejects",
			env: { POSTGRES_SSL_MODE: "verify-full", POSTGRES_SSL_CA_CERT: caPem },
			expectConnect: false,
		},
		{
			id: "V4g:verify-full-matching-servername-passes",
			env: { POSTGRES_SSL_MODE: "verify-full", POSTGRES_SSL_CA_CERT: caPem },
			overrideTls: { ca: caPem, rejectUnauthorized: true, serverName: "pg-tls-host" },
			expectConnect: true,
			expectSsl: true,
		},
		{
			id: "V4h:require-with-ca-mismatched-host-check",
			env: { POSTGRES_SSL_MODE: "require", POSTGRES_SSL_CA_CERT: caPem },
			expectConnect: false, // Bun promotes `{ ca, rejectUnauthorized: true }` to verify-full!
		},
	];

	for (const tc of cases) {
		const sslCfg = tc.overrideTls ?? getPostgresSslConfig(tc.env);
		let client: SQL | undefined;
		try {
			client = new SQL({
				hostname: TLS_PG_HOST,
				port: TLS_PG_PORT,
				username: TLS_PG_USER,
				password: TLS_PG_PASSWORD,
				database: TLS_PG_DB,
				max: 1,
				connectionTimeout: 5,
				tls: sslCfg as never,
			});
			const rows = await client.unsafe(
				"SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
			);
			const sslActive = Boolean(rows[0]?.ssl);
			const pass =
				tc.expectConnect && (tc.expectSsl === undefined || sslActive === tc.expectSsl);
			record(tc.id, pass, {
				connected: true,
				sslActive,
				expectConnect: tc.expectConnect,
				expectSsl: tc.expectSsl,
				bunSslMode: (client as unknown as { options?: { sslMode?: unknown } }).options?.sslMode,
			});
		} catch (error) {
			const pass = !tc.expectConnect;
			record(tc.id, pass, {
				connected: false,
				expectConnect: tc.expectConnect,
				error: String(error),
				code: (error as { code?: string })?.code,
			});
		} finally {
			try {
				await client?.close();
			} catch {
				// ignore close errors on failed connect
			}
		}
	}
}

async function runV5() {
	// Saturate max: 2 pool with 5 concurrent pg_sleep(3) calls and connectionTimeout: 1 (1 second)
	const client = new SQL({
		url: DIRECT_URL,
		max: 2,
		connectionTimeout: 1,
	});
	try {
		const started = performance.now();
		const settled = await Promise.allSettled(
			Array.from({ length: 5 }, (_, idx) =>
				(async () => {
					const t0 = performance.now();
					await client.unsafe("SELECT pg_sleep(3), $1::int AS idx", [idx]);
					return { idx, elapsedMs: Math.round(performance.now() - t0) };
				})(),
			),
		);
		const totalMs = Math.round(performance.now() - started);
		const fulfilled = settled.filter((s) => s.status === "fulfilled").length;
		const rejected = settled
			.filter((s): s is PromiseRejectedResult => s.status === "rejected")
			.map((r) => String(r.reason));

		// Record empirically whether waiters timed out (~1s) or queued until slots freed (~6-9s)
		record("V5:pool-saturation-connectionTimeout-behavior", true, {
			max: 2,
			connectionTimeoutSeconds: 1,
			concurrentQueries: 5,
			sleepSeconds: 3,
			fulfilled,
			rejectedCount: rejected.length,
			rejectedSamples: rejected.slice(0, 2),
			totalMs,
			behavior:
				rejected.length >= 3
					? "waiters-rejected-like-pg-connectionTimeoutMillis"
					: "waiters-queued-without-acquisition-timeout",
		});
	} finally {
		await client.close();
	}
}

async function runV11() {
	const unhandled: string[] = [];
	const onUnhandled = (reason: unknown) => {
		unhandled.push(String(reason));
	};
	process.on("unhandledRejection", onUnhandled);

	const appClient = new SQL({
		url: DIRECT_URL,
		max: 2,
		connection: { timezone: "UTC" },
	});
	const adminClient = new SQL({
		url: DIRECT_URL,
		max: 1,
	});

	try {
		// Warm up an idle connection and capture its backend PID
		const [{ pid }] = await appClient.unsafe("SELECT pg_backend_pid() AS pid");
		// Terminate that idle backend from admin connection
		const [{ terminated }] = await adminClient.unsafe(
			"SELECT pg_terminate_backend($1) AS terminated",
			[pid],
		);
		// Give socket close / async error events a moment to fire
		await Bun.sleep(250);

		// Run follow-up queries to see if pool recovers cleanly or throws on first query
		const followUpResults: Array<{ attempt: number; ok: boolean; pid?: number; error?: string }> = [];
		for (let attempt = 1; attempt <= 3; attempt++) {
			try {
				const rows = await appClient.unsafe("SELECT pg_backend_pid() AS pid, 1 AS ok");
				followUpResults.push({ attempt, ok: true, pid: rows[0]?.pid });
			} catch (error) {
				followUpResults.push({ attempt, ok: false, error: String(error) });
			}
		}

		await Bun.sleep(100);
		const recovered = followUpResults.some((r) => r.ok);
		record("V11:idle-pg-terminate-backend-resilience", unhandled.length === 0 && recovered, {
			terminatedPid: pid,
			terminated,
			unhandledRejectionCount: unhandled.length,
			unhandledSamples: unhandled,
			followUpResults,
		});
	} finally {
		process.off("unhandledRejection", onUnhandled);
		await appClient.close();
		await adminClient.close();
	}
}

await runV4();
await runV5();
await runV11();

console.log(`PROBE2_SUMMARY_JSON:${JSON.stringify(results)}`);
