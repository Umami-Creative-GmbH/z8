import { and, asc, eq, gte, isNull, lt, lte, or } from "drizzle-orm";

import { db } from "@/db";
import { absenceEntry, shift, workPeriod } from "@/db/schema";
import { listAbsenceOwnRequests } from "@/lib/absences/own-request-source";
import { findOwnPendingTimeCorrections } from "@/lib/approvals/server/own-time-corrections";
import { instantToDB } from "@/lib/datetime/drizzle-adapter";
import {
	comparePlainDates,
	dateFromInstant,
	instantFromDate,
	parseInstant,
	parsePlainDate,
	plainDateAt,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { shiftCalendarDate, shiftDateBounds } from "@/lib/scheduling/shift-date";
import { type AbsenceOwnRequest, ownRequestKey } from "@/lib/self-service-requests/own-request";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isValidTimeZone, parseTimeZone } from "@/lib/timezone/validation";
import type { TimeFormat } from "@/lib/user-preferences/time-format";
import type { WorkdayTimelineResult } from "./workday-timeline.types";
import { getSelectedWorkdayDate } from "./workday-timeline-date";
import type {
	WorkdayAbsenceSource,
	WorkdayPendingRequestSource,
	WorkdayShiftSource,
	WorkdayWorkPeriodSource,
} from "./workday-timeline-normalize";
import { normalizeWorkdayTimeline } from "./workday-timeline-normalize";

const logger = createLogger("WorkdayTimelineData");

interface GetWorkdayTimelineDataInput {
	employeeId: string;
	organizationId: string;
	timezone: string;
	locale: string;
	timeFormat?: TimeFormat;
	dateParam: string | undefined;
	now?: Date;
}

interface WorkPeriodRow {
	id: string;
	startTime: Date;
	endTime: Date | null;
	durationMinutes: number | null;
	approvalStatus: "approved" | "pending" | "rejected";
	pendingChanges: unknown;
	wasAutoAdjusted: boolean;
	autoAdjustmentReason: unknown;
}

interface ShiftRow {
	id: string;
	date: Date;
	startTime: string;
	endTime: string;
	status: string;
	notes: string | null;
}

interface AbsenceRow {
	id: string;
	startDate: Date | string;
	endDate: Date | string;
	startPeriod: string;
	endPeriod: string;
	status: "approved" | "pending" | "rejected";
	category?: { organizationId: string; name: string; color: string | null } | null;
}

export async function getWorkdayTimelineData({
	employeeId,
	organizationId,
	timezone,
	locale,
	timeFormat,
	dateParam,
	now,
}: GetWorkdayTimelineDataInput): Promise<WorkdayTimelineResult> {
	const selectedDate = getSelectedWorkdayDate({ dateParam, timezone, locale, now });
	const startBound = instantToDB(selectedDate.startUtc)!;
	const endBound = instantToDB(selectedDate.endUtc)!;
	const selectedLogicalDate = selectedDate.dateKey;

	try {
		const organizationTimezone = await loadOrganizationTimezone(db, organizationId);
		const loadingWorkPeriods = loadWorkPeriods({
			employeeId,
			organizationId,
			startBound,
			endBound,
		});
		const [workPeriods, workPeriodsWithListedCorrection, shifts, absences, absenceRequests] =
			await Promise.all([
				loadingWorkPeriods,
				loadingWorkPeriods.then((periods) =>
					loadWorkPeriodsWithListedCorrection({
						employeeId,
						organizationId,
						workPeriodIds: periods.map((period) => period.id),
					}),
				),
				loadShifts({
					employeeId,
					organizationId,
					date: selectedLogicalDate,
					organizationTimezone,
				}),
				loadAbsences({ employeeId, organizationId, selectedLogicalDate }),
				loadAbsenceRequests({ employeeId, organizationId, now }),
			]);

		// Request days read in the viewer's zone, as /my-requests reads them; the organization's is for shifts.
		const relevantPendingRequests = absenceRequests.filter(
			(request) =>
				request.status === "pending" &&
				isRequestRelevantToSelectedDate(request, selectedDate.dateKey, timezone),
		);

		return {
			success: true,
			data: normalizeWorkdayTimeline({
				selectedDate,
				timezone,
				organizationTimezone,
				locale,
				timeFormat,
				workPeriods,
				shifts,
				absences,
				pendingRequests: relevantPendingRequests.map(mapPendingRequest),
				workPeriodsWithListedCorrection,
			}),
		};
	} catch (error) {
		logger.error({ error }, "Workday timeline data could not be loaded");

		return { success: false, selectedDate, error: "Timeline unavailable" };
	}
}

async function loadWorkPeriods({
	employeeId,
	organizationId,
	startBound,
	endBound,
}: {
	employeeId: string;
	organizationId: string;
	startBound: Date;
	endBound: Date;
}): Promise<WorkdayWorkPeriodSource[]> {
	const rows = (await db.query.workPeriod.findMany({
		where: and(
			eq(workPeriod.organizationId, organizationId),
			eq(workPeriod.employeeId, employeeId),
			isNull(workPeriod.deletedAt),
			lte(workPeriod.startTime, endBound),
			or(gte(workPeriod.endTime, startBound), isNull(workPeriod.endTime)),
		),
		orderBy: [asc(workPeriod.startTime)],
	})) as WorkPeriodRow[];

	return rows.map((row) => ({
		id: row.id,
		startTime: row.startTime,
		endTime: row.endTime,
		durationMinutes: row.durationMinutes,
		approvalStatus: row.approvalStatus,
		pendingChanges: normalizePendingChanges(row.pendingChanges),
		wasAutoAdjusted: row.wasAutoAdjusted,
		autoAdjustmentReason: row.autoAdjustmentReason,
	}));
}

/** The published shifts whose organization-local `shift.date` is `date`. */
async function loadShifts({
	employeeId,
	organizationId,
	date,
	organizationTimezone,
}: {
	employeeId: string;
	organizationId: string;
	date: string;
	organizationTimezone: string;
}): Promise<WorkdayShiftSource[]> {
	const bounds = shiftDateBounds(date, organizationTimezone);
	const rows = (await db.query.shift.findMany({
		where: and(
			eq(shift.organizationId, organizationId),
			eq(shift.employeeId, employeeId),
			gte(shift.date, bounds.start),
			lt(shift.date, bounds.endExclusive),
			eq(shift.status, "published"),
		),
		orderBy: [asc(shift.startTime)],
	})) as ShiftRow[];

	return rows.map((row) => ({
		id: row.id,
		date: shiftCalendarDate(row.date, organizationTimezone).toString(),
		startTime: row.startTime,
		endTime: row.endTime,
		status: row.status,
		notes: row.notes,
	}));
}

async function loadAbsences({
	employeeId,
	organizationId,
	selectedLogicalDate,
}: {
	employeeId: string;
	organizationId: string;
	selectedLogicalDate: string;
}): Promise<WorkdayAbsenceSource[]> {
	const rows = (await db.query.absenceEntry.findMany({
		where: and(
			eq(absenceEntry.organizationId, organizationId),
			eq(absenceEntry.employeeId, employeeId),
			lte(absenceEntry.startDate, selectedLogicalDate),
			gte(absenceEntry.endDate, selectedLogicalDate),
		),
		with: { category: true },
		orderBy: [asc(absenceEntry.startDate)],
	})) as unknown as AbsenceRow[];

	return rows.map((row) => {
		// Only the organization's own category names and colours the absence (#2236 review).
		const category = row.category?.organizationId === organizationId ? row.category : null;
		return {
			id: row.id,
			startDate: formatLogicalDate(row.startDate),
			endDate: formatLogicalDate(row.endDate),
			startPeriod: row.startPeriod,
			endPeriod: row.endPeriod,
			status: row.status,
			categoryName: category?.name ?? "Absence",
			categoryColor: category?.color ?? null,
		};
	});
}

/**
 * The shown work periods with a pending time correction, by Approvals' targeted read (#2238): the
 * rule My Requests lists corrections by, without its limit. A failure is isolated and logged: the
 * day still renders, with the warnings its work periods carry themselves and no links.
 */
async function loadWorkPeriodsWithListedCorrection(input: {
	employeeId: string;
	organizationId: string;
	workPeriodIds: string[];
}): Promise<ReadonlySet<string>> {
	try {
		const pending = await findOwnPendingTimeCorrections(db, input);
		return new Set(pending.map((correction) => correction.facts.workPeriodId));
	} catch (error) {
		logger.warn(
			{ error, organizationId: input.organizationId },
			"Workday timeline pending time corrections could not be loaded",
		);
		return new Set();
	}
}

/**
 * The employee's own absence requests, from the Absences source: the only requests the timeline
 * shows as items, tied to working days. A pending time correction is shown by its work period's
 * warning, and earlier expense claims not at all. A failure is isolated and logged: the day still
 * renders, without pending absences.
 */
async function loadAbsenceRequests(input: {
	employeeId: string;
	organizationId: string;
	now: Date | undefined;
}): Promise<AbsenceOwnRequest[]> {
	try {
		return await listAbsenceOwnRequests({
			employeeId: input.employeeId,
			organizationId: input.organizationId,
			now: input.now ? instantFromDate(input.now) : systemClock.nowInstant(),
		});
	} catch (error) {
		logger.warn(
			{ error, organizationId: input.organizationId },
			"Workday timeline pending absence requests could not be loaded",
		);
		return [];
	}
}

/** A pending absence request, as the timeline shows it. */
function mapPendingRequest(request: AbsenceOwnRequest): WorkdayPendingRequestSource {
	return {
		id: ownRequestKey(request),
		sourceType: request.sourceType,
		status: "pending",
		categoryName: request.facts.categoryName,
		startDate: request.facts.startDate,
		endDate: request.facts.endDate,
		submittedAt: dateFromInstant(parseInstant(request.submittedAt)),
		sourceHref: request.href,
	};
}

/**
 * Whether an absence request belongs on the selected day: the day, in the viewer's zone, it was
 * submitted on, or any day of its inclusive range.
 */
export function isRequestRelevantToSelectedDate(
	request: Pick<AbsenceOwnRequest, "submittedAt" | "facts">,
	selectedDateKey: string,
	timezone: string,
): boolean {
	const zone = isValidTimeZone(timezone) ? parseTimeZone(timezone) : "UTC";
	const selected = parsePlainDate(selectedDateKey);
	if (comparePlainDates(plainDateAt(parseInstant(request.submittedAt), zone), selected) === 0) {
		return true;
	}
	return (
		comparePlainDates(parsePlainDate(request.facts.startDate), selected) <= 0 &&
		comparePlainDates(selected, parsePlainDate(request.facts.endDate)) <= 0
	);
}

export function isWorkPeriodRelevantToSelectedDate(
	period: Pick<WorkPeriodRow, "startTime" | "endTime">,
	selectedDate: Pick<ReturnType<typeof getSelectedWorkdayDate>, "startUtc" | "endUtc">,
): boolean {
	const selectedStart = dateFromInstant(selectedDate.startUtc);
	const selectedEnd = dateFromInstant(selectedDate.endUtc);

	return (
		period.startTime <= selectedEnd && (period.endTime === null || period.endTime >= selectedStart)
	);
}

function normalizePendingChanges(pendingChanges: unknown): string | null {
	if (pendingChanges == null) return null;
	if (typeof pendingChanges === "string") return pendingChanges;

	return JSON.stringify(pendingChanges);
}

function formatLogicalDate(value: Date | string): string {
	if (typeof value === "string") return value;

	return value.toISOString().slice(0, 10);
}
