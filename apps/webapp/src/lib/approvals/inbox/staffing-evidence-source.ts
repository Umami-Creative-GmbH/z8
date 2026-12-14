import { and, eq, gte, inArray, lt } from "drizzle-orm";
import {
	coverageRule,
	employee,
	location,
	locationSubarea,
	shift,
} from "@/db/schema";
import { loadCoworkerLeave } from "@/lib/absences/coworker-leave.server";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	shiftCalendarDate,
	shiftDateRangeBounds,
} from "@/lib/scheduling/shift-date";
import { createLogger } from "@/lib/logger";
import type { ApprovalDatabase } from "../server/types";
import type {
	CoverageAbsence,
	CoverageRule,
	CoverageShift,
} from "./absence-coverage";

const logger = createLogger("StaffingEvidence");

interface StaffingEvidence {
	shifts: CoverageShift[];
	rules: CoverageRule[];
	absences: CoverageAbsence[];
	/** Colleagues' leave could not be read, so `absences` proves nothing. */
	leaveUnread?: true;
	/** The employee also has shifts in areas outside this organization, which were left out. */
	rosterIncomplete?: true;
}
/** Published staffing evidence whose employees, areas and parent locations belong to this organization. */
export async function readOrganizationStaffingEvidence(
	database: ApprovalDatabase,
	{
		organizationId,
		employeeId,
		startDate,
		endDate,
		timezone,
		keepPartialEvidence = false,
	}: {
		organizationId: string;
		employeeId: string;
		startDate: string;
		endDate: string;
		timezone: string;
		/**
		 * Keep what could be read and flag the rest, instead of returning nothing for an area outside
		 * the organization and throwing on a failed leave read.
		 */
		keepPartialEvidence?: boolean;
	},
): Promise<StaffingEvidence> {
	const result: StaffingEvidence = { shifts: [], rules: [], absences: [] };
	const bounds = shiftDateRangeBounds(
		parsePlainDate(startDate).subtract({ days: 1 }),
		parsePlainDate(endDate).add({ days: 1 }),
		timezone,
	);
	const ownShifts = await database.query.shift.findMany({
		where: and(
			eq(shift.organizationId, organizationId),
			eq(shift.employeeId, employeeId),
			eq(shift.status, "published"),
			gte(shift.date, bounds.start),
			lt(shift.date, bounds.endExclusive),
		),
	});
	const subareas = [...new Set(ownShifts.map((own) => own.subareaId))];
	if (!subareas.length) return result;
	const allowedAreas = await database
		.select({ id: locationSubarea.id })
		.from(locationSubarea)
		.innerJoin(
			location,
			and(
				eq(location.id, locationSubarea.locationId),
				eq(location.organizationId, organizationId),
			),
		)
		.where(inArray(locationSubarea.id, subareas));
	const areaIds = allowedAreas.map((area) => area.id);
	if (areaIds.length !== subareas.length) {
		if (!keepPartialEvidence) return result;
		result.rosterIncomplete = true;
		if (!areaIds.length) return result;
	}
	// One after another: `database` may be a transaction, one connection,
	// and pg@9 refuses a query while another is executing.
	const rules = await database
		.select({
			id: coverageRule.id,
			organizationId: coverageRule.organizationId,
			subareaId: coverageRule.subareaId,
			dayOfWeek: coverageRule.dayOfWeek,
			startTime: coverageRule.startTime,
			endTime: coverageRule.endTime,
			minimumStaffCount: coverageRule.minimumStaffCount,
			subareaName: locationSubarea.name,
		})
		.from(coverageRule)
		.innerJoin(
			locationSubarea,
			eq(locationSubarea.id, coverageRule.subareaId),
		)
		.innerJoin(
			location,
			and(
				eq(location.id, locationSubarea.locationId),
				eq(location.organizationId, organizationId),
			),
		)
		.where(
			and(
				eq(coverageRule.organizationId, organizationId),
				inArray(coverageRule.subareaId, areaIds),
			),
		);
	const published = await database
		.select({
			id: shift.id,
			organizationId: shift.organizationId,
			employeeId: shift.employeeId,
			subareaId: shift.subareaId,
			date: shift.date,
			startTime: shift.startTime,
			endTime: shift.endTime,
		})
		.from(shift)
		.innerJoin(locationSubarea, eq(locationSubarea.id, shift.subareaId))
		.innerJoin(
			location,
			and(
				eq(location.id, locationSubarea.locationId),
				eq(location.organizationId, organizationId),
			),
		)
		.innerJoin(
			employee,
			and(
				eq(employee.id, shift.employeeId),
				eq(employee.organizationId, organizationId),
			),
		)
		.where(
			and(
				eq(shift.organizationId, organizationId),
				eq(shift.status, "published"),
				inArray(shift.subareaId, areaIds),
				gte(shift.date, bounds.start),
				lt(shift.date, bounds.endExclusive),
			),
		);
	result.shifts = published.map((own) => ({
		...own,
		date: shiftCalendarDate(own.date, timezone).toString(),
	}));
	result.rules = rules;
	const employeeIds = [
		...new Set(
			published.flatMap((own) => (own.employeeId ? [own.employeeId] : [])),
		),
	];
	try {
		result.absences = await loadCoworkerLeave(database, {
			organizationId,
			employeeIds,
			startDate,
			endDate,
		});
	} catch (error) {
		if (!keepPartialEvidence) throw error;
		logger.error({ error, organizationId }, "Failed to read colleagues' leave for staffing evidence");
		result.leaveUnread = true;
	}
	return result;
}