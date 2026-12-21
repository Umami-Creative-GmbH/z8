import { describe, expect, it } from "vitest";
import { createSeedDatabase } from "./seed-database";
import { readSeedEnv } from "./seed-env";

describe("createSeedDatabase", () => {
	it("takes its TLS settings from the seed environment it is given", async () => {
		const { db, close } = createSeedDatabase(
			readSeedEnv({
				POSTGRES_HOST: "db",
				POSTGRES_DB: "z8",
				POSTGRES_USER: "z8",
				POSTGRES_PASSWORD: "secret",
				POSTGRES_SSL_MODE: "require",
			}),
		);
		try {
			// No connection is opened: the pool only records its configuration.
			expect(db.$client.options.ssl).toEqual({ rejectUnauthorized: false });
			expect(db.$client.options.max).toBe(1);
		} finally {
			await close();
		}
	});
});
