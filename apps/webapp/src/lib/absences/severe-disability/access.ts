import { and, eq } from "drizzle-orm";
import { customRole, customRolePermission, employeeCustomRole } from "@/db/schema/custom-role";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";
import {
	loadSettingsAccessFacts,
	settingsAccessOf,
} from "@/lib/organization-action/settings-access";

/**
 * The severe disability permission (#2138, spec #2062): the one right to see,
 * record, change and delete an employee's severe disability periods and their
 * audit entries. Decided here, never through `ability.can`, so that neither a
 * platform admin's CASL `manage all` nor an employee role implies it.
 *
 * - an owner or admin of the organization, by their approved membership;
 * - an employee on the current roster holding an active custom role with
 *   `manage SevereDisabilityStatus` there.
 *
 * Managers and workforce admins do not hold it by their role, unlike custom
 * allowances (`scopedManager`). Nor does the employee: the vacation balance
 * shows them their additional leave (#2139), not the record. A former employee
 * holds nothing, owners included.
 */
export const SEVERE_DISABILITY_PERMISSION = {
	action: "manage",
	subject: "SevereDisabilityStatus",
} as const;

type Reader = Pick<DatabaseClient, "select">;

export async function holdsSevereDisabilityPermission(
	db: Reader,
	input: { organizationId: string; userId: string },
): Promise<boolean> {
	const facts = await loadSettingsAccessFacts(db, input);
	const access = settingsAccessOf(facts);
	if (access === null) return false;
	if (meetsSettingsAccess(access, "orgAdmin")) return true;
	if (!facts.employee) return false;
	const [grant] = await db
		.select({ roleId: customRole.id })
		.from(employeeCustomRole)
		.innerJoin(customRole, eq(employeeCustomRole.customRoleId, customRole.id))
		.innerJoin(customRolePermission, eq(customRolePermission.customRoleId, customRole.id))
		.where(
			and(
				eq(employeeCustomRole.employeeId, facts.employee.id),
				eq(customRole.organizationId, input.organizationId),
				eq(customRole.isActive, true),
				eq(customRolePermission.action, SEVERE_DISABILITY_PERMISSION.action),
				eq(customRolePermission.subject, SEVERE_DISABILITY_PERMISSION.subject),
			),
		)
		.limit(1);
	return grant !== undefined;
}
