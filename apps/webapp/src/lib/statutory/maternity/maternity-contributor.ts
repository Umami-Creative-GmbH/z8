/**
 * Maternity protection in Scheduling and Staffing (#2115, spec #2058). Every employee with an
 * active work-ban period is judged, whatever her employment profile, ArbZG scope or work policy,
 * and whatever the organization's statutory preferences: entering a protection record is the
 * organization's decision to protect her, so there is no opt-out and no publish-block preference.
 *
 * The work judged is the employee time of her planned shifts (draft and published), Staffing's
 * proposals and her completed recorded work (`work-ban.ts`). External Contractor time is no
 * employee's and is not judged (#2010). Findings carry the MuSchG detail; the scheduling seam
 * projects them as neutral work restrictions for every reader (`work-restriction.ts`).
 *
 * Later rules of #2058 (§ 4 limits, § 5 night work, § 6 Sundays and holidays, willingness on
 * waivable bans) extend this contributor: they read their records through `protection-records.ts`
 * and add findings beside the work-ban ones, each with its operative limit in `work-restriction.ts`.
 */
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { loadEmployeeTime } from "@/lib/engagement/engagement-stints";
import { shiftInterval } from "@/lib/scheduling/shift-occasion";
import { employeeProposedShifts } from "../employee-time";
import type { StatutoryFinding } from "../finding";
import type {
	StatutoryScheduleContext,
	StatutoryScheduleContributor,
} from "../scheduling/contributor";
import { proposedShiftSubjectKey } from "../youth/jarbschg-contributor";
import { loadYouthShifts, loadYouthWork } from "../youth/youth-facts";
import { loadActiveWorkBans } from "./protection-records";
import { withoutBoundValues } from "./value-free-failure";
import { type WorkBanInterval, workBanFindingsOf } from "./work-ban";

async function evaluate(context: StatutoryScheduleContext): Promise<StatutoryFinding[]> {
	// The day before the window too: a night shift from it runs into the window's first day.
	const range = {
		from: parsePlainDate(context.window.start).subtract({ days: 1 }).toString(),
		until: context.window.endExclusive,
	};
	// Whatever their dates: recorded work touching the window may reach a period far from it.
	const bans = await loadActiveWorkBans(context.db, {
		organizationId: context.organizationId,
		employeeIds: context.employeeIds,
	});
	const protectedEmployees = [...bans.keys()];
	if (protectedEmployees.length === 0) return [];

	const employeeTime = await loadEmployeeTime(
		context.db,
		context.organizationId,
		protectedEmployees,
	);
	const shifts = await loadYouthShifts(context.db, {
		organizationId: context.organizationId,
		organizationTimezone: context.timezone,
		employeeIds: protectedEmployees,
		...range,
		excludeShiftId: context.replacesShiftId,
		excludeShiftIds: context.excludedShiftIds,
		employeeTime,
	});
	const work = await loadYouthWork(context.db, {
		organizationId: context.organizationId,
		employeeIds: protectedEmployees,
		timezone: context.timezone,
		...range,
		// However long ago it started: clock-out warns about its part inside a period too.
		select: "overlapping",
		employeeTime,
	});
	const proposals = employeeProposedShifts(
		employeeTime,
		context.proposedShifts.filter((proposal) => bans.has(proposal.employeeId)),
		context.timezone,
	);

	const findings: StatutoryFinding[] = [];
	for (const employeeId of protectedEmployees) {
		const intervals: WorkBanInterval[] = [
			...shifts
				.filter((shift) => shift.employeeId === employeeId)
				.map((shift) => ({
					subjectKey: `shift:${shift.id}`,
					start: shift.start,
					end: shift.end,
					planned: true,
				})),
			...proposals
				.filter((proposal) => proposal.employeeId === employeeId)
				.map((proposal) => ({
					subjectKey: proposedShiftSubjectKey(proposal),
					...shiftInterval(
						{
							date: parsePlainDate(proposal.date),
							startTime: proposal.startTime,
							endTime: proposal.endTime,
						},
						context.timezone,
					),
					planned: true,
				})),
			// Completed work only: a running clock-in is judged when it clocks out.
			...(work.get(employeeId) ?? []).flatMap((record) =>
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
		findings.push(
			...workBanFindingsOf({
				organizationId: context.organizationId,
				employeeId,
				timezone: context.timezone,
				bans: bans.get(employeeId) ?? [],
				intervals,
				judged: context.window,
			}),
		);
	}
	return findings;
}

export const maternityScheduleContributor: StatutoryScheduleContributor = {
	domain: "maternity_protection",
	// Whole: what is read after the records is read for protected employees only.
	evaluate: (context) =>
		withoutBoundValues("maternityScheduleContributor", () => evaluate(context)),
};
