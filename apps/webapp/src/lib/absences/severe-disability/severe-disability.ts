import "server-only";

import { sql } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import { type AuditTrail, withAuditTrail } from "@/lib/audit-trail";
import { type Clock, parsePlainDate, plainDateAt, systemClock } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isUuid } from "@/lib/validations/uuid";
import { holdsSevereDisabilityPermission } from "./access";
import { parseSevereDisabilityDates, type SevereDisabilityPeriodDates } from "./dates";
import {
	deletePeriod,
	employeeExists,
	insertPeriod,
	loadEmployeeName,
	loadHistory,
	loadPeriod,
	loadPeriodViews,
	loadPeriodsBetween,
	overlapsAnotherPeriod,
	SEVERE_DISABILITY_AUDIT_ENTITY_TYPE,
	type Transaction,
	updatePeriod,
} from "./store";
import {
	type SevereDisabilityDates,
	SevereDisabilityRefusal,
	type SevereDisabilityStatusView,
} from "./types";

/**
 * The severe disability module (#2138, spec #2062): for one employee in one
 * organization, the periods in which a recognised severe disability
 * (§ 208 SGB IX) applies. Equal status (Gleichstellung, § 151 Abs. 3 SGB IX)
 * does not qualify and is not recorded. Dates only, no degree, diagnosis,
 * document or note.
 *
 * Its operations are the only way to read or change the record. Each one
 * resolves the actor's severe disability permission itself
 * (`holdsSevereDisabilityPermission`); without it the record and its audit
 * entries are as good as absent. Each write records a dates-only audit entry in
 * its own transaction.
 *
 * The balance (#2139) reads employees' periods of a leave year through
 * `loadAdditionalLeave` (`additional-leave-store.ts`), and one employee's through
 * `severeDisabilityPeriodsInLeaveYear`, server-side and without an actor: what
 * it derives from them is the employee's own entitlement, not the record.
 * Per-year "already granted days" (#2140) belong under the same permission, and
 * so do the historical differences of committed leave years (#2141,
 * `retroactive-review.ts`).
 */

export type SevereDisabilityDatabase = typeof applicationDatabase;

export type SevereDisabilityDependencies = {
	database?: SevereDisabilityDatabase;
	clock?: Clock;
};

type Scope = {
	organizationId: string;
	/** The acting user; the module resolves their permission itself. */
	actorUserId: string;
	employeeId: string;
};

type DatesInput = { validFrom: string; validUntil: string | null };

/** Whether the user holds the severe disability permission in the organization. */
export function maySeeSevereDisabilityStatus(
	input: { organizationId: string; userId: string },
	dependencies: Pick<SevereDisabilityDependencies, "database"> = {},
): Promise<boolean> {
	return holdsSevereDisabilityPermission(dependencies.database ?? applicationDatabase, input);
}

/**
 * The audit entity types a reader of the organization's audit log may not see:
 * the record's entries, unless they hold the permission. Every reader of
 * `audit_log` that shows entries to someone passes these on.
 */
export async function hiddenAuditEntityTypesFor(
	input: { organizationId: string; userId: string },
	dependencies: { database?: Pick<DatabaseClient, "select"> } = {},
): Promise<string[]> {
	const holds = await holdsSevereDisabilityPermission(
		dependencies.database ?? applicationDatabase,
		input,
	);
	return holds ? [] : [SEVERE_DISABILITY_AUDIT_ENTITY_TYPE];
}

/**
 * The employee's periods and the record's history for the acting user. Null
 * when the actor lacks the permission, or the employee is unknown or another
 * organization's: the caller cannot tell these apart.
 */
export async function readSevereDisabilityStatus(
	input: Scope,
	dependencies: SevereDisabilityDependencies = {},
): Promise<SevereDisabilityStatusView | null> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	if (!isUuid(input.employeeId)) return null;
	if (!(await holdsSevereDisabilityPermission(database, permissionScope(input)))) return null;
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const employeeName = await loadEmployeeName(database, scope);
	if (employeeName === null) return null;
	const timezone = await loadOrganizationTimezone(database, input.organizationId);
	return {
		employeeId: input.employeeId,
		employeeName,
		today: plainDateAt(clock.nowInstant(), timezone).toString(),
		periods: await loadPeriodViews(database, scope),
		history: await loadHistory(database, scope),
	};
}

/** Records a new period; valid-from may lie in the past. */
export async function recordSevereDisabilityPeriod(
	input: Scope & DatesInput,
	dependencies: Pick<SevereDisabilityDependencies, "database"> = {},
): Promise<{ id: string }> {
	const dates = datesOrRefuse(input);
	return inWriteTransaction(dependencies, input, async (tx, audit, scope) => {
		await refuseOverlap(tx, { ...scope, dates });
		const id = await insertPeriod(tx, { ...scope, dates, actorUserId: input.actorUserId });
		await audit.record(tx, {
			...auditEntry(input, id),
			action: AuditAction.SEVERE_DISABILITY_PERIOD_RECORDED,
			metadata: dates,
		});
		return { id };
	});
}

/** Changes a period's dates. */
export async function changeSevereDisabilityPeriod(
	input: Scope & DatesInput & { periodId: string },
	dependencies: Pick<SevereDisabilityDependencies, "database"> = {},
): Promise<void> {
	const dates = datesOrRefuse(input);
	await inWriteTransaction(dependencies, input, async (tx, audit, scope) => {
		const stored = await periodOrRefuse(tx, { ...scope, periodId: input.periodId });
		const before = { validFrom: stored.validFrom, validUntil: stored.validUntil };
		if (before.validFrom === dates.validFrom && before.validUntil === dates.validUntil) return;
		await refuseOverlap(tx, { ...scope, dates, exceptPeriodId: stored.id });
		await updatePeriod(tx, {
			...scope,
			periodId: stored.id,
			dates,
			actorUserId: input.actorUserId,
		});
		await audit.record(tx, {
			...auditEntry(input, stored.id),
			action: AuditAction.SEVERE_DISABILITY_PERIOD_CHANGED,
			metadata: dates,
			changes: { before, after: dates },
		});
	});
}

/** Deletes a period. */
export async function removeSevereDisabilityPeriod(
	input: Scope & { periodId: string },
	dependencies: Pick<SevereDisabilityDependencies, "database"> = {},
): Promise<void> {
	await inWriteTransaction(dependencies, input, async (tx, audit, scope) => {
		const stored = await periodOrRefuse(tx, { ...scope, periodId: input.periodId });
		await deletePeriod(tx, { ...scope, periodId: stored.id });
		await audit.record(tx, {
			...auditEntry(input, stored.id),
			action: AuditAction.SEVERE_DISABILITY_PERIOD_REMOVED,
			metadata: { validFrom: stored.validFrom, validUntil: stored.validUntil },
		});
	});
}

/**
 * The employee's periods that hold on at least one day of the calendar leave
 * year, oldest first and not clipped to the year (#2139). Organization-scoped;
 * no actor: the caller derives the employee's own additional leave from them
 * and must not show the periods to anyone without the permission.
 */
export async function severeDisabilityPeriodsInLeaveYear(
	input: { organizationId: string; employeeId: string; year: number },
	dependencies: { database?: Pick<DatabaseClient, "select"> } = {},
): Promise<Array<SevereDisabilityPeriodDates & { id: string }>> {
	if (!isUuid(input.employeeId)) return [];
	const rows = await loadPeriodsBetween(dependencies.database ?? applicationDatabase, {
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		from: `${String(input.year).padStart(4, "0")}-01-01`,
		until: `${String(input.year).padStart(4, "0")}-12-31`,
	});
	return rows.map((row) => ({
		id: row.id,
		validFrom: parsePlainDate(row.validFrom),
		validUntil: row.validUntil === null ? null : parsePlainDate(row.validUntil),
	}));
}

function permissionScope(input: Scope) {
	return { organizationId: input.organizationId, userId: input.actorUserId };
}

function datesOrRefuse(input: DatesInput): SevereDisabilityDates {
	const parsed = parseSevereDisabilityDates(input);
	if (!parsed.ok) {
		throw new SevereDisabilityRefusal(
			"invalid_dates",
			"Enter a valid-from date and a valid-until date that does not lie before it",
		);
	}
	return parsed.value;
}

function auditEntry(input: Scope, periodId: string) {
	return {
		organizationId: input.organizationId,
		actorUserId: input.actorUserId,
		targetType: SEVERE_DISABILITY_AUDIT_ENTITY_TYPE,
		targetId: periodId,
		employeeId: input.employeeId,
		// Kept in `audit_log` for permission holders; never handed to the external audit service.
		forward: false,
	} as const;
}

async function periodOrRefuse(
	tx: Transaction,
	scope: { organizationId: string; employeeId: string; periodId: string },
) {
	const stored = isUuid(scope.periodId) ? await loadPeriod(tx, scope) : null;
	if (!stored) throw new SevereDisabilityRefusal("not_found", "Severe disability period not found");
	return stored;
}

async function refuseOverlap(
	tx: Transaction,
	scope: {
		organizationId: string;
		employeeId: string;
		dates: SevereDisabilityDates;
		exceptPeriodId?: string;
	},
) {
	if (await overlapsAnotherPeriod(tx, scope)) {
		throw new SevereDisabilityRefusal(
			"overlap",
			"The period overlaps another severe disability period of the employee",
		);
	}
}

/**
 * The one way the module writes: checks the permission and the employee, then
 * runs `work` in a transaction that holds the employee's record lock, with an
 * audit trail forwarded after commit. Without the permission the write is
 * refused before anything about the employee is read. The database's overlap
 * exclusion is the final word; its violation is refused as `overlap`.
 */
async function inWriteTransaction<T>(
	dependencies: Pick<SevereDisabilityDependencies, "database">,
	input: Scope,
	work: (
		tx: Transaction,
		audit: AuditTrail,
		scope: { organizationId: string; employeeId: string },
	) => Promise<T>,
): Promise<T> {
	const database = dependencies.database ?? applicationDatabase;
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	try {
		return await withAuditTrail((audit) =>
			database.transaction(async (tx) => {
				if (!(await holdsSevereDisabilityPermission(tx, permissionScope(input)))) {
					throw new SevereDisabilityRefusal(
						"not_allowed",
						"Only holders of the severe disability permission change this record",
					);
				}
				if (!isUuid(input.employeeId) || !(await employeeExists(tx, scope))) {
					throw new SevereDisabilityRefusal("not_found", "Employee not found");
				}
				const lockKey = `severe-disability:${scope.organizationId}:${scope.employeeId}`;
				await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
				return work(tx, audit, scope);
			}),
		);
	} catch (error) {
		if (error instanceof SevereDisabilityRefusal) throw error;
		if (sqlStateOf(error) === "23P01") {
			throw new SevereDisabilityRefusal(
				"overlap",
				"The period overlaps another severe disability period of the employee",
			);
		}
		throw error;
	}
}

/** The PostgreSQL error code along `error`'s cause chain. */
function sqlStateOf(error: unknown): string | undefined {
	const seen = new Set<unknown>();
	let current = error;
	while (current !== null && typeof current === "object" && !seen.has(current)) {
		seen.add(current);
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
		current = (current as { cause?: unknown }).cause;
	}
	return undefined;
}
