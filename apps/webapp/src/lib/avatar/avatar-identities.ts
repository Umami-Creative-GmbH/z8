import { and, eq, inArray, or } from "drizzle-orm";
import { member, user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { type AvatarIdentityMap, isEmployeeIdShaped } from "./avatar-directory";

/**
 * The people of one organization that `ids` name, keyed by the id each was
 * asked for with. An id is a user id or an employee id; one that names no
 * employee or member of the organization is left out, so a caller learns
 * nothing about people elsewhere.
 */
export async function readAvatarIdentities(
	db: Pick<DatabaseClient, "select">,
	input: { organizationId: string; ids: readonly string[] },
): Promise<AvatarIdentityMap> {
	const ids = [...new Set(input.ids)];
	if (ids.length === 0) return {};
	// Comparing the employee id column with anything but a UUID is a query error.
	const employeeIds = ids.filter(isEmployeeIdShaped);

	// One after another: `db` may be a transaction, which is one connection.
	const employeeRows = await db
		.select({ employeeId: employee.id, userId: employee.userId, image: user.image })
		.from(employee)
		.innerJoin(user, eq(employee.userId, user.id))
		.where(
			and(
				eq(employee.organizationId, input.organizationId),
				or(
					inArray(employee.userId, ids),
					employeeIds.length > 0 ? inArray(employee.id, employeeIds) : undefined,
				),
			),
		);
	// An owner or admin may have no employee record.
	const memberRows = await db
		.select({ userId: member.userId, image: user.image })
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		.where(and(eq(member.organizationId, input.organizationId), inArray(member.userId, ids)));

	const wanted = new Set(ids);
	const found: AvatarIdentityMap = {};
	for (const row of memberRows) {
		found[row.userId] = { userId: row.userId, image: row.image };
	}
	for (const row of employeeRows) {
		const identity = { userId: row.userId, image: row.image };
		if (wanted.has(row.employeeId)) found[row.employeeId] = identity;
		if (wanted.has(row.userId)) found[row.userId] = identity;
	}
	return found;
}
