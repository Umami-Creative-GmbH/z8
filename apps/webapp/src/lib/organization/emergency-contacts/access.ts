import { and, eq, sql } from "drizzle-orm";
import { employee } from "@/db/schema";
import { isFormerEmployee } from "@/lib/employee-lifecycle/current-roster";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";
import {
	loadSettingsAccessFacts,
	settingsAccessOf,
} from "@/lib/organization-action/settings-access";
import { isUuid } from "@/lib/validations/uuid";

/**
 * A viewer's right to one employee's emergency contacts and private phone
 * number in one organization: `own` for the employee, `admin` for org admins
 * (both see and change), `reader` for those who only see, else none.
 */
export type EmergencyContactsRight =
	| { kind: "none" }
	| {
			kind: "own" | "admin" | "reader";
			employeeUserId: string;
			/** The employee has left: nothing is recorded for them any more (#2111 deletes it). */
			employeeLeft: boolean;
	  };

type Reader = Pick<DatabaseClient, "select" | "execute">;

/** The one rule of who may see and change an employee's emergency contacts. */
export async function resolveEmergencyContactsRight(
	db: Reader,
	input: { organizationId: string; actorUserId: string; employeeId: string },
): Promise<EmergencyContactsRight> {
	if (!isUuid(input.employeeId)) return { kind: "none" };
	const [target] = await db
		.select({ id: employee.id, userId: employee.userId, former: isFormerEmployee(employee) })
		.from(employee)
		.where(
			and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
		)
		.limit(1);
	if (!target) return { kind: "none" };
	const facts = await loadSettingsAccessFacts(db, {
		userId: input.actorUserId,
		organizationId: input.organizationId,
	});
	const access = settingsAccessOf(facts);
	if (access === null) return { kind: "none" };
	const of = { employeeUserId: target.userId, employeeLeft: target.former === true };
	if (facts.employee?.id === target.id) return { kind: "own", ...of };
	if (meetsSettingsAccess(access, "orgAdmin")) return { kind: "admin", ...of };
	// `settingsAccessOf` already refused a former employee; a current one reads
	// through a reporting line or as the lead of one of the employee's teams.
	if (
		facts.employee &&
		(await managesOrLeads(db, input.organizationId, facts.employee.id, target.id))
	) {
		return { kind: "reader", ...of };
	}
	return { kind: "none" };
}

/**
 * Whether `managerId` is one of the employee's managers (`employee_managers`)
 * or the team lead (`team.primary_manager_id`) of one of their teams.
 */
async function managesOrLeads(
	db: Pick<DatabaseClient, "execute">,
	organizationId: string,
	managerId: string,
	employeeId: string,
): Promise<boolean> {
	const result = await db.execute<{ reads: boolean }>(sql`select (
		exists (
			select 1 from employee_managers ec_line
			join employee ec_manager on ec_manager.id = ec_line.manager_id
			where ec_line.employee_id = ${employeeId}
				and ec_line.manager_id = ${managerId}
				and ec_manager.organization_id = ${organizationId}
		)
		or exists (
			select 1 from team_membership ec_membership
			join team ec_team on ec_team.id = ec_membership.team_id
				and ec_team.organization_id = ec_membership.organization_id
			where ec_membership.organization_id = ${organizationId}
				and ec_membership.employee_id = ${employeeId}
				and ec_team.primary_manager_id = ${managerId}
		)
	) as reads`);
	return result.rows[0]?.reads === true;
}
