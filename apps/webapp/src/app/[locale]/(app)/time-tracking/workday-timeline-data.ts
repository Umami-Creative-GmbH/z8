import { and, asc, eq, gte, isNull, lt, lte, or } from "drizzle-orm";

import { db } from "@/db";
import { absenceEntry, shift, workPeriod } from "@/db/schema";
import { findOwnPendingTimeCorrections } from "@/lib/approvals/server/own-time-corrections";
import { instantToDB } from "@/lib/datetime/drizzle-adapter";
import { dateFromInstant, instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { shiftCalendarDate, shiftDateBounds } from "@/lib/scheduling/shift-date";
import { getSelfServiceRequests } from "@/lib/self-service-requests/get-self-service-requests";
import type { SelfServiceRequestItem } from "@/lib/self-service-requests/types";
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
	locale?: string;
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
	category?: { name: string; color: string | null } | null;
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
		const [workPeriods, workPeriodsWithListedCorrection, shifts, absences, pendingRequests] =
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
				getSelfServiceRequests({
					employeeId,
					organizationId,
					filters: { status: "pending" },
					sources: TIMELINE_REQUEST_SOURCES,
					// The viewer's zone, as /my-requests reads request dates; the organization's is for shifts.
					timeZone: timezone,
				}),
			]);

		if (pendingRequests.sourceErrors.length > 0) {
			logger.warn(
				{ sourceErrors: pendingRequests.sourceErrors },
				"Workday timeline request sources partially failed",
			);
		}

		const relevantPendingRequests = pendingRequests.items.filter((request) =>
			isRequestRelevantToSelectedDate(request, selectedDate.dateKey, timezone),
		);

		return {
			success: true,
			data: normalizeWorkdayTimeline({
				selectedDate,
				timezone,
				organizationTimezone,
				timeFormat,
				workPeriods,
				shifts,
				absences,
				pendingRequests: relevantPendingRequests.flatMap(mapPendingRequest),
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

	return rows.map((row) => ({
		id: row.id,
		startDate: formatLogicalDate(row.startDate),
		endDate: formatLogicalDate(row.endDate),
		startPeriod: row.startPeriod,
		endPeriod: row.endPeriod,
		status: row.status,
		categoryName: row.category?.name ?? "Absence",
		categoryColor: row.category?.color ?? null,
	}));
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
 * The pending requests the timeline shows as items: absences, tied to a working day. A pending
 * time correction is shown by its work period's warning, and earlier expense claims not at all.
 */
const TIMELINE_REQUEST_SOURCES = ["absence"] as const;
type TimelineRequestSource = (typeof TIMELINE_REQUEST_SOURCES)[number];

function isTimelineRequestSource(
	sourceType: SelfServiceRequestItem["sourceType"],
): sourceType is TimelineRequestSource {
	return (TIMELINE_REQUEST_SOURCES as readonly string[]).includes(sourceType);
}

function mapPendingRequest(request: SelfServiceRequestItem): WorkdayPendingRequestSource[] {
	const { sourceType, status } = request;
	// Returned, expired and withdrawn come only from sources the timeline does not show.
	if (
		!isTimelineRequestSource(sourceType) ||
		status === "returned" ||
		status === "expired" ||
		status === "withdrawn"
	) {
		return [];
	}
	return [
		{
			id: request.id,
			sourceType,
			status,
			title: request.title,
			subtitle: request.subtitle,
			submittedAt: request.submittedAt,
			sourceHref: request.sourceHref,
		},
	];
}

export function isRequestRelevantToSelectedDate(
	request: SelfServiceRequestItem,
	selectedDateKey: string,
	timezone: string,
): boolean {
	const zone = isValidTimeZone(timezone) ? parseTimeZone(timezone) : "UTC";
	const submittedDateKey = plainDateAt(instantFromDate(request.submittedAt), zone).toString();

	if (submittedDateKey === selectedDateKey) return true;
	if (request.subtitle.includes(selectedDateKey)) return true;

	return getDateRanges(request.subtitle).some(
		({ startDateKey, endDateKey }) =>
			startDateKey <= selectedDateKey && selectedDateKey <= endDateKey,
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

function getDateRanges(subtitle: string): Array<{ startDateKey: string; endDateKey: string }> {
	const ranges: Array<{ startDateKey: string; endDateKey: string }> = [];
	const rangePattern = /(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/g;

	for (const match of subtitle.matchAll(rangePattern)) {
		const [, startDateKey, endDateKey] = match;
		if (startDateKey && endDateKey) ranges.push({ startDateKey, endDateKey });
	}

	return ranges;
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
