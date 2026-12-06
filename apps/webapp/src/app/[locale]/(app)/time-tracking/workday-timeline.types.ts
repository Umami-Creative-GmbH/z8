import type { WorkPeriodAutoAdjustmentReason } from "@/db/schema";
import type { Instant } from "@/lib/datetime/temporal-core";

export type WorkdayTimelineItemType =
	| "shift"
	| "work-period"
	| "break"
	| "absence"
	| "pending-request"
	| "warning";

export type WorkdayTimelineSeverity = "info" | "warning" | "danger";

/**
 * Display copy is English with an optional translation key: the client translates a
 * keyed text and shows an unkeyed one (user content such as a category name) as is.
 */
export interface WorkdayTimelineLink {
	label: string;
	labelKey?: string;
	href: string;
}

interface WorkdayTimelineBaseItem {
	id: string;
	type: WorkdayTimelineItemType;
	title: string;
	titleKey?: string;
	subtitle?: string;
	subtitleKey?: string;
	subtitleParams?: Record<string, string | number>;
	startTime?: Date;
	endTime?: Date | null;
	startLabel?: string;
	endLabel?: string;
	badge?: string;
	badgeKey?: string;
	severity?: WorkdayTimelineSeverity;
	link?: WorkdayTimelineLink;
}

export interface WorkdayTimelineShiftItem extends WorkdayTimelineBaseItem {
	type: "shift";
	status: string;
}

export interface WorkdayTimelineWorkPeriodItem extends WorkdayTimelineBaseItem {
	type: "work-period";
	/** The work period the entry shows. */
	workPeriodId: string;
	isActive: boolean;
	durationMinutes: number | null;
	approvalStatus: "approved" | "pending" | "rejected";
	wasAutoAdjusted: boolean;
	autoAdjustmentReason: WorkPeriodAutoAdjustmentReason | null;
}

export interface WorkdayTimelineBreakItem extends WorkdayTimelineBaseItem {
	type: "break";
}

export interface WorkdayTimelineAbsenceItem extends WorkdayTimelineBaseItem {
	type: "absence";
	status: "pending" | "approved" | "rejected";
	color: string | null;
}

export interface WorkdayTimelinePendingRequestItem extends WorkdayTimelineBaseItem {
	type: "pending-request";
	/**
	 * Only absences: a pending time correction is signalled by its work period's "Pending edit
	 * request" warning instead (#2234), and earlier expense claims are not tied to a working day.
	 */
	sourceType: "absence";
	status: "pending" | "approved" | "rejected" | "cancelled";
}

export interface WorkdayTimelineWarningItem extends WorkdayTimelineBaseItem {
	type: "warning";
	severity: WorkdayTimelineSeverity;
}

export type WorkdayTimelineItem =
	| WorkdayTimelineShiftItem
	| WorkdayTimelineWorkPeriodItem
	| WorkdayTimelineBreakItem
	| WorkdayTimelineAbsenceItem
	| WorkdayTimelinePendingRequestItem
	| WorkdayTimelineWarningItem;

export interface SelectedWorkdayDate {
	dateKey: string;
	todayDateKey: string;
	previousDateKey: string;
	nextDateKey: string;
	label: string;
	startUtc: Instant;
	endUtc: Instant;
}

export interface WorkdayTimelineData {
	selectedDate: SelectedWorkdayDate;
	items: WorkdayTimelineItem[];
	dayWarnings: WorkdayTimelineWarningItem[];
	hasScheduledContext: boolean;
	hasRecordedActivity: boolean;
}

export type WorkdayTimelineResult =
	| { success: true; data: WorkdayTimelineData }
	| { success: false; selectedDate: SelectedWorkdayDate; error: string };
