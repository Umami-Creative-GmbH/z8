/**
 * Maternity protection at clock-out (#2115). Runs after the closure has committed and never blocks
 * recording: work in a work-ban period is recorded like any other, and the clock-out answers with
 * a neutral warning. The employee at clock-out is a restricted reader (spec #2058): the warning
 * says only that the work conflicts with a work restriction, and the operative limit.
 *
 * Nothing is written: the org admin finds the recorded work in the Maternity protection review
 * domain (`maternity-contributor.ts` judges completed work as non-blocking findings).
 */
import { employeeIntervalOf } from "../employee-time";
import { plainDateAt } from "@/lib/datetime/temporal-core";
import type { Instant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";
import { loadEmployeeTime } from "@/lib/engagement/engagement-stints";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { loadActiveWorkBans } from "./protection-records";
import { withoutBoundValues } from "./value-free-failure";
import { workBanFindingsOf } from "./work-ban";

/** The neutral clock-out warning of work in a work-ban period. */
export const WORK_RESTRICTION_NO_WORK_MESSAGE =
	"This work conflicts with a work restriction: no work may be planned in this period.";

interface ClockOutWork {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly workPeriodId: string;
	readonly work: { readonly start: Instant; readonly end: Instant };
}

export async function workRestrictionWarningsAfterClockOut(
	db: Pick<DatabaseClient, "select">,
	input: ClockOutWork,
): Promise<ComplianceWarning[]> {
	// Whole: what is read after the records is read for protected employees only.
	return withoutBoundValues("workRestrictionWarningsAfterClockOut", () => judge(db, input));
}

async function judge(
	db: Pick<DatabaseClient, "select">,
	input: ClockOutWork,
): Promise<ComplianceWarning[]> {
	// Work-ban periods are days of the organization's calendar, like the shifts they judge.
	const timezone = await loadOrganizationTimezone(db, input.organizationId);
	const from = plainDateAt(input.work.start, timezone);
	const until = plainDateAt(input.work.end, timezone).add({ days: 1 });
	const bans = (
		await loadActiveWorkBans(db, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			range: { from: from.toString(), until: until.toString() },
		})
	).get(input.employeeId);
	if (!bans?.length) return [];

	// External Contractor time is no employee's (#2010): only the work's employee part is judged.
	const employeeTime = await loadEmployeeTime(db, input.organizationId, [input.employeeId]);
	const interval = employeeIntervalOf(employeeTime, input.employeeId, input.work);
	if (!interval) return [];
	const [finding] = workBanFindingsOf({
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		timezone,
		bans,
		intervals: [{ subjectKey: `work:${input.workPeriodId}`, ...interval, planned: false }],
		judged: { start: from.toString(), endExclusive: until.toString() },
	});
	if (!finding) return [];
	return [
		{
			type: "work_restriction",
			message: WORK_RESTRICTION_NO_WORK_MESSAGE,
			// The work itself, which she knows; the minutes inside the period would tell its edge.
			actualValue: Math.round(
				(input.work.end.epochMilliseconds - input.work.start.epochMilliseconds) / 60_000,
			),
			limitValue: 0,
			severity: "violation",
		},
	];
}
