import { and, eq } from "drizzle-orm";
import { member } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { isFormerEmployee } from "@/lib/employee-lifecycle/current-roster";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";
import {
	findCoveringPayrollAccessGrant,
	listCoveringPayrollAccessHolders,
} from "@/lib/payroll-access/adjustment-coverage";
import {
	loadSettingsAccessFacts,
	settingsAccessOf,
} from "@/lib/organization-action/settings-access";
import { isUuid } from "@/lib/validations/uuid";

/**
 * A viewer's right to one employee's personal details in one organization:
 * `own` for the employee themselves (see in full, change only by request),
 * `decider` for those who may decide their personal details change requests
 * (see masked until revealed, change and end directly), else none.
 */
export type PersonalDetailsRight =
	| { kind: "none" }
	| { kind: "own"; employeeUserId: string }
	| { kind: "decider"; employeeUserId: string };

type Reader = Pick<DatabaseClient, "select" | "execute">;

/**
 * The one rule of who may see and decide an employee's personal details
 * (Organization glossary, "Personal details change request"; spec #2068).
 *
 * - The employee sees their own, and never decides their own: a decider viewing
 *   their own details gets `own` too.
 * - Org admins (owners included) decide for every employee of the organization.
 * - Holders of an active payroll access grant covering the employee decide too
 *   (#2071): scope `all`, or the employee named or in a named team, the same
 *   coverage balance adjustments use (`findCoveringPayrollAccessGrant`), so a
 *   covered employee who has left stays covered.
 * - Managing the employee, workforce admin and personnel file officer give no right.
 * - A former employee, or a user without an approved membership, has no right.
 */
export async function resolvePersonalDetailsRight(
	db: Reader,
	input: { organizationId: string; actorUserId: string; employeeId: string },
): Promise<PersonalDetailsRight> {
	if (!isUuid(input.employeeId)) return { kind: "none" };
	const [target] = await db
		.select({ id: employee.id, userId: employee.userId })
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
	if (facts.employee?.id === target.id) return { kind: "own", employeeUserId: target.userId };
	if (meetsSettingsAccess(access, "orgAdmin")) {
		return { kind: "decider", employeeUserId: target.userId };
	}
	const grant = await findCoveringPayrollAccessGrant(db, {
		organizationId: input.organizationId,
		actorUserId: input.actorUserId,
		employeeId: target.id,
	});
	if (grant) return { kind: "decider", employeeUserId: target.userId };
	return { kind: "none" };
}

/**
 * Someone who decides an employee's personal details change requests. An org
 * admin needs no employee record to decide (`resolvePersonalDetailsRight`), but
 * an approval can only be assigned to an employee record: `employeeId` is null
 * for an org admin without one.
 */
export type PersonalDetailsDecider = { userId: string; employeeId: string | null };

/**
 * Everyone `resolvePersonalDetailsRight` makes a decider for the employee, as a
 * list, by the same membership rule: the routing of a personal details change
 * request (#2072). The employee is listed too when they would decide for others
 * (an org admin): they never decide their own, but a request no one else may
 * decide is approved at once (`requestPersonalDetailsChange`).
 */
export async function listPersonalDetailsDeciders(
	db: Reader,
	input: { organizationId: string; employeeId: string },
): Promise<PersonalDetailsDecider[]> {
	if (!isUuid(input.employeeId)) return [];
	const [target] = await db
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
		)
		.limit(1);
	if (!target) return [];
	const members = await db
		.select({
			membershipRole: member.role,
			userId: member.userId,
			employeeId: employee.id,
			role: employee.role,
			former: isFormerEmployee(employee),
		})
		.from(member)
		.leftJoin(
			employee,
			and(eq(employee.userId, member.userId), eq(employee.organizationId, member.organizationId)),
		)
		.where(and(eq(member.organizationId, input.organizationId), eq(member.status, "approved")));
	const admins = members.filter((candidate) => {
		const access = settingsAccessOf({
			membershipRole: candidate.membershipRole,
			employee:
				candidate.employeeId && candidate.role
					? { id: candidate.employeeId, role: candidate.role, former: candidate.former === true }
					: null,
		});
		return meetsSettingsAccess(access, "orgAdmin");
	});
	const holders = await listCoveringPayrollAccessHolders(db, input);
	const deciders = new Map<string, PersonalDetailsDecider>();
	for (const decider of [...admins, ...holders]) {
		deciders.set(decider.userId, { userId: decider.userId, employeeId: decider.employeeId ?? null });
	}
	return [...deciders.values()].toSorted((left, right) => left.userId.localeCompare(right.userId));
}
