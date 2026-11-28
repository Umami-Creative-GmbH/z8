import "server-only";

import { type SQL, sql } from "drizzle-orm";
import { adjustmentDisplayName } from "@/lib/work-balance/adjustments/display-name";
import type { WorkBalanceDbClient } from "@/lib/work-balance/db-client";

/**
 * What a payroll access grant covers for balance adjustments (#995, spec #804):
 * the employees it covers anywhere else, plus covered employees who have left
 * (`employee.is_active = false`), so payroll can record a final overtime
 * payout after the last working day.
 *
 * Balance adjustments use this, a grant holder's payroll export for the
 * employees who left during or after its dates (#1001,
 * `listDepartedEmployeesCoveredForExport`), and the personal details module's
 * decider rule (#2071, `findCoveringPayrollAccessGrant`), so payroll still
 * reaches a former employee's bank account. The payroll workspace and the
 * sidebar keep `resolvePayrollAccessibleEmployeeIds`, which drops employees
 * who have left.
 *
 * The grant is the actor's one active grant in the organization. Its holder
 * must still have access: an approved member with an active employee profile
 * whose departure does not already deny access. A grant with scope `all`
 * covers every employee of the organization; any other scope covers the
 * employees assigned directly, the employees whose team is assigned, and the
 * members (`team_membership`) of an assigned team.
 *
 * A holder never covers their own employee record (or any other profile of
 * their user), even when the grant names it: an owner, an admin or another
 * holder records their adjustments.
 */

type Reader = Pick<WorkBalanceDbClient, "execute">;

export type BalanceAdjustmentGrantEmployee = {
	id: string;
	name: string;
	employeeNumber: string | null;
	/** False for an employee who has left. */
	isActive: boolean;
};

/** The actor's active grant, as a CTE `holder_grant (id, organization_id, scope, holder_user_id)`. */
function holderGrant(input: { organizationId: string; actorUserId: string }): SQL {
	return sql`holder_grant as (
		select g.id, g.organization_id, g.scope, h.user_id as holder_user_id
		from payroll_access_grant g
		join employee h on h.id = g.payroll_employee_id and h.organization_id = g.organization_id
		join member m on m.user_id = h.user_id and m.organization_id = h.organization_id
		where g.organization_id = ${input.organizationId}
			and g.is_active = true
			and h.user_id = ${input.actorUserId}
			and h.is_active = true
			and m.status = 'approved'
			and not employee_departure_denies_access(h.organization_id, h.id, now())
		limit 1
	)`;
}

/** Whether the grant aliased `hg` covers the employee aliased `e`, departed or not. */
const grantCoversEmployee = sql`(
	e.organization_id = hg.organization_id
	and e.user_id is distinct from hg.holder_user_id
	and (
		hg.scope = 'all'
		or exists (
			select 1 from payroll_access_employee pe
			where pe.organization_id = hg.organization_id and pe.grant_id = hg.id
				and pe.employee_id = e.id
		)
		or exists (
			select 1 from payroll_access_team pt
			where pt.organization_id = hg.organization_id and pt.grant_id = hg.id
				and (
					pt.team_id = e.team_id
					or exists (
						select 1 from team_membership tm
						where tm.organization_id = hg.organization_id and tm.team_id = pt.team_id
							and tm.employee_id = e.id
					)
				)
		)
	)
)`;

/**
 * The actor's active payroll access grant when it covers the employee, departed
 * or not and never the actor's own record; otherwise null.
 */
export async function findCoveringPayrollAccessGrant(
	client: Reader,
	input: { organizationId: string; actorUserId: string; employeeId: string },
): Promise<{ grantId: string } | null> {
	const result = await client.execute<{ grant_id: string }>(sql`
		with ${holderGrant(input)}
		select hg.id as grant_id
		from holder_grant hg
		join employee e on e.id = ${input.employeeId}
		where ${grantCoversEmployee}
		limit 1
	`);
	const row = result.rows[0];
	return row ? { grantId: row.grant_id } : null;
}

/**
 * The SQL form of `findCoveringPayrollAccessGrant`, for a query that checks
 * coverage row by row (the personal details inbox, #2072): true when the user
 * `holderUserId` holds an active grant covering the employee `employeeId`, the
 * same holder and coverage rule. Both are SQL expressions of the outer query.
 */
export function holdsCoveringPayrollAccessGrant(input: {
	organizationId: string;
	holderUserId: SQL;
	employeeId: SQL;
}): SQL<boolean> {
	return sql<boolean>`exists (
		select 1
		from payroll_access_grant g
		join employee h on h.id = g.payroll_employee_id and h.organization_id = g.organization_id
		join member m on m.user_id = h.user_id and m.organization_id = h.organization_id
		cross join lateral (
			select g.id, g.organization_id, g.scope, h.user_id as holder_user_id
		) hg
		join employee e on e.id = ${input.employeeId}
		where g.organization_id = ${input.organizationId}
			and g.is_active = true
			and h.user_id = ${input.holderUserId}
			and h.is_active = true
			and m.status = 'approved'
			and not employee_departure_denies_access(h.organization_id, h.id, now())
			and ${grantCoversEmployee}
	)`;
}

/**
 * Every holder of an active payroll access grant covering the employee, departed
 * or not, by their employee record: the list form of
 * `findCoveringPayrollAccessGrant`, the same holder and coverage rule. Never the
 * employee themselves. For routing personal details change requests (#2072).
 */
export async function listCoveringPayrollAccessHolders(
	client: Reader,
	input: { organizationId: string; employeeId: string },
): Promise<Array<{ employeeId: string; userId: string }>> {
	const result = await client.execute<{ employee_id: string; user_id: string }>(sql`
		with holder_grant as (
			select g.id, g.organization_id, g.scope, h.user_id as holder_user_id, h.id as holder_employee_id
			from payroll_access_grant g
			join employee h on h.id = g.payroll_employee_id and h.organization_id = g.organization_id
			join member m on m.user_id = h.user_id and m.organization_id = h.organization_id
			where g.organization_id = ${input.organizationId}
				and g.is_active = true
				and h.is_active = true
				and m.status = 'approved'
				and not employee_departure_denies_access(h.organization_id, h.id, now())
		)
		select distinct hg.holder_employee_id as employee_id, hg.holder_user_id as user_id
		from holder_grant hg
		join employee e on e.id = ${input.employeeId}
		where ${grantCoversEmployee}
		order by 1
	`);
	return result.rows.map((row) => ({ employeeId: row.employee_id, userId: row.user_id }));
}

/**
 * The actor's active payroll access grant when it covers the employee for
 * balance adjustments; otherwise null.
 */
export function findBalanceAdjustmentGrant(
	client: Reader,
	input: { organizationId: string; actorUserId: string; employeeId: string },
): Promise<{ grantId: string } | null> {
	return findCoveringPayrollAccessGrant(client, input);
}

/**
 * The actor's active payroll access grant in the organization, whatever it
 * covers; null without one. For organization-wide actions such as the bulk
 * opening balance upload (#999), which then check each employee.
 */
export async function findActiveBalanceAdjustmentGrant(
	client: Reader,
	input: { organizationId: string; actorUserId: string },
): Promise<{ grantId: string } | null> {
	const result = await client.execute<{ id: string }>(sql`
		with ${holderGrant(input)}
		select id from holder_grant
	`);
	const grantId = result.rows[0]?.id;
	return grantId ? { grantId } : null;
}

/**
 * The employees the actor's active payroll access grant covers for balance
 * adjustments, including those who have left (active ones first, then by
 * name); null when the actor holds no active grant in the organization.
 * `employeeId` narrows the list to that one employee.
 */
export async function listBalanceAdjustmentGrantEmployees(
	client: Reader,
	input: { organizationId: string; actorUserId: string; employeeId?: string },
): Promise<{ grantId: string; employees: BalanceAdjustmentGrantEmployee[] } | null> {
	// One query: the grant, with each covered employee, or a single row without
	// one when it covers nobody; no row at all without an active grant.
	const result = await client.execute<{
		grant_id: string;
		id: string | null;
		user_name: string | null;
		first_name: string | null;
		last_name: string | null;
		employee_number: string | null;
		is_active: boolean | null;
	}>(sql`
		with ${holderGrant(input)}
		select hg.id as grant_id, e.id, u.name as user_name, u.first_name, u.last_name,
			e.employee_number, e.is_active
		from holder_grant hg
		left join employee e on e.organization_id = hg.organization_id
			and ${grantCoversEmployee}
			${input.employeeId ? sql`and e.id = ${input.employeeId}` : sql``}
		left join "user" u on u.id = e.user_id
		order by e.is_active desc, lower(coalesce(u.name, '')), e.employee_number, e.id
	`);
	const grantId = result.rows[0]?.grant_id;
	if (!grantId) return null;
	return {
		grantId,
		employees: result.rows.flatMap((row) =>
			row.id
				? [
						{
							id: row.id,
							name: adjustmentDisplayName(
								{ firstName: row.first_name, lastName: row.last_name, name: row.user_name },
								row.employee_number || row.id,
							),
							employeeNumber: row.employee_number,
							isActive: row.is_active === true,
						},
					]
				: [],
		),
	};
}

/**
 * The covered employees who have left with an effective departure whose
 * cutoff lies after the start of `fromDate` in the departure's frozen zone:
 * they worked on or after that day. A payroll grant holder's export (#1001)
 * adds them, so final payouts and last-month hours reach payroll; every other
 * payroll view keeps `resolvePayrollAccessibleEmployeeIds`. Empty when the
 * actor holds no active grant in the organization. `fromDate: null` lists every covered
 * employee who left, whenever they left.
 */
export async function listDepartedEmployeesCoveredForExport(
	client: Reader,
	input: { organizationId: string; actorUserId: string; fromDate: string | null },
): Promise<string[]> {
	const result = await client.execute<{ id: string }>(sql`
		with ${holderGrant(input)}
		select e.id
		from holder_grant hg
		join employee e on e.organization_id = hg.organization_id and e.is_active = false
		where ${grantCoversEmployee}
			and exists (
				select 1 from employee_departure d
				where d.organization_id = e.organization_id and d.employee_id = e.id
					and d.status = 'effective'
					and (
						${input.fromDate}::date is null
						or d.cutoff_at > (${input.fromDate}::date::timestamp at time zone d.timezone)
					)
			)
		order by e.id
	`);
	return result.rows.map((row) => row.id);
}

/**
 * Every employee of the organization for balance adjustments (active ones first, then by
 * name), for organization administrators accessing `/payroll/work-balances` without a
 * self-grant (#1957). `employeeId` narrows the list to that one employee.
 */
export async function listOrganizationBalanceAdjustmentEmployees(
	client: Reader,
	input: { organizationId: string; employeeId?: string },
): Promise<BalanceAdjustmentGrantEmployee[]> {
	const result = await client.execute<{
		id: string;
		user_name: string | null;
		first_name: string | null;
		last_name: string | null;
		employee_number: string | null;
		is_active: boolean | null;
	}>(sql`
		select e.id, u.name as user_name, u.first_name, u.last_name,
			e.employee_number, e.is_active
		from employee e
		left join "user" u on u.id = e.user_id
		where e.organization_id = ${input.organizationId}
			${input.employeeId ? sql`and e.id = ${input.employeeId}` : sql``}
		order by e.is_active desc, lower(coalesce(u.name, '')), e.employee_number, e.id
	`);
	return result.rows.map((row) => ({
		id: row.id,
		name: adjustmentDisplayName(
			{ firstName: row.first_name, lastName: row.last_name, name: row.user_name },
			row.employee_number || row.id,
		),
		employeeNumber: row.employee_number,
		isActive: row.is_active === true,
	}));
}

/**
 * Every employee of the organization who left with an effective departure whose cutoff lies
 * after the start of `fromDate` in the departure's frozen zone (or any effective departure
 * when `fromDate` is null), for organization administrators (#1957).
 */
export async function listOrganizationDepartedEmployeesForExport(
	client: Reader,
	input: { organizationId: string; fromDate: string | null },
): Promise<string[]> {
	const result = await client.execute<{ id: string }>(sql`
		select e.id
		from employee e
		where e.organization_id = ${input.organizationId}
			and e.is_active = false
			and exists (
				select 1 from employee_departure d
				where d.organization_id = e.organization_id and d.employee_id = e.id
					and d.status = 'effective'
					and (
						${input.fromDate}::date is null
						or d.cutoff_at > (${input.fromDate}::date::timestamp at time zone d.timezone)
					)
			)
		order by e.id
	`);
	return result.rows.map((row) => row.id);
}
