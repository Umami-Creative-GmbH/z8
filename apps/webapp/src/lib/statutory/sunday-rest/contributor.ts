import type { StatutoryScheduleContributor } from "../scheduling/contributor";
import { evaluateSundayRestFindings } from "./monitor";

/**
 * Adult ArbZG § 11 Sunday rest findings for Scheduling and Staffing (#2123): recorded work plus
 * draft and published shifts and proposals. The judged schedule is the roster: its future days
 * without work are free, later ones unknown. Advisory: never in the publish block's list.
 */
export const sundayRestScheduleContributor: StatutoryScheduleContributor = {
	domain: "sunday_holiday_rest",
	evaluate: (context) =>
		evaluateSundayRestFindings(context.db, {
			organizationId: context.organizationId,
			timezone: context.timezone,
			window: context.window,
			employeeIds: context.employeeIds,
			shiftStatuses: ["draft", "published"],
			coveredFuture: context.window,
			proposedShifts: context.proposedShifts,
			replacesShiftId: context.replacesShiftId,
			excludedShiftIds: context.excludedShiftIds,
			preferences: context.preferences,
			now: context.now,
		}),
};
