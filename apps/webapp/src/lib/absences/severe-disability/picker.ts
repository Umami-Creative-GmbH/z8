import "server-only";

import { eq } from "drizzle-orm";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { buildAuthUserDisplayName } from "@/lib/auth/derived-user-name";
import { isFormerEmployee } from "@/lib/employee-lifecycle/current-roster";
import { holdsSevereDisabilityPermission } from "./access";
import type { SevereDisabilityDependencies } from "./severe-disability";

/** One employee as the picker names them (#2160): never allowance, balance or record data. */
export type SevereDisabilityPickerEmployee = {
	employeeId: string;
	name: string;
	employeeNumber: string | null;
	/** False for a former employee, whose record HR may still need to review. */
	isCurrent: boolean;
};

/**
 * The organization's employees, for a holder of the severe disability permission to pick whose
 * card to open (#2160, spec #2062). Null without the permission. It reads only `employee` and
 * `user`, never the record, so the list cannot tell who has one. Custom roles carry no scope,
 * so the permission covers the whole organization and so does the list.
 */
export async function listSevereDisabilityPickerEmployees(
	input: { organizationId: string; actorUserId: string },
	dependencies: Pick<SevereDisabilityDependencies, "database">,
): Promise<SevereDisabilityPickerEmployee[] | null> {
	const { database } = dependencies;
	const holds = await holdsSevereDisabilityPermission(database, {
		organizationId: input.organizationId,
		userId: input.actorUserId,
	});
	if (!holds) return null;
	const rows = await database
		.select({
			employeeId: employee.id,
			employeeNumber: employee.employeeNumber,
			isFormer: isFormerEmployee(),
			name: user.name,
			firstName: user.firstName,
			lastName: user.lastName,
			email: user.email,
		})
		.from(employee)
		.innerJoin(user, eq(user.id, employee.userId))
		.where(eq(employee.organizationId, input.organizationId));
	return rows
		.map((row) => ({
			employeeId: row.employeeId,
			name: buildAuthUserDisplayName(row),
			employeeNumber: row.employeeNumber,
			isCurrent: !row.isFormer,
		}))
		.sort(
			(left, right) =>
				left.name.localeCompare(right.name) || left.employeeId.localeCompare(right.employeeId),
		);
}
