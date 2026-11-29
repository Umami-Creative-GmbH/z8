import "server-only";

import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { db as applicationDatabase } from "@/db";
import { user } from "@/db/auth-schema";
import { buildAuthUserDisplayName } from "@/lib/auth/derived-user-name";
import { auditLog, employee } from "@/db/schema";
import { employeeSevereDisabilityPeriod } from "@/db/schema/severe-disability";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE } from "./audit-entity";
import type {
	SevereDisabilityDates,
	SevereDisabilityHistoryEntry,
	SevereDisabilityPeriodView,
} from "./types";

/*
 * The only reads and writes of `employee_severe_disability_period` and of its
 * audit entries (#2138). Every query is scoped by organization and employee.
 * Access is decided by the caller (`severe-disability.ts`); nothing here checks it.
 */

type Database = typeof applicationDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Pick<DatabaseClient, "select">;

export { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE };

type Scope = { organizationId: string; employeeId: string };

export type StoredSevereDisabilityPeriod = SevereDisabilityDates & { id: string };

export async function employeeExists(db: Reader, scope: Scope): Promise<boolean> {
	const [row] = await db
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.id, scope.employeeId), eq(employee.organizationId, scope.organizationId)),
		)
		.limit(1);
	return row !== undefined;
}

/**
 * The employee's display name in the organization, or null when there is no such employee: the
 * card names whose record it is, for a holder who arrives by link (#2138 review).
 */
export async function loadEmployeeName(db: Reader, scope: Scope): Promise<string | null> {
	const [row] = await db
		.select({
			name: user.name,
			firstName: user.firstName,
			lastName: user.lastName,
			email: user.email,
		})
		.from(employee)
		.innerJoin(user, eq(user.id, employee.userId))
		.where(
			and(eq(employee.id, scope.employeeId), eq(employee.organizationId, scope.organizationId)),
		)
		.limit(1);
	return row ? buildAuthUserDisplayName(row) : null;
}

/** The employee's periods, oldest first, with who recorded and last changed each. */
export async function loadPeriodViews(
	db: Reader,
	scope: Scope,
): Promise<SevereDisabilityPeriodView[]> {
	const creator = alias(user, "severe_disability_creator");
	const updater = alias(user, "severe_disability_updater");
	const rows = await db
		.select({
			period: employeeSevereDisabilityPeriod,
			createdByName: creator.name,
			updatedByName: updater.name,
		})
		.from(employeeSevereDisabilityPeriod)
		.leftJoin(creator, eq(creator.id, employeeSevereDisabilityPeriod.createdBy))
		.leftJoin(updater, eq(updater.id, employeeSevereDisabilityPeriod.updatedBy))
		.where(scopeOf(scope))
		.orderBy(asc(employeeSevereDisabilityPeriod.validFrom));
	return rows.map(({ period, createdByName, updatedByName }) => ({
		id: period.id,
		validFrom: period.validFrom,
		validUntil: period.validUntil,
		createdAt: period.createdAt.toISOString(),
		createdBy: period.createdBy,
		createdByName,
		updatedAt: period.updatedAt.toISOString(),
		updatedBy: period.updatedBy,
		updatedByName,
	}));
}

/** The employee's periods that hold on any day from `from` through `until`, oldest first. */
export async function loadPeriodsBetween(
	db: Reader,
	scope: Scope & { from: string; until: string },
): Promise<StoredSevereDisabilityPeriod[]> {
	return db
		.select({
			id: employeeSevereDisabilityPeriod.id,
			validFrom: employeeSevereDisabilityPeriod.validFrom,
			validUntil: employeeSevereDisabilityPeriod.validUntil,
		})
		.from(employeeSevereDisabilityPeriod)
		.where(
			and(
				scopeOf(scope),
				lte(employeeSevereDisabilityPeriod.validFrom, scope.until),
				or(
					isNull(employeeSevereDisabilityPeriod.validUntil),
					gte(employeeSevereDisabilityPeriod.validUntil, scope.from),
				),
			),
		)
		.orderBy(asc(employeeSevereDisabilityPeriod.validFrom));
}

/** `loadPeriodsBetween` for several employees of the organization at once, for the balance (#2139). */
export async function loadEmployeesPeriodsBetween(
	db: Reader,
	scope: { organizationId: string; employeeIds: readonly string[]; from: string; until: string },
): Promise<Array<StoredSevereDisabilityPeriod & { employeeId: string }>> {
	if (scope.employeeIds.length === 0) return [];
	return db
		.select({
			id: employeeSevereDisabilityPeriod.id,
			employeeId: employeeSevereDisabilityPeriod.employeeId,
			validFrom: employeeSevereDisabilityPeriod.validFrom,
			validUntil: employeeSevereDisabilityPeriod.validUntil,
		})
		.from(employeeSevereDisabilityPeriod)
		.where(
			and(
				eq(employeeSevereDisabilityPeriod.organizationId, scope.organizationId),
				inArray(employeeSevereDisabilityPeriod.employeeId, [...scope.employeeIds]),
				lte(employeeSevereDisabilityPeriod.validFrom, scope.until),
				or(
					isNull(employeeSevereDisabilityPeriod.validUntil),
					gte(employeeSevereDisabilityPeriod.validUntil, scope.from),
				),
			),
		)
		.orderBy(asc(employeeSevereDisabilityPeriod.validFrom));
}

export async function loadPeriod(
	db: Reader,
	scope: Scope & { periodId: string },
): Promise<StoredSevereDisabilityPeriod | null> {
	const [row] = await db
		.select({
			id: employeeSevereDisabilityPeriod.id,
			validFrom: employeeSevereDisabilityPeriod.validFrom,
			validUntil: employeeSevereDisabilityPeriod.validUntil,
		})
		.from(employeeSevereDisabilityPeriod)
		.where(and(scopeOf(scope), eq(employeeSevereDisabilityPeriod.id, scope.periodId)))
		.limit(1);
	return row ?? null;
}

/** Whether another period of the employee holds on any day of `dates`. */
export async function overlapsAnotherPeriod(
	db: Reader,
	scope: Scope & { dates: SevereDisabilityDates; exceptPeriodId?: string },
): Promise<boolean> {
	const { dates } = scope;
	const [row] = await db
		.select({ id: employeeSevereDisabilityPeriod.id })
		.from(employeeSevereDisabilityPeriod)
		.where(
			and(
				scopeOf(scope),
				scope.exceptPeriodId
					? ne(employeeSevereDisabilityPeriod.id, scope.exceptPeriodId)
					: undefined,
				sql`daterange(${employeeSevereDisabilityPeriod.validFrom}, ${employeeSevereDisabilityPeriod.validUntil}, '[]')
					&& daterange(${dates.validFrom}::date, ${dates.validUntil}::date, '[]')`,
			),
		)
		.limit(1);
	return row !== undefined;
}

export async function insertPeriod(
	tx: Transaction,
	scope: Scope & { dates: SevereDisabilityDates; actorUserId: string },
): Promise<string> {
	const [row] = await tx
		.insert(employeeSevereDisabilityPeriod)
		.values({
			organizationId: scope.organizationId,
			employeeId: scope.employeeId,
			validFrom: scope.dates.validFrom,
			validUntil: scope.dates.validUntil,
			createdBy: scope.actorUserId,
			updatedBy: scope.actorUserId,
		})
		.returning({ id: employeeSevereDisabilityPeriod.id });
	if (!row) throw new Error("The severe disability period was not recorded");
	return row.id;
}

export async function updatePeriod(
	tx: Transaction,
	scope: Scope & { periodId: string; dates: SevereDisabilityDates; actorUserId: string },
): Promise<void> {
	await tx
		.update(employeeSevereDisabilityPeriod)
		.set({
			validFrom: scope.dates.validFrom,
			validUntil: scope.dates.validUntil,
			updatedBy: scope.actorUserId,
		})
		.where(and(scopeOf(scope), eq(employeeSevereDisabilityPeriod.id, scope.periodId)));
}

export async function deletePeriod(tx: Transaction, scope: Scope & { periodId: string }) {
	await tx
		.delete(employeeSevereDisabilityPeriod)
		.where(and(scopeOf(scope), eq(employeeSevereDisabilityPeriod.id, scope.periodId)));
}

/** Every period of the employee, for the personal data export. */
export async function loadPeriodsForExport(db: Reader, scope: Scope) {
	return db
		.select()
		.from(employeeSevereDisabilityPeriod)
		.where(scopeOf(scope))
		.orderBy(asc(employeeSevereDisabilityPeriod.validFrom));
}

const HISTORY_ACTIONS = {
	"severe_disability_period.recorded": "recorded",
	"severe_disability_period.changed": "changed",
	"severe_disability_period.removed": "removed",
} as const satisfies Record<string, SevereDisabilityHistoryEntry["action"]>;

function parseJson(value: unknown): Record<string, unknown> | null {
	if (value === null || value === undefined) return null;
	if (typeof value === "object") return value as Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(String(value));
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function datesOf(value: unknown): SevereDisabilityDates | null {
	const object = parseJson(value);
	if (!object || typeof object.validFrom !== "string") return null;
	return {
		validFrom: object.validFrom,
		validUntil: typeof object.validUntil === "string" ? object.validUntil : null,
	};
}

/** The record's audit entries for one employee, newest first. */
export async function loadHistory(
	db: Reader,
	scope: Scope,
): Promise<SevereDisabilityHistoryEntry[]> {
	const rows = await db
		.select({
			id: auditLog.id,
			action: auditLog.action,
			performedBy: auditLog.performedBy,
			performedByName: user.name,
			metadata: auditLog.metadata,
			changes: auditLog.changes,
			timestamp: auditLog.timestamp,
		})
		.from(auditLog)
		.leftJoin(user, eq(user.id, auditLog.performedBy))
		.where(
			and(
				eq(auditLog.organizationId, scope.organizationId),
				eq(auditLog.entityType, SEVERE_DISABILITY_AUDIT_ENTITY_TYPE),
				eq(auditLog.employeeId, scope.employeeId),
			),
		)
		.orderBy(desc(auditLog.timestamp), desc(auditLog.id));
	return rows.flatMap((row) => {
		const action = HISTORY_ACTIONS[row.action as keyof typeof HISTORY_ACTIONS];
		const dates = datesOf(row.metadata);
		if (!action || !dates) return [];
		const changes = parseJson(row.changes);
		return [
			{
				id: row.id,
				action,
				...dates,
				previous: action === "changed" ? datesOf(changes?.before) : null,
				performedBy: row.performedBy,
				performedByName: row.performedByName,
				at: row.timestamp.toISOString(),
			},
		];
	});
}

function scopeOf(scope: Scope) {
	return and(
		eq(employeeSevereDisabilityPeriod.organizationId, scope.organizationId),
		eq(employeeSevereDisabilityPeriod.employeeId, scope.employeeId),
	);
}
