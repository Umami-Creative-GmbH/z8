import "server-only";

import { eq } from "drizzle-orm";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { buildAuthUserName } from "@/lib/auth/derived-user-name";
import { onCurrentRoster } from "@/lib/employee-lifecycle/current-roster";
import { normalizePersonnelNumber } from "@/lib/organization/personnel-number";
import { holdsSevereDisabilityPermission } from "./access";
import type { SevereDisabilityDependencies } from "./severe-disability";

/** One employee as the picker names them (#2160): never allowance, balance or record data. */
export type SevereDisabilityPickerEmployee = {
	employeeId: string;
	name: string;
	employeeNumber: string | null;
	/**
	 * The start of the employee ID, only when nothing else tells the row apart: no personnel
	 * number, and a blank name or one another employee shares. The whole ID when another
	 * employee's starts the same.
	 */
	shortId: string | null;
};

const SHORT_ID_LENGTH = 8;

/**
 * The organization's current roster, for a holder of the severe disability permission to pick
 * whose card to open (#2160, spec #2062). Null without the permission. It reads only `employee`
 * and `user`, never the record, so the list cannot tell who has one. Custom roles carry no scope,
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
			name: user.name,
			firstName: user.firstName,
			lastName: user.lastName,
		})
		.from(employee)
		.innerJoin(user, eq(user.id, employee.userId))
		.where(onCurrentRoster(input.organizationId));
	// The name only, never the email address the display name falls back to.
	const named = rows.map((row) => ({
		employeeId: row.employeeId,
		name: buildAuthUserName(row),
		employeeNumber: normalizePersonnelNumber(row.employeeNumber),
	}));
	const nameCounts = countBy(named, (row) => row.name.toLocaleLowerCase());
	const withShortIds = named.map((row) => {
		const ambiguous = row.name === "" || (nameCounts.get(row.name.toLocaleLowerCase()) ?? 0) > 1;
		return {
			...row,
			shortId:
				ambiguous && row.employeeNumber === null ? row.employeeId.slice(0, SHORT_ID_LENGTH) : null,
		};
	});
	// Two IDs that start alike: show them whole, so the rows still differ.
	const shortIdCounts = countBy(withShortIds, (row) => row.shortId);
	return withShortIds
		.map((row) =>
			row.shortId !== null && (shortIdCounts.get(row.shortId) ?? 0) > 1
				? { ...row, shortId: row.employeeId }
				: row,
		)
		.sort(
			(left, right) =>
				left.name.localeCompare(right.name) || left.employeeId.localeCompare(right.employeeId),
		);
}

function countBy<T>(items: readonly T[], key: (item: T) => string | null): Map<string, number> {
	const counts = new Map<string, number>();
	for (const item of items) {
		const value = key(item);
		if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return counts;
}
