/**
 * Maternity protection at clock-out (#2115, #2117). Runs after the closure has committed and never
 * blocks recording: work in a work-ban period, or past a § 4 limit in a limits period, is recorded
 * like any other, and the clock-out answers with a neutral warning per limit. The employee at
 * clock-out is a restricted reader (spec #2058): a warning says only that the work conflicts with a
 * work restriction, and the operative limit.
 *
 * The § 4 limits judge recorded work alone: the days of the work just closed, the 14 days up to each
 * of them, and the rest before it. Nothing is written: the org admin finds the recorded work in the
 * Maternity protection review domain (`maternity-contributor.ts` judges it as non-blocking findings).
 */
import { employeeIntervalOf } from "../employee-time";
import { plainDateAt } from "@/lib/datetime/temporal-core";
import type { Instant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";
import { type EmployeeTime, loadEmployeeTime } from "@/lib/engagement/engagement-stints";
import type { WorkRestrictionLimit } from "@/lib/scheduling/compliance/types";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { StatutoryFinding } from "../finding";
import { loadYouthShifts, loadYouthWork } from "../youth/youth-facts";
import { completedYouthInterval, withPlannedShifts } from "../youth/youth-intervals";
import { loadActiveProtection } from "./protection-records";
import { withoutBoundValues } from "./value-free-failure";
import { workBanFindingsOf } from "./work-ban";
import { operativeLimitOf } from "./work-restriction";
import { loadWorkingTimeBaselines, workingTimeRange } from "./working-time-facts";
import { type LimitsPeriod, workingTimeFindingsOf } from "./working-time-limits";

/** The neutral clock-out message of an operative limit. */
export function workRestrictionMessage(
	restriction: WorkRestrictionLimit,
	limitMinutes: number,
): string {
	const hours = limitMinutes / 60;
	const limit: Record<WorkRestrictionLimit, string> = {
		no_work: "no work may be planned in this period",
		max_daily_hours: `at most ${hours} hours on a day`,
		max_14_day_hours: `at most ${hours} hours in 14 consecutive days`,
		min_rest: `at least ${hours} hours of uninterrupted rest`,
	};
	return `This work conflicts with a work restriction: ${limit[restriction]}.`;
}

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
	// Periods are days of the organization's calendar, like the shifts they judge.
	const timezone = await loadOrganizationTimezone(db, input.organizationId);
	const from = plainDateAt(input.work.start, timezone);
	const until = plainDateAt(input.work.end, timezone).add({ days: 1 });
	const judged = { start: from.toString(), endExclusive: until.toString() };
	const protection = (
		await loadActiveProtection(db, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			// The days before too: rest after work on a period's last day is owed into them.
			range: { from: from.subtract({ days: 2 }).toString(), until: judged.endExclusive },
		})
	).get(input.employeeId);
	if (!protection) return [];

	// External Contractor time is no employee's (#2010): only the work's employee part is judged.
	const employeeTime = await loadEmployeeTime(db, input.organizationId, [input.employeeId]);
	const interval = employeeIntervalOf(employeeTime, input.employeeId, input.work);
	if (!interval) return [];
	const scope = {
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		timezone,
		judged,
	};
	const subjectKey = `work:${input.workPeriodId}`;
	const findings: StatutoryFinding[] = [
		...workBanFindingsOf({
			...scope,
			bans: protection.bans,
			intervals: [{ subjectKey, ...interval, planned: false }],
		}),
	];
	if (protection.limits.length > 0) {
		findings.push(
			...(await brokenLimits(db, { ...scope, employeeTime, periods: protection.limits })).filter(
				(finding) => finding.subjectKey === subjectKey,
			),
		);
	}

	const warnings = new Map<WorkRestrictionLimit, ComplianceWarning>();
	for (const finding of findings) {
		const restriction = operativeLimitOf(finding);
		const limitValue = finding.summary.limit?.value ?? 0;
		if (warnings.has(restriction)) continue;
		warnings.set(restriction, {
			type: "work_restriction",
			restriction,
			message: workRestrictionMessage(restriction, limitValue),
			// The work itself, which she knows; the minutes inside a period would tell its edge.
			actualValue: Math.round(
				(input.work.end.epochMilliseconds - input.work.start.epochMilliseconds) / 60_000,
			),
			limitValue,
			severity: "violation",
		});
	}
	return [...warnings.values()];
}

/** The § 4 findings on the employee's recorded work of the judged days. */
async function brokenLimits(
	db: Pick<DatabaseClient, "select">,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly timezone: string;
		readonly judged: { readonly start: string; readonly endExclusive: string };
		readonly employeeTime: EmployeeTime;
		readonly periods: readonly LimitsPeriod[];
	},
): Promise<StatutoryFinding[]> {
	const { employeeTime, ...scope } = input;
	const employees = {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		// What was recorded after the work's days does not bear on it.
		from: workingTimeRange(input.judged).from,
		until: input.judged.endExclusive,
	};
	const work = await loadYouthWork(db, {
		...employees,
		timezone: input.timezone,
		select: "overlapping",
		employeeTime,
	});
	// Only to tell the pieces of one shift from two days' work.
	const shifts = await loadYouthShifts(db, {
		...employees,
		organizationTimezone: input.timezone,
		employeeTime,
	});
	const baselines = await loadWorkingTimeBaselines(db, employees);
	return workingTimeFindingsOf({
		...scope,
		birthday: baselines.birthdayOf(input.employeeId),
		limitsOn: baselines.limitsOn,
		intervals: withPlannedShifts(
			(work.get(input.employeeId) ?? []).flatMap((record) =>
				record.end ? [completedYouthInterval({ ...record, end: record.end })] : [],
			),
			shifts,
		),
	});
}
