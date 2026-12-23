import { and, eq, type SQL, sql } from "drizzle-orm";
import { member } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { isFormerEmployee } from "@/lib/employee-lifecycle/current-roster";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";
import {
	findCoveringPayrollAccessGrant,
	holdsCoveringPayrollAccessGrant,
	listCoveringPayrollAccessHolders,
} from "@/lib/payroll-access/adjustment-coverage";
import {
	loadSettingsAccessFacts,
	settingsAccessOf,
} from "@/lib/organization-action/settings-access";
import { isUuid } from "@/lib/validations/uuid";
import { sqlRows } from "@/db/sql-rows";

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
		deciders.set(decider.userId, {
			userId: decider.userId,
			employeeId: decider.employeeId ?? null,
		});
	}
	return [...deciders.values()].toSorted((left, right) => left.userId.localeCompare(right.userId));
}

/**
 * `resolvePersonalDetailsRight(...).kind === "decider"` as an SQL expression, for
 * a query that must keep only what the viewer may still decide before it pages
 * and counts (the approval inbox, #2072). `deciderUserId` and `employeeId` are
 * SQL expressions of the outer query. The same rule, piece by piece: an approved
 * membership and not a former employee (`settingsAccessOf`); never the
 * employee's own record; an owner or admin role token (`hasOrganizationRole`),
 * or a covering payroll access grant (`holdsCoveringPayrollAccessGrant`). The
 * routing integration test pins it to the single-viewer rule per viewer kind.
 */
export function decidesPersonalDetailsSql(input: {
	organizationId: string;
	deciderUserId: SQL;
	employeeId: SQL;
}): SQL<boolean> {
	return sql<boolean>`exists (
		select 1
		from employee pd_target
		join member pd_member on pd_member.organization_id = pd_target.organization_id
			and pd_member.user_id = ${input.deciderUserId} and pd_member.status = 'approved'
		left join lateral (
			select pd_own.id, pd_own.is_active, pd_own.organization_id
			from employee pd_own
			where pd_own.organization_id = pd_target.organization_id and pd_own.user_id = pd_member.user_id
			limit 1
		) pd_decider on true
		where pd_target.id = ${input.employeeId}
			and pd_target.organization_id = ${input.organizationId}
			and (
				pd_decider.id is null
				or (
					pd_decider.id <> pd_target.id
					and pd_decider.is_active = true
					and not employee_departure_denies_access(pd_decider.organization_id, pd_decider.id, now())
				)
			)
			and (
				exists (
					select 1 from unnest(string_to_array(pd_member.role, ',')) as pd_role(token)
					where trim(pd_role.token) in ('owner', 'admin')
				)
				or ${holdsCoveringPayrollAccessGrant({
					organizationId: input.organizationId,
					holderUserId: sql`pd_member.user_id`,
					employeeId: sql`pd_target.id`,
				})}
			)
	)`;
}

/**
 * Whether the person decides personal details change requests of anyone in the
 * organization now: the same rule (`decidesPersonalDetailsSql`) for some employee.
 * It opens the approval inbox to them for those requests alone (#2072), whatever
 * their employee role or approval rights.
 */
export async function decidesAnyPersonalDetails(
	db: Pick<DatabaseClient, "execute">,
	input: { organizationId: string; actorUserId: string },
): Promise<boolean> {
	// Most viewers are neither an org admin nor a payroll access holder: two indexed
	// lookups settle them before the per-employee rule scans the organization.
	const candidate = await db.execute<{ candidate: boolean }>(
		sql`select (
			exists (
				select 1 from member pd_member
				where pd_member.organization_id = ${input.organizationId}
					and pd_member.user_id = ${input.actorUserId}
					and pd_member.status = 'approved'
					and exists (
						select 1 from unnest(string_to_array(pd_member.role, ',')) as pd_role(token)
						where trim(pd_role.token) in ('owner', 'admin')
					)
			)
			or exists (
				select 1 from payroll_access_grant pd_grant
				join employee pd_holder on pd_holder.id = pd_grant.payroll_employee_id
					and pd_holder.organization_id = pd_grant.organization_id
				where pd_grant.organization_id = ${input.organizationId}
					and pd_grant.is_active = true
					and pd_holder.user_id = ${input.actorUserId}
			)
		) as candidate`,
	);
	if (sqlRows(candidate)[0]?.candidate !== true) return false;
	const result = await db.execute<{ decides: boolean }>(
		sql`select exists (
			select 1 from employee pd_any
			where pd_any.organization_id = ${input.organizationId}
				and ${decidesPersonalDetailsSql({
					organizationId: input.organizationId,
					deciderUserId: sql`${input.actorUserId}`,
					employeeId: sql`pd_any.id`,
				})}
		) as decides`,
	);
	return sqlRows(result)[0]?.decides === true;
}
