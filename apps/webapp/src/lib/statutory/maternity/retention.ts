/**
 * Erases an employee's maternity protection data when its retention expires (#2122, spec #2058): all of
 * her records, willingness events, evening and Sunday exceptions, evening endings and authorizations in
 * the organization at once, as they explain each other. `retention-deadline.ts` says when. Nothing else
 * deletes any of it but the employee's or the organization's own deletion.
 *
 * - **Substantive change**: what writes one of these rows, by the time the row keeps of it: a record,
 *   its void, a declaration or revocation, an acknowledgement, an ending or its withdrawal, an
 *   authorization or its void. Reading and judging write none.
 * - **End date**: of the protection records in force. A voided record protects on no day, so it counts
 *   by its void. An authorization applies on protected days alone, so its validity counts for nothing.
 *
 * Each employee is judged again and erased in one transaction under the lock every write takes
 * (`protection-lock.ts`): a change either comes first and keeps the data, or finds nothing. A failure
 * leaves that employee's data whole for the next run and names no value.
 *
 * A date that cannot be read (`infinity`, a year past 9999) is such a failure, of that employee alone:
 * her data is kept and every run reports it. The stores write no such date; the tables do not refuse it,
 * as a check on `infinity` would let the far years pass and what reads them still has to fail closed.
 *
 * Acknowledgements refuse a direct delete (migration 0333) except here (0380): the transaction names the
 * employee, whose maternity kinds alone may go. Willingness events go with their record. Audit entries
 * stay; they name no employee, so nothing attributes them any more. No entry is written: there is no
 * actor, and it would outlive what it erased.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
	contractReviewAcknowledgement,
	employeeMaternityAuthorization,
	employeeMaternityEveningEnding,
	employeeMaternityProtection,
} from "@/db/schema";
import { compareInstants, parseInstant, systemClock } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { maternityAcknowledgementKinds } from "../acknowledgement-kinds";
import { lockProtectionRecordsForWrite } from "./protection-lock";
import { type MaternityRetentionFacts, maternityRetentionEndsAt } from "./retention-deadline";
import { withoutBoundValues } from "./value-free-failure";
import { sqlRows } from "@/db/sql-rows";

type Reader = Pick<DatabaseClient, "select" | "execute">;

/** Every row retention is judged by: whose, its end date and when it was last written. */
const retainedRows = sql`
	select organization_id, employee_id,
		case when voided_at is null then ends_on end as ends_on,
		greatest(created_at, voided_at) as changed_at
	from employee_maternity_protection
	union all
	select organization_id, employee_id, null, recorded_at
	from employee_maternity_willingness_event
	union all
	select organization_id, employee_id, null, greatest(created_at, voided_at)
	from employee_maternity_evening_ending
	union all
	select organization_id, employee_id, null, greatest(created_at, voided_at)
	from employee_maternity_authorization
	union all
	select organization_id, employee_id, null, acknowledged_at
	from contract_review_acknowledgement
	where review_kind in (${sql.join(
		maternityAcknowledgementKinds.map((kind) => sql`${kind}`),
		sql`, `,
	)})
`;

/** The organizations that hold any maternity protection data. */
export async function loadOrganizationsWithMaternityProtection(
	db: Pick<DatabaseClient, "execute">,
): Promise<string[]> {
	return withoutBoundValues("loadOrganizationsWithMaternityProtection", async () => {
		const rows = sqlRows(
			await db.execute<{ organization_id: string }>(
				sql`select distinct organization_id from (${retainedRows}) retained order by 1`,
			),
		);
		return rows.map((row) => row.organization_id);
	});
}

/** As the database has them: read only in `hasExpired`, which fails on what it cannot read. */
interface RetainedEmployee extends Record<string, unknown> {
	readonly employee_id: string;
	readonly ends_on: string | null;
	readonly changed_at: string;
}

/** What each employee with maternity data is judged by; with `employeeId`, hers. */
async function loadRetained(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId?: string },
): Promise<RetainedEmployee[]> {
	const rows = sqlRows(
		await db.execute<RetainedEmployee>(sql`
		select employee_id, max(ends_on)::text as ends_on,
			to_char(max(changed_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as changed_at
		from (${retainedRows}) retained
		where organization_id = ${scope.organizationId}
			${scope.employeeId ? sql`and employee_id = ${scope.employeeId}` : sql``}
		group by employee_id
		order by employee_id
	`),
	);
	return rows;
}

function hasExpired(row: RetainedEmployee, timezone: string): boolean {
	const facts: MaternityRetentionFacts = {
		lastEndsOn: row.ends_on,
		lastChangeAt: parseInstant(row.changed_at),
	};
	return compareInstants(systemClock.nowInstant(), maternityRetentionEndsAt(facts, timezone)) >= 0;
}

/** Below `deadlock_timeout` (1 s by default), so that it is the erasure that gives way. */
const LOCK_WAIT = "500ms";

/**
 * The records' lock, and the organization's row `FOR SHARE` before it, so its timezone stays as read:
 * who changes it takes the row `FOR NO KEY UPDATE`, and so does recording work. The row is the first
 * lock, waited for holding none. The waits after it are short, so recording work neither waits long
 * behind a planner's lock nor deadlocks, whatever it holds by then: past them the erasure fails, for the
 * next run. A write that only refers to the row does not wait for it.
 */
async function lockForErasure(
	tx: Pick<DatabaseClient, "execute">,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<void> {
	await tx.execute(sql`select id from organization where id = ${scope.organizationId} for share`);
	const rows = sqlRows(
		await tx.execute<{ before: string }>(sql`select current_setting('lock_timeout') as before`),
	);
	const setting = (value: string) =>
		tx.execute(sql`select set_config('lock_timeout', ${value}, true)`);
	await setting(LOCK_WAIT);
	await lockProtectionRecordsForWrite(tx, scope);
	await setting(rows[0].before);
}

/** Whether the employee's data was erased: not before its time, nor when a change came first. */
async function eraseEmployee(
	db: Pick<DatabaseClient, "transaction">,
	organizationId: string,
	candidate: RetainedEmployee,
	timezone: string,
): Promise<boolean> {
	return withoutBoundValues("eraseExpiredMaternityProtection", async () => {
		if (!hasExpired(candidate, timezone)) return false;
		const employeeId = candidate.employee_id;
		const scope = { organizationId, employeeId };
		return db.transaction(async (tx) => {
			await lockForErasure(tx, scope);
			const lockedTimezone = await loadOrganizationTimezone(tx, organizationId);
			const [retained] = await loadRetained(tx, scope);
			if (!retained || !hasExpired(retained, lockedTimezone)) return false;
			const setting = (value: string) =>
				tx.execute(sql`select set_config('z8.maternity_retention_erasure', ${value}, true)`);
			await setting(`${organizationId}:${employeeId}`);
			// First: their guard judges the rest by what is still there.
			await tx
				.delete(contractReviewAcknowledgement)
				.where(
					and(
						eq(contractReviewAcknowledgement.organizationId, organizationId),
						eq(contractReviewAcknowledgement.employeeId, employeeId),
						inArray(contractReviewAcknowledgement.reviewKind, [...maternityAcknowledgementKinds]),
					),
				);
			await setting("");
			for (const table of [
				employeeMaternityEveningEnding,
				employeeMaternityAuthorization,
				// Its willingness events go with it.
				employeeMaternityProtection,
			]) {
				await tx
					.delete(table)
					.where(and(eq(table.organizationId, organizationId), eq(table.employeeId, employeeId)));
			}
			return true;
		});
	});
}

/** Erases what has expired in the organization. May be repeated: it erases nothing twice. */
export async function eraseExpiredMaternityProtection(
	db: Pick<DatabaseClient, "select" | "execute" | "transaction">,
	input: { readonly organizationId: string },
): Promise<{ readonly erasedCount: number; readonly failedCount: number }> {
	const { organizationId } = input;
	const { candidates, timezone } = await withoutBoundValues(
		"loadRetainedMaternityProtection",
		async () => ({
			candidates: await loadRetained(db, { organizationId }),
			timezone: await loadOrganizationTimezone(db, organizationId),
		}),
	);
	let erasedCount = 0;
	let failedCount = 0;
	for (const candidate of candidates) {
		try {
			if (await eraseEmployee(db, organizationId, candidate, timezone)) erasedCount++;
		} catch {
			// Logged by `withoutBoundValues`; the next run tries again.
			failedCount++;
		}
	}
	return { erasedCount, failedCount };
}
