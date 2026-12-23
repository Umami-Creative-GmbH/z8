import { describe, expect, it } from "vitest";
import { missingSeedEnv, readSeedEnv } from "./seed-env";

describe("readSeedEnv", () => {
	it("keeps only the database settings the seed uses", () => {
		const env = readSeedEnv({
			POSTGRES_HOST: "db",
			POSTGRES_PORT: "6432",
			POSTGRES_DB: "z8",
			POSTGRES_USER: "z8",
			POSTGRES_PASSWORD: "secret",
			POSTGRES_SSL_MODE: "require",
			PGOPTIONS: "-c timezone=UTC",
			BETTER_AUTH_SECRET: "not-for-the-seed",
		});

		expect(env).toEqual({
			POSTGRES_HOST: "db",
			POSTGRES_PORT: "6432",
			POSTGRES_DB: "z8",
			POSTGRES_USER: "z8",
			POSTGRES_PASSWORD: "secret",
			POSTGRES_SSL_MODE: "require",
			POSTGRES_SSL_CA_CERT: undefined,
			POSTGRES_SSL_ROOT_CERT_PATH: undefined,
			POSTGRES_POOL_ACQUISITION_TIMEOUT_MS: undefined,
			PGOPTIONS: "-c timezone=UTC",
		});
	});

	it("names the required settings that are missing or empty", () => {
		expect(missingSeedEnv(readSeedEnv({ POSTGRES_HOST: "db", POSTGRES_DB: "" }))).toEqual([
			"POSTGRES_DB",
			"POSTGRES_USER",
			"POSTGRES_PASSWORD",
		]);
	});
});
