/**
 * Serializes entering protection records with the checks that let shifts go live (#2115): a
 * publication, an approved shift request and an edit of a published shift judge the employee's
 * records and write the shift in one transaction. Without a lock a record committed between the
 * check and the write would be missed by both sides.
 *
 * One advisory lock per organization and employee. Writing a record, or a willingness event for one
 * (#2116), and erasing them when their retention expires (#2122), takes it exclusively, letting
 * a shift go live takes it shared: planners do not wait for each other, only for a record being
 * written. Either side reads after it has the lock and keeps it until its transaction ends, so
 * whichever comes first is complete when the other looks (READ COMMITTED: each statement after the
 * wait sees what the other committed).
 *
 * The § 4 limits (#2117) judge an employee's shifts together, so letting two of them go live at once
 * must not judge each without the other (a publication does not count another one's drafts): for an
 * employee with a limits period a second lock lets one go live after the other.
 *
 * Lock order: the shift rows first, then this lock (the second one after the first), several
 * employees' locks in key order. A record write takes no shift row, and takes the organization's and
 * the employee's row (`FOR KEY SHARE`, the order an Employment ending holding them `FOR UPDATE`
 * relies on) before this lock, so it waits for nobody while it holds it. The retention erasure first
 * takes the organization's row `FOR SHARE` and then waits only briefly (`retention.ts`). Letting a shift go live
 * waits for nothing but the second lock's holder, which has its shift rows already.
 */
import { sql } from "drizzle-orm";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { withoutBoundValues } from "./value-free-failure";

type Executor = Pick<DatabaseClient, "execute">;

const lockKey = (organizationId: string, employeeId: string) =>
	`maternity-protection:${organizationId}:${employeeId}`;

/** For a write of the employee's protection records, before it reads or writes any of them. */
export async function lockProtectionRecordsForWrite(
	tx: Executor,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<void> {
	await tx.execute(
		sql`select id from organization where id = ${scope.organizationId} for key share`,
	);
	await tx.execute(
		sql`select id from employee where id = ${scope.employeeId} and organization_id = ${scope.organizationId} for key share`,
	);
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtextextended(${lockKey(scope.organizationId, scope.employeeId)}, 0))`,
	);
}

const shiftsLockName = (organizationId: string) => `maternity-shifts:${organizationId}:`;

/**
 * For letting the employees' shifts go live: after locking the shift rows, before judging them.
 * The records these employees have then stay as read until the transaction ends, and those with a
 * limits period see every shift that went live before, none that goes live meanwhile.
 */
export async function holdProtectionRecords(
	tx: Executor,
	organizationId: string,
	employeeIds: readonly string[],
): Promise<void> {
	if (employeeIds.length === 0) return;
	const keys = [...new Set(employeeIds)].map((id) => lockKey(organizationId, id));
	// Locked in key order (as the database computes the keys): the subquery sorts before the outer
	// query takes each lock.
	await withoutBoundValues("holdProtectionRecords", async () => {
		await tx.execute(sql`
			select pg_advisory_xact_lock_shared(ordered.key)
			from (
				select hashtextextended(name, 0) as key
				from unnest(${sql.param(keys)}::text[]) as name
				order by 1
				offset 0
			) ordered
		`);
		await tx.execute(sql`
			select pg_advisory_xact_lock(ordered.key)
			from (
				select distinct hashtextextended(${shiftsLockName(organizationId)}::text || employee_id::text, 0) as key
				from employee_maternity_protection
				where organization_id = ${organizationId}
					and employee_id = any(${sql.param([...new Set(employeeIds)])}::uuid[])
					and record_kind = 'limits_period' and voided_at is null
				order by 1
				offset 0
			) ordered
		`);
	});
}
