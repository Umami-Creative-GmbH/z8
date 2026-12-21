import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// Set the parent process timezone before test workers are started.
process.env.TZ ||= "UTC";

export default defineConfig({
	test: {
		globals: true,
		environment: "node",
		// Bun runs Vitest (`bun --bun vitest`); its worker threads are the supported pool.
		pool: "threads",
		env: {
			BETTER_AUTH_SECRET: "test-secret-value-with-at-least-32-characters",
			SCIM_CREDENTIAL_HASH_SECRET: "test-scim-credential-hash-secret-value",
			SKIP_ENV_VALIDATION: "true",
		},
		alias: {
			"@/data/licenses.json": path.resolve(__dirname, "./src/test/licenses.ts"),
			"@": path.resolve(__dirname, "./src"),
			"@/db": path.resolve(__dirname, "./src/db"),
			"@/lib": path.resolve(__dirname, "./src/lib"),
			"server-only": path.resolve(__dirname, "./src/test/server-only.ts"),
		},
		// Suites are discovered by suffix: a new `*.integration.test.ts` runs
		// against PostgreSQL with no registration anywhere else.
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					// Full-suite runs share the machine with other agents, which pushes
					// CPU-heavy cases past the 5s default. A larger bound keeps those
					// cases passing without masking real hangs (#2094).
					testTimeout: 20_000,
					// Resolve Next subpath imports in next-intl through Vite on Windows.
					server: { deps: { inline: ["next-intl"] } },
					include: ["src/**/*.test.{ts,tsx}"],
					exclude: [...configDefaults.exclude, "**/*.integration.test.ts"],
					env: { Z8_TEST_PROJECT: "unit" },
					// Fails a test whose code reached the real @/db pool (see src/db/unit-project-guard.ts).
					setupFiles: ["./src/test/unit-setup.ts"],
				},
			},
			{
				extends: true,
				test: {
					name: "integration",
					include: ["src/**/*.integration.test.ts"],
					fileParallelism: false,
					// Binds @/db, verifies the disposable database (failing, never
					// skipping, without one) and closes the pools of every suite.
					setupFiles: ["./src/test/integration-setup.ts"],
					env: {
						Z8_TEST_PROJECT: "integration",
						TZ: "UTC",
						PGOPTIONS: "-c statement_timeout=15000 -c timezone=UTC",
					},
				},
			},
		],
	},
});
