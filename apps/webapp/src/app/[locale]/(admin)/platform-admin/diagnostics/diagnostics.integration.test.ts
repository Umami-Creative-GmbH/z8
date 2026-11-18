import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import {
	collectPlatformDiagnostics,
	defaultPlatformDiagnosticsDependencies,
} from "@/lib/platform-diagnostics";
import { integrationAdminPool } from "@/test/integration-database";

// Actual PostgreSQL read boundary; queue/provider behavior is explicitly outside this test.
const marker = `synthetic-diagnostics-${randomUUID()}`;
const collect = () =>
	collectPlatformDiagnostics({
		...defaultPlatformDiagnosticsDependencies,
		checkQueue: async () => false,
		getQueueSummary: async () => {
			throw new Error("No queue provider certification");
		},
	});

afterAll(async () => {
	await integrationAdminPool().query(
		"delete from system_config where key='cookie_consent_script' and value=$1",
		[marker],
	);
});

it("reads actual missing and configured deployment evidence without exposing the stored value", async () => {
	const pool = integrationAdminPool();
	const existing = await pool.query(
		"select key from system_config where key='cookie_consent_script'",
	);
	expect(existing.rowCount).toBe(0);
	const missing = await collect();
	expect(missing.configuration.find((item) => item.title === "Cookie consent script")?.value).toBe(
		"Not configured",
	);
	await pool.query(
		"insert into system_config (key,value,updated_at) values ('cookie_consent_script',$1,now())",
		[marker],
	);
	const configured = await collect();
	expect(
		configured.configuration.find((item) => item.title === "Cookie consent script")?.value,
	).toBe("Configured");
	expect(JSON.stringify(configured).includes(marker)).toBe(false);
	expect(configured.health.find((item) => item.title === "Database")?.value).toBe("Connected");
	expect(configured.health.find((item) => item.title === "Queue / Redis")?.value).toBe(
		"Unavailable",
	);
});
