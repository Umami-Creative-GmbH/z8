import "server-only";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import type { db } from "@/db";
import { absenceEntry, timeRecord } from "@/db/schema";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { hasAmbiguousLeaveTimes, type StoredCoworkerLeave } from "./coworker-leave";

const logger = createLogger("CoworkerLeave");

type LeaveDatabase = Pick<typeof db, "query">;

export interface StoredCoworkerLeaveRow extends StoredCoworkerLeave {
	id: string;
	organizationId: string;
}

/**
 * The employees' stored absences that can affect work on the organization-local dates, with the
 * recorded hours where the stored periods leave them open (#2275). Reads only this organization's
 * rows. One query after another: `database` may be a transaction, one connection.
 */
export async function loadCoworkerLeave(
	database: LeaveDatabase,
	input: {
		organizationId: string;
		employeeIds: readonly string[];
		startDate: string;
		endDate: string;
	},
): Promise<StoredCoworkerLeaveRow[]> {
	const { organizationId } = input;
	const employeeIds = [...new Set(input.employeeIds)];
	if (employeeIds.length === 0) return [];

	const absences = (
		await database.query.absenceEntry.findMany({
			where: and(
				eq(absenceEntry.organizationId, organizationId),
				inArray(absenceEntry.employeeId, employeeIds),
				inArray(absenceEntry.status, ["approved", "pending"]),
				lte(absenceEntry.startDate, input.endDate),
				// Hours entered overnight are stored on their start day only.
				gte(absenceEntry.endDate, parsePlainDate(input.startDate).subtract({ days: 1 }).toString()),
			),
			columns: {
				id: true,
				employeeId: true,
				canonicalRecordId: true,
				status: true,
				startDate: true,
				endDate: true,
				startPeriod: true,
				endPeriod: true,
			},
			with: { category: { columns: { organizationId: true, requiresWorkTime: true } } },
		})
	).filter((absence) => absence.category.organizationId === organizationId);

	const recordIds = absences.flatMap((absence) =>
		absence.status === "approved" && absence.canonicalRecordId && hasAmbiguousLeaveTimes(absence)
			? [absence.canonicalRecordId]
			: [],
	);
	const records = recordIds.length
		? await loadAbsenceRecords(database, organizationId, recordIds)
		: [];
	const recordById = new Map(records.map((record) => [record.id, record]));

	return absences.map(({ category, canonicalRecordId, ...absence }) => {
		const record = canonicalRecordId ? recordById.get(canonicalRecordId) : undefined;
		return {
			...absence,
			organizationId,
			requiresWorkTime: category.requiresWorkTime,
			recorded:
				// A backfilled record was itself derived from the stored periods and confirms nothing.
				record?.endAt && record.origin !== "system" && record.employeeId === absence.employeeId
					? {
							startAt: instantFromDate(record.startAt).toString(),
							endAt: instantFromDate(record.endAt).toString(),
						}
					: null,
		};
	});
}

/** A failed read only leaves the hours unconfirmed; the stored absences still stand. */
async function loadAbsenceRecords(
	database: LeaveDatabase,
	organizationId: string,
	recordIds: string[],
) {
	try {
		return await database.query.timeRecord.findMany({
			where: and(
				eq(timeRecord.organizationId, organizationId),
				inArray(timeRecord.id, recordIds),
				eq(timeRecord.recordKind, "absence"),
				eq(timeRecord.approvalState, "approved"),
			),
			columns: { id: true, employeeId: true, startAt: true, endAt: true, origin: true },
		});
	} catch (error) {
		logger.error({ error, organizationId }, "Failed to read the recorded hours of leave");
		return [];
	}
}
