import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getPostgresPoolAcquisitionTimeout } from "../postgres-pool-config";
import { getPostgresSslConfig } from "../postgres-ssl";
import { configurePostgresUtcTypes, withUtcPostgresSession } from "../postgres-utc";
import * as schema from "../schema";
import { refuseConnectionsInUnitTestProject } from "../unit-project-guard";

/**
 * The seed connects with the POSTGRES_* settings alone. It reads process.env rather than
 * "@/env": the seed jobs receive only database settings, while "@/env" validates the whole
 * application environment (auth secrets, storage) that seeding never uses.
 */
export const SEED_REQUIRED_ENV = [
	"POSTGRES_HOST",
	"POSTGRES_DB",
	"POSTGRES_USER",
	"POSTGRES_PASSWORD",
] as const;

export function missingSeedEnv(env: NodeJS.ProcessEnv = process.env): string[] {
	return SEED_REQUIRED_ENV.filter((name) => !env[name]);
}

export function createSeedDatabase(env: NodeJS.ProcessEnv = process.env) {
	configurePostgresUtcTypes();
	const pool = new Pool(
		refuseConnectionsInUnitTestProject(
			withUtcPostgresSession({
				host: env.POSTGRES_HOST,
				port: Number(env.POSTGRES_PORT || 5432),
				database: env.POSTGRES_DB,
				user: env.POSTGRES_USER,
				password: env.POSTGRES_PASSWORD,
				ssl: getPostgresSslConfig(),
				options: env.PGOPTIONS,
				max: 1,
				connectionTimeoutMillis: getPostgresPoolAcquisitionTimeout({
					POSTGRES_POOL_ACQUISITION_TIMEOUT_MS: env.POSTGRES_POOL_ACQUISITION_TIMEOUT_MS,
				}),
			}),
		),
	);
	return { db: drizzle({ client: pool, schema }), close: () => pool.end() };
}

export type SeedDatabase = ReturnType<typeof createSeedDatabase>["db"];
