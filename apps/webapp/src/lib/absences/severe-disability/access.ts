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

/**
 * The employees of the organization granted the permission through an active custom role, for
 * the personal data export's README (#2138). Owners and admins hold it by their role and are
 * listed there as such. Callers still keep only people with organization access now.
 */
export async function listSevereDisabilityPermissionGrantees(
	db: Pick<DatabaseClient, "selectDistinct">,
	input: { organizationId: string },
): Promise<string[]> {
	const rows = await db
		.selectDistinct({ employeeId: employeeCustomRole.employeeId })
		.from(employeeCustomRole)
		.innerJoin(customRole, eq(employeeCustomRole.customRoleId, customRole.id))
		.innerJoin(customRolePermission, eq(customRolePermission.customRoleId, customRole.id))
		.where(
			and(
				eq(customRole.organizationId, input.organizationId),
				eq(customRole.isActive, true),
				eq(customRolePermission.action, SEVERE_DISABILITY_PERMISSION.action),
				eq(customRolePermission.subject, SEVERE_DISABILITY_PERMISSION.subject),
			),
		);
	return rows.map((row) => row.employeeId);
}

export async function holdsSevereDisabilityPermission(
	db: Reader,
	input: { organizationId: string; userId: string },
): Promise<boolean> {
	const facts = await loadSettingsAccessFacts(db, input);
	const access = settingsAccessOf(facts);
	if (access === null) return false;
	if (meetsSettingsAccess(access, "orgAdmin")) return true;
	if (!facts.employee) return false;
	return employeeHoldsSevereDisabilityGrant(db, {
		organizationId: input.organizationId,
		employeeId: facts.employee.id,
	});
}

/**
 * Whether this employee holds the permission through an active custom role of the organization.
 * It does not check that the employee is on the current roster or that their membership grants
 * organization access: callers establish that first (`holdsSevereDisabilityPermission`, or the
 * Settings capabilities, which run only for a caller with Settings access).
 */
export async function employeeHoldsSevereDisabilityGrant(
	db: Reader,
	input: { organizationId: string; employeeId: string },
): Promise<boolean> {
	const [grant] = await db
		.select({ roleId: customRole.id })
		.from(employeeCustomRole)
		.innerJoin(customRole, eq(employeeCustomRole.customRoleId, customRole.id))
		.innerJoin(customRolePermission, eq(customRolePermission.customRoleId, customRole.id))
		.where(
			and(
				eq(employeeCustomRole.employeeId, input.employeeId),
				eq(customRole.organizationId, input.organizationId),
				eq(customRole.isActive, true),
				eq(customRolePermission.action, SEVERE_DISABILITY_PERMISSION.action),
				eq(customRolePermission.subject, SEVERE_DISABILITY_PERMISSION.subject),
			),
		)
		.limit(1);
	return grant !== undefined;
}
