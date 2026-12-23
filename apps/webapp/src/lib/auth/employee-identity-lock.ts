import { sql } from "drizzle-orm";
import type { db as appDb } from "@/db";
import { extractPostgresErrorDetails } from "@/db/postgres-error";

type EmployeeIdentityLockClient = Pick<typeof appDb, "execute">;
const employeeIdentityConflictMessage =
	"Employee identity already exists in organization";
const employeeIdentityUniqueIndex = "employee_organizationId_userId_unique_idx";

export function isEmployeeIdentityConflict(error: unknown): boolean {
	const details = extractPostgresErrorDetails(error);
	return (
		details?.sqlState === "23505" &&
		(details.message === employeeIdentityConflictMessage ||
			details.constraint === employeeIdentityUniqueIndex)
	);
}

export async function acquireEmployeeIdentityLock(
	dbClient: EmployeeIdentityLockClient,
	input: { organizationId: string; normalizedEmail: string },
) {
	// jsonb_build_array cannot infer the types of bound parameters.
	await dbClient.execute(sql`
		select pg_advisory_xact_lock(
			hashtextextended(jsonb_build_array(${input.organizationId}::text, ${input.normalizedEmail}::text)::text, 0)
		)
	`);
}
