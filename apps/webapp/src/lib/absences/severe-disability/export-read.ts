import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { severeDisabilityLeaveReview } from "@/db/schema/severe-disability";

import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadAlreadyGrantedForExport } from "./already-granted-store";
import { loadPeriodsForExport } from "./store";

/*
 * The severe disability module's read for the personal data export (#2138).
 * Not a viewer's read: the export pipeline has already decided who may export
 * whose data (the employee themselves, or an org admin). The record is the
 * employee's own personal data, so both export kinds hold it in full.
 */

export type SevereDisabilityExportRow = {
	id: string;
	validFrom: string;
	validUntil: string | null;
	createdAt: Date;
	createdBy: string | null;
	updatedAt: Date;
	updatedBy: string | null;
};

/** Every period of the employee, oldest first; scoped to the organization and the employee. */
export async function readSevereDisabilityForExport(
	database: Pick<DatabaseClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<SevereDisabilityExportRow[]> {
	const rows = await loadPeriodsForExport(database, scope);
	return rows.map((row) => ({
		id: row.id,
		validFrom: row.validFrom,
		validUntil: row.validUntil,
		createdAt: row.createdAt,
		createdBy: row.createdBy,
		updatedAt: row.updatedAt,
		updatedBy: row.updatedBy,
	}));
}

export type SevereDisabilityLeaveReviewExportRow = {
	id: string;
	earningYear: number;
	committedDays: number;
	derivedDays: number;
	differenceDays: number;
	decision: "restored" | "not_restored";
	restoredDays: number;
	restoredIntoYear: number | null;
	reasonCode: string | null;
	decidedAt: Date;
	decidedBy: string | null;
};

/**
 * HR's decisions on historical differences of the employee's additional leave in committed years
 * (#2141), oldest first; scoped to the organization and the employee.
 */
export async function readSevereDisabilityLeaveReviewsForExport(
	database: Pick<DatabaseClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<SevereDisabilityLeaveReviewExportRow[]> {
	const rows = await database
		.select()
		.from(severeDisabilityLeaveReview)
		.where(
			and(
				eq(severeDisabilityLeaveReview.organizationId, scope.organizationId),
				eq(severeDisabilityLeaveReview.employeeId, scope.employeeId),
			),
		)
		.orderBy(
			asc(severeDisabilityLeaveReview.earningYear),
			asc(severeDisabilityLeaveReview.decidedAt),
		);
	return rows.map((row) => ({
		id: row.id,
		earningYear: row.earningYear,
		committedDays: Number(row.committedDays),
		derivedDays: Number(row.derivedDays),
		differenceDays: Number(row.differenceDays),
		decision: row.decision,
		restoredDays: Number(row.restoredDays),
		restoredIntoYear: row.restoredIntoYear,
		reasonCode: row.reasonCode,
		decidedAt: row.decidedAt,
		decidedBy: row.decidedBy,
	}));
}

export type SevereDisabilityAlreadyGrantedExportRow = {
	leaveYear: number;
	/** As stored, two decimals. */
	days: string;
	createdAt: Date;
	createdBy: string | null;
	updatedAt: Date;
	updatedBy: string | null;
};

/**
 * The days of additional leave HR stated were already granted, per leave year, oldest first
 * (#2140). Part of the same record, so in full in both export kinds.
 */
export async function readSevereDisabilityAlreadyGrantedForExport(
	database: Pick<DatabaseClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<SevereDisabilityAlreadyGrantedExportRow[]> {
	const rows = await loadAlreadyGrantedForExport(database, scope);
	return rows.map((row) => ({
		leaveYear: row.leaveYear,
		days: row.days,
		createdAt: row.createdAt,
		createdBy: row.createdBy,
		updatedAt: row.updatedAt,
		updatedBy: row.updatedBy,
	}));
}
