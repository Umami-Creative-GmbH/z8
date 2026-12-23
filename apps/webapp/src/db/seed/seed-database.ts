import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getPostgresPoolAcquisitionTimeout } from "../postgres-pool-config";
import { getPostgresSslConfig } from "../postgres-ssl";
import { configurePostgresUtcTypes, withUtcPostgresSession } from "../postgres-utc";
import * as schema from "../schema";
import { refuseConnectionsInUnitTestProject } from "../unit-project-guard";
import type { SeedEnv } from "./seed-env";

/** A single-connection pool from the seed's database settings (see seed-env.ts). */
export function createSeedDatabase(env: SeedEnv) {
	configurePostgresUtcTypes();
	const pool = new Pool(
		refuseConnectionsInUnitTestProject(
			withUtcPostgresSession({
				host: env.POSTGRES_HOST,
				port: Number(env.POSTGRES_PORT || 5432),
				database: env.POSTGRES_DB,
				user: env.POSTGRES_USER,
				password: env.POSTGRES_PASSWORD,
				ssl: getPostgresSslConfig({
					POSTGRES_SSL_MODE: env.POSTGRES_SSL_MODE,
					POSTGRES_SSL_CA_CERT: env.POSTGRES_SSL_CA_CERT,
					POSTGRES_SSL_ROOT_CERT_PATH: env.POSTGRES_SSL_ROOT_CERT_PATH,
				}),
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
