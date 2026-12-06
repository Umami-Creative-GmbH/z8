/**
 * Whether the employee is the organization's, for every read and write of maternity protection data
 * (#2223). That an employee has protection records is itself confidential, so the refusal of one
 * outside the organization names no employee, and passes `withoutBoundValues` as it is.
 */
import { NotFoundError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadEmployeeInOrganization } from "../employee-scope";

/** `loadEmployeeInOrganization`, its `NotFoundError` without the employee's id. */
export async function loadEmployeeNamingNone(
	db: Pick<DatabaseClient, "select">,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<void> {
	try {
		await loadEmployeeInOrganization(db, scope);
	} catch (error) {
		if (!(error instanceof NotFoundError)) throw error;
		throw new NotFoundError({ message: error.message, entityType: error.entityType });
	}
}
