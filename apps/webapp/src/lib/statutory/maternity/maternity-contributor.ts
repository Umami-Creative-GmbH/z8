/**
 * Maternity protection in Scheduling and Staffing (#2115, #2117, spec #2058). Every employee with
 * an active protection record is judged, whatever her employment profile, ArbZG scope or work
 * policy, and whatever the organization's statutory preferences: entering a protection record is the
 * organization's decision to protect her, so there is no opt-out and no publish-block preference.
 *
 * Work-ban periods (`work-ban.ts`) judge the employee time of her planned shifts (draft and
 * published), Staffing's proposals and her completed recorded work, each by itself. Limits periods
 * (`working-time-limits.ts`, `night-work.ts`) judge them together: recorded work, open clock-ins and the planned shifts
 * not yet worked, each counted once (`workIntervalsOf`, as for youth limits, which a minor's work is
 * held to independently). External Contractor time is no employee's and is not judged (#2010).
 * For the publish block's guards, drafts other than those going live are left out: they may never be
 * published, and each is judged when it is, but not the work recorded in their time, which belongs to
 * them for every reader. Planners' findings consider every draft.
 * Findings carry the MuSchG detail; the scheduling seam projects them as neutral work restrictions
 * for every reader (`work-restriction.ts`).
 *
 * The monthly average (#2118) is judged with them from the contractual hours of the effective terms
 * (`contractual-hours.ts`) and only warns. Missing contractual hours are no finding here: the planner
 * would read a gap in the contract; the review domain asks for them.
 *
 * Night work (§ 5, #2119, `night-work.ts`) is judged on the same work, shift by shift; a current
 * acknowledgement lifts its evening findings (`evening-exception.ts`). Sunday and public-holiday work
 * (§ 6, #2120, `sunday-holiday-work.ts`) likewise, by the public holidays assigned to her; its
 * acknowledgement lifts it while the week has a substitute day (`sunday-holiday-exception.ts`). An
 * authority's authorization (§ 29 Abs. 3, #2121, `authorization.ts`) lifts findings on overtime and night work.
 */
import { parsePlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import { loadEmployeeTime } from "@/lib/engagement/engagement-stints";
import { shiftInterval } from "@/lib/scheduling/shift-occasion";
import { employeeProposedShifts } from "../employee-time";
import type { StatutoryFinding } from "../finding";
import { loadPublicHolidayDateKeys } from "../holiday-days";
import type {
	StatutoryScheduleContext,
	StatutoryScheduleContributor,
} from "../scheduling/contributor";
import { proposedShiftSubjectKey } from "../youth/jarbschg-contributor";
import { loadYouthShifts, loadYouthWork } from "../youth/youth-facts";
import { workIntervalsOf } from "../youth/youth-intervals";
import { loadContractualWeeklyMinutes } from "./contractual-hours";
import { loadActiveAuthorizations } from "./authorization-records";
import { withEveningExceptions } from "./evening-exception";
import { nightWorkFindingsOf } from "./night-work";
import { loadActiveProtection } from "./protection-records";
import { withSundayHolidayExceptions } from "./sunday-holiday-exception";
import { type SundayHolidayWork, sundayHolidayWorkOf } from "./sunday-holiday-work";
import { withoutBoundValues } from "./value-free-failure";
import { withoutUncountedPlans } from "./work-spans";
import { type WorkBanInterval, workBanFindingsOf } from "./work-ban";
import {
	loadWorkingTimeBaselines,
	monthlyAverageRange,
	workingTimeRange,
} from "./working-time-facts";
import { workingTimeFindingsOf } from "./working-time-limits";

async function evaluate(context: StatutoryScheduleContext): Promise<StatutoryFinding[]> {
	// Whatever their dates: recorded work touching the window may reach a period far from it.
	const protection = await loadActiveProtection(context.db, {
		organizationId: context.organizationId,
		employeeIds: context.employeeIds,
	});
	const protectedEmployees = [...protection.keys()];
	if (protectedEmployees.length === 0) return [];

	const limitsRange = workingTimeRange(context.window);
	const limitedEmployees = protectedEmployees.filter((employeeId) =>
		protection
			.get(employeeId)
			?.limits.some(
				(period) => period.startsOn < limitsRange.until && period.endsOn >= limitsRange.from,
			),
	);
	const range =
		limitedEmployees.length > 0
			? limitsRange
			: {
					// The day before the window too: a night shift from it runs into the window's first day.
					from: parsePlainDate(context.window.start).subtract({ days: 1 }).toString(),
					until: context.window.endExclusive,
				};

	const employeeTime = await loadEmployeeTime(
		context.db,
		context.organizationId,
		protectedEmployees,
	);
	const shiftsOf = {
		organizationId: context.organizationId,
		organizationTimezone: context.timezone,
		employeeIds: protectedEmployees,
		...range,
		excludeShiftId: context.replacesShiftId,
		employeeTime,
	};
	const shifts = await loadYouthShifts(context.db, {
		...shiftsOf,
		excludeShiftIds: context.excludedShiftIds,
		onlyDrafts: context.draftsGoingLive,
	});
	// The drafts that do not count too: work recorded in their time keeps its subject.
	const shiftsWorkedIn = await loadYouthShifts(context.db, shiftsOf);
	const work = await loadYouthWork(context.db, {
		organizationId: context.organizationId,
		employeeIds: protectedEmployees,
		timezone: context.timezone,
		...range,
		// However long ago it started: clock-out warns about its part inside a period too.
		select: "overlapping",
		employeeTime,
	});
	const baselines = await loadWorkingTimeBaselines(context.db, {
		organizationId: context.organizationId,
		employeeIds: limitedEmployees,
		...range,
	});
	const weeklyMinutes = await loadContractualWeeklyMinutes(context.db, {
		organizationId: context.organizationId,
		employeeIds: limitedEmployees,
		timezone: context.timezone,
		...monthlyAverageRange(context.window),
	});
	const authorizations = await loadActiveAuthorizations(context.db, {
		organizationId: context.organizationId,
		employeeIds: limitedEmployees,
	});
	const holidays = await loadPublicHolidayDateKeys(context.db, {
		organizationId: context.organizationId,
		employeeIds: limitedEmployees,
		...range,
	});
	const proposals = employeeProposedShifts(
		employeeTime,
		context.proposedShifts.filter((proposal) => protection.has(proposal.employeeId)),
		context.timezone,
	).map((proposal) => {
		const date = parsePlainDate(proposal.date);
		return {
			employeeId: proposal.employeeId,
			date,
			subjectKey: proposedShiftSubjectKey(proposal),
			...shiftInterval(
				{ date, startTime: proposal.startTime, endTime: proposal.endTime },
				context.timezone,
			),
		};
	});

	const findings: StatutoryFinding[] = [];
	const sundayHolidayWork: SundayHolidayWork[] = [];
	for (const employeeId of protectedEmployees) {
		const scope = {
			organizationId: context.organizationId,
			employeeId,
			timezone: context.timezone,
			judged: context.window,
		};
		const { bans = [], limits = [] } = protection.get(employeeId) ?? {};
		const ownShifts = shifts.filter((shift) => shift.employeeId === employeeId);
		const ownWork = work.get(employeeId) ?? [];
		const ownProposals = proposals.filter((proposal) => proposal.employeeId === employeeId);

		const intervals: WorkBanInterval[] = [
			...ownShifts.map((shift) => ({
				subjectKey: `shift:${shift.id}`,
				start: shift.start,
				end: shift.end,
				planned: true,
			})),
			...ownProposals.map(({ subjectKey, start, end }) => ({
				subjectKey,
				start,
				end,
				planned: true,
			})),
			// Completed work only: a running clock-in is judged when it clocks out.
			...ownWork.flatMap((record) =>
				record.end
					? [
							{
								subjectKey: `work:${record.id}`,
								start: record.start,
								end: record.end,
								planned: false,
							},
						]
					: [],
			),
		];
		findings.push(...workBanFindingsOf({ ...scope, bans, intervals }));

		if (!limitedEmployees.includes(employeeId)) continue;
		const plannedMinutes = baselines.plannedMinutesOf(employeeId);
		const allWork = [
			...withoutUncountedPlans(
				workIntervalsOf({
					work: ownWork,
					shifts: shiftsWorkedIn.filter((shift) => shift.employeeId === employeeId),
					now: context.now,
					timezone: context.timezone,
					plannedMinutes,
					exact: true,
				}),
				{
					counted: new Set(ownShifts.map(({ id }) => `shift:${id}`)),
					now: context.now,
					workMinutes: (grossMinutes, start) =>
						plannedMinutes(grossMinutes, plainDateAt(start, context.timezone)),
				},
			),
			...ownProposals.map(({ subjectKey, date, start, end }) => ({
				ref: subjectKey,
				start,
				end,
				workMinutes: plannedMinutes(start.until(end).total({ unit: "minutes" }), date),
				recorded: false,
			})),
		];
		findings.push(
			...workingTimeFindingsOf({
				...scope,
				birthday: baselines.birthdayOf(employeeId),
				periods: limits,
				limitsOn: baselines.limitsOn,
				weeklyMinutesOn: weeklyMinutes(employeeId),
				intervals: allWork,
				authorizations: authorizations.get(employeeId),
			}),
			...nightWorkFindingsOf({
				...scope,
				periods: limits,
				hoursOn: baselines.nightHoursOn,
				intervals: allWork,
				authorizations: authorizations.get(employeeId),
			}),
		);
		sundayHolidayWork.push(
			...sundayHolidayWorkOf({
				...scope,
				periods: limits,
				holidays: holidays.get(employeeId) ?? new Set(),
				minRestOn: baselines.minRestOn,
				intervals: allWork,
			}),
		);
	}
	return [
		...(await withEveningExceptions(context.db, context, findings)),
		...(await withSundayHolidayExceptions(context.db, context.organizationId, sundayHolidayWork)),
	];
}

export const maternityScheduleContributor: StatutoryScheduleContributor = {
	domain: "maternity_protection",
	// Whole: what is read after the records is read for protected employees only.
	evaluate: (context) =>
		withoutBoundValues("maternityScheduleContributor", () => evaluate(context)),
};
