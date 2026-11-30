import type { StatutoryScheduleContributor } from "../scheduling/contributor";
import { evaluateOnCallFindings } from "./monitor";

/**
 * § 12 TzBfG on-call findings for Scheduling and Staffing (#1992). The notice of terms with no
 * on-call frame recorded is left out: it judges the terms, not a shift, and belongs to the on-call
 * review (#2133), not to every publish of the planner.
 */
export const onCallScheduleContributor: StatutoryScheduleContributor = {
	domain: "on_call",
	evaluate: (context) =>
		evaluateOnCallFindings(context.db, {
			organizationId: context.organizationId,
			timezone: context.timezone,
			window: context.window,
			employeeIds: context.employeeIds,
			proposedShifts: context.proposedShifts,
			replacesShiftId: context.replacesShiftId,
			omitTermsNotices: true,
			preferences: context.preferences,
			now: context.now,
		}),
};
