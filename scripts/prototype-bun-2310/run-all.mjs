/**
 * Single-command runner for Wayfinder #2310 prototype probes.
 *
 * Usage:
 *   bun scripts/prototype-bun-2310/run-all.mjs
 *
 * Spins up disposable, label-owned Docker containers:
 *   - PostgreSQL 18 (`postgres:18-alpine`) with scram-sha-256 + self-signed TLS (SAN: DNS:pg-tls-host)
 *   - PgBouncer (`edoburu/pgbouncer:latest`) matching Z8 `deploy/compose/docker-compose.yml`
 *     (`POOL_MODE=transaction`, `IGNORE_STARTUP_PARAMETERS=extra_float_digits`, `AUTH_TYPE=scram-sha-256`)
 * Runs Probes 1-5 under Bun 1.5.0 (including TZ=America/New_York and TZ=Europe/Berlin),
 * prints consolidated summary, and tears down all containers/networks/temp certs in `finally`.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SQL } from "bun";

const SUFFIX = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const OWNER_LABEL = `z8.prototype-2310=${SUFFIX}`;
const NET_NAME = `z8_proto_2310_net_${SUFFIX}`;
const PG_CONTAINER = `z8_proto_2310_pg_${SUFFIX}`;
const PGB_CONTAINER = `z8_proto_2310_pgb_${SUFFIX}`;
const PG_USER = "z8proto";
const PG_PASS = `Proto2310Pass_${SUFFIX}`;
const PG_DB = "z8_proto_2310";

const certDir = mkdtempSync(path.join(tmpdir(), "z8-proto-2310-tls-"));

function run(cmd, args, opts = {}) {
	const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
	if (res.status !== 0 && !opts.allowFail) {
		throw new Error(
			`Command failed (${res.status}): ${cmd} ${args.join(" ")}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
		);
	}
	return res;
}

async function waitForPort(label, checkFn, maxAttempts = 40) {
	for (let i = 1; i <= maxAttempts; i++) {
		if (await checkFn()) {
			console.log(`[setup] ${label} is ready (attempt ${i})`);
			return;
		}
		await Bun.sleep(500);
	}
	throw new Error(`${label} did not become ready in time`);
}

async function probeHostSql(url) {
	const c = new SQL({ url, max: 1, prepare: false, connectionTimeout: 2 });
	try {
		await c.unsafe("SELECT 1");
		return true;
	} catch {
		return false;
	} finally {
		await c.close().catch(() => {});
	}
}

function runProbe(label, scriptPath, env) {
	console.log(`\n==================== ${label} ====================`);
	const res = spawnSync("bun", [path.resolve(scriptPath)], {
		cwd: path.resolve("apps/webapp"),
		env: { ...process.env, ...env },
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (res.stdout) process.stdout.write(res.stdout);
	if (res.stderr) process.stderr.write(res.stderr);
	if (res.status !== 0) {
		console.error(`[ERROR] ${label} exited with code ${res.status}`);
	}
	const summaryLine = (res.stdout || "")
		.split(/\r?\n/)
		.find((line) => /^PROBE\d+_SUMMARY_JSON:/.test(line));
	if (!summaryLine) {
		return [{ id: `${label}:runner-crash`, pass: false, details: { exitCode: res.status } }];
	}
	return JSON.parse(summaryLine.replace(/^PROBE\d+_SUMMARY_JSON:/, ""));
}

const allResults = [];

try {
	console.log(`[setup] Creating disposable Docker network: ${NET_NAME}`);
	run("docker", ["network", "create", "--label", OWNER_LABEL, NET_NAME]);

	// Generate self-signed CA + server cert with SAN=DNS:pg-tls-host (deliberately NOT 127.0.0.1)
	// inside a throwaway alpine container using postgres:18-alpine's openssl so Windows needs no openssl binary!
	console.log("[setup] Generating disposable TLS CA and server cert (SAN=DNS:pg-tls-host)...");
	const certGenScript = [
		"set -e",
		"openssl req -x509 -newkey rsa:2048 -nodes -keyout /certs/ca.key -out /certs/ca.crt -days 2 -subj '/CN=Z8-Proto-2310-CA'",
		"openssl req -newkey rsa:2048 -nodes -keyout /certs/server.key -out /certs/server.csr -subj '/CN=pg-tls-host'",
		"echo 'subjectAltName=DNS:pg-tls-host' > /certs/ext.cnf",
		"openssl x509 -req -in /certs/server.csr -CA /certs/ca.crt -CAkey /certs/ca.key -CAcreateserial -out /certs/server.crt -days 2 -extfile /certs/ext.cnf",
		"chmod 600 /certs/server.key && chmod 644 /certs/server.crt /certs/ca.crt",
	].join(" && ");

	run("docker", [
		"run",
		"--rm",
		"--entrypoint",
		"sh",
		"-v",
		`${certDir}:/certs`,
		"postgres:17",
		"-c",
		certGenScript,
	]);

	// Start PostgreSQL 18 with TLS enabled AND scram-sha-256 auth (matching Z8 Compose)
	// Note: copy certs inside container with chown postgres:postgres so PG accepts key permissions on Windows bind mounts!
	console.log(`[setup] Starting PostgreSQL 18 container: ${PG_CONTAINER}`);
	const pgInitCmd = [
		"cp /mnt-certs/server.crt /tmp/server.crt",
		"cp /mnt-certs/server.key /tmp/server.key",
		"cp /mnt-certs/ca.crt /tmp/ca.crt",
		"chown postgres:postgres /tmp/server.crt /tmp/server.key /tmp/ca.crt",
		"chmod 600 /tmp/server.key",
		"exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key -c ssl_ca_file=/tmp/ca.crt -c password_encryption=scram-sha-256",
	].join(" && ");

	run("docker", [
		"run",
		"-d",
		"--name",
		PG_CONTAINER,
		"--network",
		NET_NAME,
		"--network-alias",
		"db",
		"--label",
		OWNER_LABEL,
		"-e",
		"TZ=UTC",
		"-e",
		`POSTGRES_USER=${PG_USER}`,
		"-e",
		`POSTGRES_PASSWORD=${PG_PASS}`,
		"-e",
		`POSTGRES_DB=${PG_DB}`,
		"-e",
		"POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256",
		"-v",
		`${certDir}:/mnt-certs:ro`,
		"-p",
		"127.0.0.1::5432",
		"--entrypoint",
		"sh",
		"postgres:18-alpine",
		"-c",
		pgInitCmd,
	]);

	await waitForPort("PostgreSQL 18", () => {
		const r = run("docker", ["exec", PG_CONTAINER, "pg_isready", "-U", PG_USER, "-d", PG_DB], {
			allowFail: true,
		});
		return r.status === 0;
	});

	const pgHostPort = run("docker", [
		"inspect",
		"--format",
		'{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
		PG_CONTAINER,
	]).stdout.trim();

	// Start PgBouncer matching deploy/compose/docker-compose.yml
	console.log(`[setup] Starting PgBouncer (POOL_MODE=transaction): ${PGB_CONTAINER}`);
	run("docker", [
		"run",
		"-d",
		"--name",
		PGB_CONTAINER,
		"--network",
		NET_NAME,
		"--label",
		OWNER_LABEL,
		"-e",
		"DB_HOST=db",
		"-e",
		"DB_PORT=5432",
		"-e",
		`DB_USER=${PG_USER}`,
		"-e",
		`DB_PASSWORD=${PG_PASS}`,
		"-e",
		`DB_NAME=${PG_DB}`,
		"-e",
		"LISTEN_PORT=5432",
		"-e",
		"POOL_MODE=transaction",
		"-e",
		"MAX_CLIENT_CONN=1000",
		"-e",
		"DEFAULT_POOL_SIZE=50",
		"-e",
		"MIN_POOL_SIZE=10",
		"-e",
		"RESERVE_POOL_SIZE=10",
		"-e",
		"IGNORE_STARTUP_PARAMETERS=extra_float_digits",
		"-e",
		"AUTH_TYPE=scram-sha-256",
		"-p",
		"127.0.0.1::5432",
		"edoburu/pgbouncer:latest",
	]);

	const pgbHostPort = run("docker", [
		"inspect",
		"--format",
		'{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
		PGB_CONTAINER,
	]).stdout.trim();

	const directUrl = `postgresql://${PG_USER}:${PG_PASS}@127.0.0.1:${pgHostPort}/${PG_DB}`;
	const pgbouncerUrl = `postgresql://${PG_USER}:${PG_PASS}@127.0.0.1:${pgbHostPort}/${PG_DB}`;
	const caPath = path.join(certDir, "ca.crt");

	await waitForPort("Direct PG (host loopback)", () => probeHostSql(directUrl));
	await waitForPort("PgBouncer (host loopback)", () => probeHostSql(pgbouncerUrl));

	const commonEnv = {
		PROTO_PG_DIRECT_URL: directUrl,
		PROTO_PGBOUNCER_URL: pgbouncerUrl,
		PROTO_TLS_PG_HOST: "127.0.0.1",
		PROTO_TLS_PG_PORT: pgHostPort,
		PROTO_TLS_PG_USER: PG_USER,
		PROTO_TLS_PG_PASSWORD: PG_PASS,
		PROTO_TLS_PG_DB: PG_DB,
		PROTO_TLS_CA_PATH: caPath,
	};

	console.log(`[setup] Direct PG: 127.0.0.1:${pgHostPort}, PgBouncer: 127.0.0.1:${pgbHostPort}`);

	// Probe 1 in TWO non-UTC host timezones: America/New_York and Europe/Berlin
	allResults.push(
		...runProbe("Probe 1 (TZ=America/New_York)", "apps/webapp/scripts/prototype-bun-2310/probe-1-utc-and-types.ts", {
			...commonEnv,
			TZ: "America/New_York",
		}),
	);
	allResults.push(
		...runProbe("Probe 1 (TZ=Europe/Berlin)", "apps/webapp/scripts/prototype-bun-2310/probe-1-utc-and-types.ts", {
			...commonEnv,
			TZ: "Europe/Berlin",
		}),
	);

	// Probe 2: TLS, pool saturation, pg_terminate_backend
	allResults.push(
		...runProbe("Probe 2 (TLS, Pool Saturation, Crash Resilience)", "apps/webapp/scripts/prototype-bun-2310/probe-2-tls-and-pool.ts", {
			...commonEnv,
			TZ: "America/New_York",
		}),
	);

	// Probe 3: Advisory locks, ReservedSQL.close(), drizzle({ client: reserved }), PgBouncer tx-mode hazard
	allResults.push(
		...runProbe("Probe 3 (Advisory Locks & ReservedSQL)", "apps/webapp/scripts/prototype-bun-2310/probe-3-advisory-locks.ts", {
			...commonEnv,
			TZ: "America/New_York",
		}),
	);

	// Probe 4: SQLSTATE errors, db.execute() shapes, OTel/io() instrumented wrapper
	allResults.push(
		...runProbe("Probe 4 (Errors, Result Shapes, OTel Wrapper)", "apps/webapp/scripts/prototype-bun-2310/probe-4-errors-shapes-otel.ts", {
			...commonEnv,
			TZ: "America/New_York",
		}),
	);

	// Probe 5: Better Auth drizzleAdapter + Z8 schemas + countBillableSeatsByType + Vitest boundary
	allResults.push(
		...runProbe("Probe 5 (Better Auth & Z8 Smoke)", "apps/webapp/scripts/prototype-bun-2310/probe-5-better-auth-and-z8-smoke.ts", {
			...commonEnv,
			TZ: "America/New_York",
		}),
	);

	console.log("\n==================== CONSOLIDATED SUMMARY ====================");
	const passed = allResults.filter((r) => r.pass).length;
	const failed = allResults.filter((r) => !r.pass);
	console.log(`Total checks: ${allResults.length} | Passed: ${passed} | Failed: ${failed.length}`);
	if (failed.length > 0) {
		console.log("Failed checks:");
		for (const f of failed) {
			console.log(`  - ${f.id}: ${JSON.stringify(f.details)}`);
		}
	}
} finally {
	console.log("\n[cleanup] Removing disposable Docker containers, network, and temp certs...");
	run("docker", ["rm", "-f", "-v", PGB_CONTAINER], { allowFail: true });
	run("docker", ["rm", "-f", "-v", PG_CONTAINER], { allowFail: true });
	run("docker", ["network", "rm", NET_NAME], { allowFail: true });
	try {
		rmSync(certDir, { recursive: true, force: true });
	} catch {
		// ignore
	}
	console.log("[cleanup] Done.");
}
