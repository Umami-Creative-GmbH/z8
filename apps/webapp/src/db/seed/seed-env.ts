/**
 * The seed's only environment access. The seed jobs receive database settings alone, while
 * "@/env" validates the whole application environment (auth secrets, storage) that seeding
 * never uses, so the seed reads exactly these variables and nothing else.
 */
const SEED_ENV_NAMES = [
	"POSTGRES_HOST",
	"POSTGRES_PORT",
	"POSTGRES_DB",
	"POSTGRES_USER",
	"POSTGRES_PASSWORD",
	"POSTGRES_SSL_MODE",
	"POSTGRES_SSL_CA_CERT",
	"POSTGRES_SSL_ROOT_CERT_PATH",
	"POSTGRES_POOL_ACQUISITION_TIMEOUT_MS",
	"PGOPTIONS",
] as const;

export type SeedEnv = Record<(typeof SEED_ENV_NAMES)[number], string | undefined>;

export const SEED_REQUIRED_ENV = [
	"POSTGRES_HOST",
	"POSTGRES_DB",
	"POSTGRES_USER",
	"POSTGRES_PASSWORD",
] as const satisfies readonly (keyof SeedEnv)[];

export function readSeedEnv(source: Record<string, string | undefined> = process.env): SeedEnv {
	return Object.fromEntries(SEED_ENV_NAMES.map((name) => [name, source[name]])) as SeedEnv;
}

export function missingSeedEnv(env: SeedEnv): string[] {
	return SEED_REQUIRED_ENV.filter((name) => !env[name]);
}
