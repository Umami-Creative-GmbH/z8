import "server-only";

import { and, asc, desc, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { user } from "@/db/auth-schema";
import { auditLog, employeeVacationAllowance, vacationAdjustment } from "@/db/schema";
import { employeeSevereDisabilityAlreadyGranted } from "@/db/schema/severe-disability";
import { AuditAction } from "@/lib/audit-logger";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE } from "./audit-entity";
import { undoNewestFirst } from "./audit-replay";
import type { Transaction } from "./store";
import type { AlreadyGrantedDaysView, AlreadyGrantedHistoryEntry } from "./types";

/*
 * The only reads and writes of `employee_severe_disability_already_granted` (#2140). Every query
 * is scoped by organization and employee. Access is decided by the caller
 * (`severe-disability.ts`); nothing here checks it.
 */

type Reader = Pick<DatabaseClient, "select">;
type Scope = { organizationId: string; employeeId: string };

export type StoredAlreadyGrantedDays = { id: string; leaveYear: number; days: number };

/** The employee's stated days per leave year, oldest year first, with who last changed each. */
export async function loadAlreadyGrantedViews(
	db: Reader,
	scope: Scope,
): Promise<AlreadyGrantedDaysView[]> {
	const updater = alias(user, "severe_disability_granted_updater");
	const rows = await db
		.select({ row: employeeSevereDisabilityAlreadyGranted, updatedByName: updater.name })
		.from(employeeSevereDisabilityAlreadyGranted)
		.leftJoin(updater, eq(updater.id, employeeSevereDisabilityAlreadyGranted.updatedBy))
		.where(scopeOf(scope))
		.orderBy(asc(employeeSevereDisabilityAlreadyGranted.leaveYear));
	return rows.map(({ row, updatedByName }) => ({
		leaveYear: row.leaveYear,
		days: Number(row.days),
		updatedAt: row.updatedAt.toISOString(),
		updatedByName,
	}));
}

export async function loadAlreadyGranted(
	db: Reader,
	scope: Scope & { leaveYear: number },
): Promise<StoredAlreadyGrantedDays | null> {
	const [row] = await db
		.select({
			id: employeeSevereDisabilityAlreadyGranted.id,
			leaveYear: employeeSevereDisabilityAlreadyGranted.leaveYear,
			days: employeeSevereDisabilityAlreadyGranted.days,
		})
		.from(employeeSevereDisabilityAlreadyGranted)
		.where(
			and(scopeOf(scope), eq(employeeSevereDisabilityAlreadyGranted.leaveYear, scope.leaveYear)),
		)
		.limit(1);
	return row ? { ...row, days: Number(row.days) } : null;
}

/**
 * Whether the employee has a custom allowance or a manual adjustment in the leave year: what a
 * statement of already granted days needs. Neither table holds the organization; the caller has
 * already checked that the employee is the organization's.
 */
export async function hasAllowanceOrManualAdjustment(
	db: Reader,
	scope: Scope & { leaveYear: number },
): Promise<boolean> {
	const [allowance] = await db
		.select({ id: employeeVacationAllowance.id })
		.from(employeeVacationAllowance)
		.where(
			and(
				eq(employeeVacationAllowance.employeeId, scope.employeeId),
				eq(employeeVacationAllowance.year, scope.leaveYear),
				isNotNull(employeeVacationAllowance.customAnnualDays),
			),
		)
		.limit(1);
	if (allowance) return true;
	const [manual] = await db
		.select({ id: vacationAdjustment.id })
		.from(vacationAdjustment)
		.where(
			and(
				eq(vacationAdjustment.employeeId, scope.employeeId),
				eq(vacationAdjustment.year, scope.leaveYear),
				eq(vacationAdjustment.kind, "manual"),
			),
		)
		.limit(1);
	return manual !== undefined;
}

/** The stated days of one leave year for several employees of the organization, for the balance. */
export async function loadEmployeesAlreadyGranted(
	db: Reader,
	scope: { organizationId: string; employeeIds: readonly string[]; leaveYear: number },
): Promise<Map<string, number>> {
	if (scope.employeeIds.length === 0) return new Map();
	const rows = await db
		.select({
			employeeId: employeeSevereDisabilityAlreadyGranted.employeeId,
			days: employeeSevereDisabilityAlreadyGranted.days,
		})
		.from(employeeSevereDisabilityAlreadyGranted)
		.where(
			and(
				eq(employeeSevereDisabilityAlreadyGranted.organizationId, scope.organizationId),
				inArray(employeeSevereDisabilityAlreadyGranted.employeeId, [...scope.employeeIds]),
				eq(employeeSevereDisabilityAlreadyGranted.leaveYear, scope.leaveYear),
			),
		);
	return new Map(rows.map((row) => [row.employeeId, Number(row.days)]));
}

/**
 * `loadEmployeesAlreadyGranted` as the statements stood at `at` (#2141): today's days with every
 * audited statement after `at` undone back to its `previousDays`, newest first; among statements
 * sharing a timestamp, the one whose `days` is the current reconstructed value is the latest. For
 * the baseline of a leave year committed by its postings, which a later statement never changes.
 */
export async function loadEmployeesAlreadyGrantedAsOf(
	db: Reader,
	scope: { organizationId: string; employeeIds: readonly string[]; leaveYear: number; at: Date },
): Promise<Map<string, number>> {
	const days = await loadEmployeesAlreadyGranted(db, scope);
	if (scope.employeeIds.length === 0) return days;
	const rows = await db
		.select({
			employeeId: auditLog.employeeId,
			metadata: auditLog.metadata,
			timestamp: auditLog.timestamp,
		})
		.from(auditLog)
		.where(
			and(
				eq(auditLog.organizationId, scope.organizationId),
				eq(auditLog.entityType, SEVERE_DISABILITY_AUDIT_ENTITY_TYPE),
				eq(auditLog.action, AuditAction.SEVERE_DISABILITY_ALREADY_GRANTED_SET),
				inArray(auditLog.employeeId, [...scope.employeeIds]),
				gt(auditLog.timestamp, scope.at),
			),
		);
	const statements = rows.flatMap((row) => {
		const metadata = parseMetadata(row.metadata);
		return row.employeeId &&
			metadata?.leaveYear === scope.leaveYear &&
			typeof metadata.days === "number" &&
			typeof metadata.previousDays === "number"
			? [
					{
						employeeId: row.employeeId,
						at: row.timestamp.getTime(),
						days: metadata.days,
						previousDays: metadata.previousDays,
					},
				]
			: [];
	});
	const current = (employeeId: string) => days.get(employeeId) ?? 0;
	undoNewestFirst(statements, {
		key: (statement) => statement.employeeId,
		at: (statement) => statement.at,
		pick: (ties) =>
			ties.find((statement) => statement.days === current(statement.employeeId)) ?? ties[0],
		undo: (statement) => {
			if (statement.previousDays > 0) days.set(statement.employeeId, statement.previousDays);
			else days.delete(statement.employeeId);
		},
	});
	return days;
}

function parseMetadata(
	value: string | null,
): { leaveYear?: unknown; days?: unknown; previousDays?: unknown } | null {
	if (!value) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return parsed && typeof parsed === "object" ? parsed : null;
	} catch {
		return null;
	}
}

/** Inserts or replaces the stated days of the leave year; returns the row's id. */
export async function upsertAlreadyGranted(
	tx: Transaction,
	scope: Scope & { leaveYear: number; days: number; actorUserId: string },
): Promise<string> {
	const [row] = await tx
		.insert(employeeSevereDisabilityAlreadyGranted)
		.values({
			organizationId: scope.organizationId,
			employeeId: scope.employeeId,
			leaveYear: scope.leaveYear,
			days: scope.days.toFixed(2),
			createdBy: scope.actorUserId,
			updatedBy: scope.actorUserId,
		})
		.onConflictDoUpdate({
			target: [
				employeeSevereDisabilityAlreadyGranted.organizationId,
				employeeSevereDisabilityAlreadyGranted.employeeId,
				employeeSevereDisabilityAlreadyGranted.leaveYear,
			],
			set: { days: scope.days.toFixed(2), updatedBy: scope.actorUserId },
		})
		.returning({ id: employeeSevereDisabilityAlreadyGranted.id });
	if (!row) throw new Error("The already granted days were not recorded");
	return row.id;
}

export async function deleteAlreadyGranted(tx: Transaction, scope: Scope & { leaveYear: number }) {
	await tx
		.delete(employeeSevereDisabilityAlreadyGranted)
		.where(
			and(scopeOf(scope), eq(employeeSevereDisabilityAlreadyGranted.leaveYear, scope.leaveYear)),
		);
}

/** Every stated year of the employee, for the personal data export. */
export async function loadAlreadyGrantedForExport(db: Reader, scope: Scope) {
	return db
		.select()
		.from(employeeSevereDisabilityAlreadyGranted)
		.where(scopeOf(scope))
		.orderBy(asc(employeeSevereDisabilityAlreadyGranted.leaveYear));
}

/** The audited statements of already granted days for one employee, newest first. */
export async function loadAlreadyGrantedHistory(
	db: Reader,
	scope: Scope,
): Promise<AlreadyGrantedHistoryEntry[]> {
	const rows = await db
		.select({
			id: auditLog.id,
			performedBy: auditLog.performedBy,
			performedByName: user.name,
			metadata: auditLog.metadata,
			timestamp: auditLog.timestamp,
		})
		.from(auditLog)
		.leftJoin(user, eq(user.id, auditLog.performedBy))
		.where(
			and(
				eq(auditLog.organizationId, scope.organizationId),
				eq(auditLog.entityType, SEVERE_DISABILITY_AUDIT_ENTITY_TYPE),
				eq(auditLog.action, AuditAction.SEVERE_DISABILITY_ALREADY_GRANTED_SET),
				eq(auditLog.employeeId, scope.employeeId),
			),
		)
		.orderBy(desc(auditLog.timestamp), desc(auditLog.id));
	return rows.flatMap((row) => {
		const metadata = objectOf(row.metadata);
		if (
			typeof metadata?.leaveYear !== "number" ||
			typeof metadata.days !== "number" ||
			typeof metadata.previousDays !== "number"
		)
			return [];
		return [
			{
				id: row.id,
				leaveYear: metadata.leaveYear,
				days: metadata.days,
				previousDays: metadata.previousDays,
				performedBy: row.performedBy,
				performedByName: row.performedByName,
				at: row.timestamp.toISOString(),
			},
		];
	});
}

function objectOf(value: unknown): Record<string, unknown> | null {
	if (value === null || value === undefined) return null;
	if (typeof value === "object") return value as Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(String(value));
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function scopeOf(scope: Scope) {
	return and(
		eq(employeeSevereDisabilityAlreadyGranted.organizationId, scope.organizationId),
		eq(employeeSevereDisabilityAlreadyGranted.employeeId, scope.employeeId),
	);
}
