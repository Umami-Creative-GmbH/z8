import { defineConfig } from "drizzle-kit";
import { getPostgresSslConfig } from "./src/db/postgres-ssl";
import { withUtcPostgresSession } from "./src/db/postgres-utc";

process.env.TZ ||= "UTC";
const postgresOptions = withUtcPostgresSession({ options: process.env.PGOPTIONS }).options;
process.env.PGOPTIONS = postgresOptions;

export default defineConfig({
	out: "./drizzle",
	schema: [
		"./src/db/auth-schema.ts",
		"./src/db/schema/index.ts",
		// Outside the barrel so `db.query`'s relational type stays below TypeScript's
		// instantiation depth limit (TS2589 in work-balance/adjustments/store.ts, #1995).
		"./src/db/schema/contractor-profile.ts",
		"./src/db/schema/contractor-compensation.ts",
		// The personal details module's tables (#2069), outside the barrel for the same reason.
		"./src/db/schema/personal-details.ts",
		// The emergency contacts module's tables (#2110), outside the barrel for the same reason.
		"./src/db/schema/emergency-contacts.ts",
		// The severe disability module's table (#2138), outside the barrel for the same reason.
		"./src/db/schema/severe-disability.ts",
	],
	dialect: "postgresql",
	dbCredentials: {
		host: process.env.POSTGRES_HOST!,
		port: Number(process.env.POSTGRES_PORT!),
		database: process.env.POSTGRES_DB!,
		user: process.env.POSTGRES_USER!,
		password: process.env.POSTGRES_PASSWORD!,
		ssl: getPostgresSslConfig(),
	},
});
