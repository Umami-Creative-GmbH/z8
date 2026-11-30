/**
 * Maternity protection at clock-out (#2115, #2117). Runs after the closure has committed and never
 * blocks recording: work in a work-ban period, or past a § 4 to § 6 limit in a limits period, is recorded
 * like any other, and the clock-out answers with a neutral warning per limit. The employee at
 * clock-out is a restricted reader (spec #2058): a warning says only that the work conflicts with a
 * work restriction, and the operative limit.
 *
 * Judged is the whole working day the closed work belongs to, not only its last part: a break closes
 * the parts before it without telling anyone, and break enforcement divides the closed work. The § 4
 * limits judge recorded work alone: the days of the working day, the 14 days up to each of them, the
 * calendar month up to them (#2118), and the rest before it. Whether a Sunday or holiday exception covers
 * the work (#2120) depends on its week's substitute day, so on published shifts still ahead too. Nothing is written: the org admin finds
 * the recorded work in the Maternity protection review domain (`maternity-contributor.ts` judges it as
 * non-blocking findings).
 */
import { type Instant, parsePlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";
import { type EmployeeTime, loadEmployeeTime } from "@/lib/engagement/engagement-stints";
import type { WorkRestrictionLimit } from "@/lib/scheduling/compliance/types";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { StatutoryFinding } from "../finding";
import { loadPublicHolidayDateKeys } from "../holiday-days";
import { loadYouthShifts, loadYouthWork } from "../youth/youth-facts";
import {
	completedYouthInterval,
	withPlannedShifts,
	workIntervalsOf,
} from "../youth/youth-intervals";
import { loadContractualWeeklyMinutes } from "./contractual-hours";
import { loadActiveAuthorizations } from "./authorization-records";
import { withEveningExceptions } from "./evening-exception";
import { nightWorkFindingsOf } from "./night-work";
import { loadActiveProtection } from "./protection-records";
import { withSundayHolidayExceptions } from "./sunday-holiday-exception";
import { sundayHolidayWorkOf } from "./sunday-holiday-work";
import { withoutUncountedPlans } from "./work-spans";
import { withoutBoundValues } from "./value-free-failure";
import { workBanFindingsOf } from "./work-ban";
import { isLiftedWorkRestriction, operativeLimitOf } from "./work-restriction";
import {
	loadWorkingTimeBaselines,
	monthlyAverageRange,
	workingTimeRange,
} from "./working-time-facts";
import {
	MATERNITY_MONTHLY_AVERAGE_KIND,
	shiftRefOf,
	workingTimeFindingsOf,
	workOfWorkingDays,
} from "./working-time-limits";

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
		no_evening_work: "no work after 20:00",
		no_night_work: "no work between 22:00 and 06:00",
		no_sunday_holiday_work: "no work on Sundays and public holidays",
		monthly_average: "no more than the contractual weekly hours on monthly average",
	};
	return `This work conflicts with a work restriction: ${limit[restriction]}.`;
}

interface ClockOutWork {
	readonly organizationId: string;
	readonly employeeId: string;
	/** The closed work: one period, or those break enforcement divided it into. */
	readonly workPeriodIds: readonly string[];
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
	const closedOn = { start: from.toString(), endExclusive: until.toString() };
	const evaluated = workingTimeRange(closedOn);
	// Whatever their dates, as the review: an authorization must cover all protected work of the 14 days or
	// the month, also under another limits period (#2121).
	const protection = (
		await loadActiveProtection(db, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
		})
	).get(input.employeeId);
	if (!protection) return [];
	const { bans, limits } = protection;
	// The days before too: rest after work on a period's last day is owed into them. And the weeks whose
	// substitute day the work may take, which are among them.
	const isNear = (period: { readonly startsOn: string; readonly endsOn: string }) =>
		period.startsOn < evaluated.until && period.endsOn >= evaluated.from;
	if (![...bans, ...limits].some(isNear)) return [];

	// External Contractor time is no employee's (#2010): only the employee part of work is judged.
	const employeeTime = await loadEmployeeTime(db, input.organizationId, [input.employeeId]);
	const employees = {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		// What was recorded after the work's days does not bear on it.
		from: evaluated.from,
		until: closedOn.endExclusive,
	};
	const work = await loadYouthWork(db, {
		...employees,
		timezone,
		select: "overlapping",
		employeeTime,
	});
	// Only to tell the pieces of one shift from two days' work.
	const shifts = await loadYouthShifts(db, {
		...employees,
		organizationTimezone: timezone,
		employeeTime,
	});
	const baselines = await loadWorkingTimeBaselines(db, {
		...employees,
		until: weekAround(closedOn.endExclusive).until,
	});
	const intervals = withPlannedShifts(
		(work.get(input.employeeId) ?? []).flatMap((record) =>
			record.end ? [completedYouthInterval({ ...record, end: record.end })] : [],
		),
		shifts,
	);
	const closed = new Set(input.workPeriodIds.map((id) => `work:${id}`));
	// A breach may lie on a part of the working day closed by a break, which told nobody.
	const workingDay = workOfWorkingDays({
		refs: closed,
		intervals,
		timezone,
		limitsOn: baselines.limitsOn,
	});
	const firstDay = workingDay[0]?.startDay;
	if (!firstDay) return [];
	const scope = {
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		timezone,
		judged: { start: firstDay, endExclusive: closedOn.endExclusive },
	};
	const weeklyMinutes = await loadContractualWeeklyMinutes(db, {
		organizationId: input.organizationId,
		employeeIds: limits.length > 0 ? [input.employeeId] : [],
		timezone,
		...monthlyAverageRange(scope.judged),
	});
	const refs = new Set(workingDay.map((piece) => piece.ref));
	// Night work is found on the shift it belongs to.
	const shiftRefs = new Set(workingDay.map(shiftRefOf));
	const authorizations = (
		await loadActiveAuthorizations(db, {
			organizationId: input.organizationId,
			employeeIds: limits.length > 0 ? [input.employeeId] : [],
		})
	).get(input.employeeId);
	const findings: StatutoryFinding[] = [
		...workBanFindingsOf({
			...scope,
			bans,
			intervals: workingDay.map(({ ref, start, end }) => ({
				subjectKey: ref,
				start,
				end,
				planned: false,
			})),
		}),
		...workingTimeFindingsOf({
			...scope,
			periods: limits,
			birthday: baselines.birthdayOf(input.employeeId),
			limitsOn: baselines.limitsOn,
			weeklyMinutesOn: weeklyMinutes(input.employeeId),
			intervals,
			authorizations,
		}).filter(
			// The month is found on no piece of work; it is judged for the working day's days.
			(finding) => finding.kind === MATERNITY_MONTHLY_AVERAGE_KIND || refs.has(finding.subjectKey),
		),
		...nightWorkFindingsOf({
			...scope,
			periods: limits,
			hoursOn: baselines.nightHoursOn,
			intervals,
			authorizations,
		}).filter((finding) => shiftRefs.has(finding.subjectKey)),
	];
	const sundayHoliday = {
		...scope,
		periods: limits,
		holidays:
			(
				await loadPublicHolidayDateKeys(db, {
					organizationId: input.organizationId,
					employeeIds: limits.length > 0 ? [input.employeeId] : [],
					from: weekAround(firstDay).from,
					until: weekAround(closedOn.endExclusive).until,
				})
			).get(input.employeeId) ?? new Set<string>(),
		minRestOn: baselines.minRestOn,
		intervals,
	};
	const week =
		limits.length > 0
			? await loadWeekWork(db, {
					...input,
					timezone,
					from: weekAround(firstDay).from,
					until: weekAround(closedOn.endExclusive).until,
					employeeTime,
					workingDay: new Set(workingDay.map((piece) => piece.ref)),
				})
			: { work: [], withoutWorkingDay: [] };
	const isOwn = ({ finding }: { readonly finding: StatutoryFinding }) =>
		shiftRefs.has(finding.subjectKey);
	const sundayHolidayWork = sundayHolidayWorkOf({ ...sundayHoliday, weekWork: week.work }).filter(
		isOwn,
	);
	// Other work whose substitute day this work took, also planned work: the week had one without it.
	const ofWeek = { ...sundayHoliday, intervals: week.work };
	const uncoveredAnyway = new Set(
		sundayHolidayWorkOf({ ...ofWeek, weekWork: week.withoutWorkingDay }).flatMap(({ finding }) =>
			finding.exceptionUnavailable ? [finding.subjectKey] : [],
		),
	);
	const uncovered = sundayHolidayWorkOf(ofWeek)
		.filter(
			(found) =>
				!isOwn(found) &&
				found.finding.exceptionUnavailable &&
				!uncoveredAnyway.has(found.finding.subjectKey),
		)
		// Only where an exception is lost: what else is wrong with other work was told with it.
		.map((found) => ({ ...found, onlyThroughItsWeek: true }));
	// Work an exception or an authorization covers conflicts with nothing (#2119, #2120, #2121).
	const restricting = [
		...(await withEveningExceptions(
			db,
			{ organizationId: input.organizationId, timezone },
			findings,
		)),
		...(await withSundayHolidayExceptions(db, input.organizationId, [
			...sundayHolidayWork,
			...uncovered,
		])),
	].filter((finding) => !isLiftedWorkRestriction(finding));

	// The work itself, which she knows; the minutes inside a period would tell its edge.
	const actualValue = workingDay.reduce(
		(total, piece) => (closed.has(piece.ref) ? total + piece.workMinutes : total),
		0,
	);
	const warnings = new Map<WorkRestrictionLimit, ComplianceWarning>();
	for (const finding of restricting) {
		const restriction = operativeLimitOf(finding);
		// The month's limit is a name alone, never the contractual hours.
		const limitValue = restriction === "monthly_average" ? 0 : (finding.summary.limit?.value ?? 0);
		if (warnings.has(restriction)) continue;
		warnings.set(restriction, {
			type: "work_restriction",
			restriction,
			message: workRestrictionMessage(restriction, limitValue),
			actualValue,
			limitValue,
			severity: restriction === "monthly_average" ? "warning" : "violation",
		});
	}
	return [...warnings.values()];
}

/** The days whose work decides the substitute day of a day's week, and a day more on either side. */
function weekAround(date: string): { readonly from: string; readonly until: string } {
	const day = parsePlainDate(date);
	const monday = day.subtract({ days: day.dayOfWeek - 1 });
	return {
		from: monday.subtract({ days: 2 }).toString(),
		until: monday.add({ days: 9 }).toString(),
	};
}

/**
 * All work of the days: recorded, also later than the closed work, and published shifts still ahead. And
 * the same without the work of the working day, but with the published shifts it was planned in: what
 * was planned took a day before it was worked.
 */
async function loadWeekWork(
	db: Pick<DatabaseClient, "select">,
	input: ClockOutWork & {
		readonly timezone: string;
		readonly from: string;
		readonly until: string;
		readonly employeeTime: EmployeeTime;
		/** The refs of the working day's work. */
		readonly workingDay: ReadonlySet<string>;
	},
) {
	const days = {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		from: input.from,
		until: input.until,
		employeeTime: input.employeeTime,
	};
	const work = await loadYouthWork(db, {
		...days,
		timezone: input.timezone,
		select: "overlapping",
	});
	const dayShifts = { ...days, organizationTimezone: input.timezone };
	// Work recorded in a draft's time belongs to it, as everywhere; what may never be published takes no
	// substitute day.
	const shifts = await loadYouthShifts(db, dayShifts);
	const published = new Set(
		(await loadYouthShifts(db, { ...dayShifts, onlyDrafts: [] })).map(({ id }) => `shift:${id}`),
	);
	const intervals = workIntervalsOf({
		work: work.get(input.employeeId) ?? [],
		shifts,
		now: input.work.end,
		timezone: input.timezone,
		// Only where the work lies counts.
		plannedMinutes: (grossMinutes) => grossMinutes,
		exact: true,
	});
	const all = withoutUncountedPlans(intervals, {
		counted: published,
		now: input.work.end,
		workMinutes: (grossMinutes) => grossMinutes,
	});
	return {
		work: all,
		withoutWorkingDay: all.flatMap((piece) => {
			if (!input.workingDay.has(piece.ref)) return [piece];
			const planned = piece.plannedShift;
			return planned && published.has(planned.ref)
				? [{ ...piece, ...planned, plannedShift: undefined, recorded: false }]
				: [];
		}),
	};
}
