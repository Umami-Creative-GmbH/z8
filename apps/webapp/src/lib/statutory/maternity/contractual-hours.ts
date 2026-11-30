/**
 * The contractual weekly hours the monthly average of maternity protection is judged by (§ 4 Abs. 1
 * Satz 4 MuSchG, #2118), from the effective terms on each day: the weekly contract hours they set or
 * inherit (Primary Team, organization), for on-call terms the agreed weekly hours. A work policy's
 * schedule is no contract, and no hours are assumed: an on-call agreement without weekly hours, and
 * 0 hours, are none. External Contractor days are no employment (#2010).
 *
 * Where they are missing the month is not judged, and org admins get a review item in the Maternity
 * protection domain. It judges the terms, not planned work, so Scheduling never reports it: it has no
 * operative limit, and `work-restriction.ts` refuses to project it.
 */
import {
	loadEffectiveContractsBatch,
	type ReadOnlyContractDb,
} from "@/lib/contracts/resolve-contract";
import type { EffectiveContractOnDay } from "@/lib/contracts/types";
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import { loadActiveProtection } from "./protection-records";
import { withoutBoundValues } from "./value-free-failure";
import { MATERNITY_MONTHLY_AVERAGE_REFERENCE, type WeeklyMinutesOn } from "./working-time-limits";

export const MATERNITY_WEEKLY_HOURS_MISSING_KIND = "muschg_weekly_hours_missing";

function weeklyMinutesOf(contract: EffectiveContractOnDay): number | null | undefined {
	if (!contract.isEmployedOnDay || contract.engagementKind === "contractor") return undefined;
	const minutes = contract.onCallTerms
		? contract.onCallTerms.weeklyMinutes
		: contract.weeklyContractMinutes;
	// No weekly hours are no contractual average, not one of zero.
	return minutes || null;
}

const firstOfMonth = (day: PlainDate) => day.with({ day: 1 });

/** The whole calendar months touched by the days `[from, until)`, as days. */
function daysOfMonths(from: string, until: string): string[] {
	const end = firstOfMonth(parsePlainDate(until).subtract({ days: 1 })).add({ months: 1 });
	const days: string[] = [];
	for (let day = firstOfMonth(parsePlainDate(from)); day.until(end).sign > 0;) {
		days.push(day.toString());
		day = day.add({ days: 1 });
	}
	return days;
}

/** Per employee, the contractual weekly minutes on the days of the months `[from, until)` touches. */
export async function loadContractualWeeklyMinutes(
	db: ReadOnlyContractDb,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		/** The organization's calendar zone: months and terms are local to it. */
		readonly timezone: string;
		readonly from: string;
		readonly until: string;
	},
): Promise<(employeeId: string) => WeeklyMinutesOn> {
	if (input.employeeIds.length === 0) return () => () => undefined;
	const contracts = await loadEffectiveContractsBatch(db, {
		organizationId: input.organizationId,
		employeeIds: input.employeeIds,
		dates: daysOfMonths(input.from, input.until),
		timezoneOverride: input.timezone,
		organizationTimezone: input.timezone,
	});
	return (employeeId) => {
		const byDay = contracts.get(employeeId);
		return (day) => {
			const contract = byDay?.get(day);
			return contract && weeklyMinutesOf(contract);
		};
	};
}

/**
 * One review item per employee with a limits period in the window whose effective terms have no
 * contractual weekly hours on a day of a month the period touches there. For org admins only.
 */
export async function missingWeeklyHoursReviews(
	db: ReadOnlyContractDb,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		readonly timezone: string;
		/** Organization-local days, `[start, endExclusive)`. */
		readonly window: { readonly start: string; readonly endExclusive: string };
	},
): Promise<StatutoryFinding[]> {
	// Whole: what is read after the records is read for protected employees only.
	return withoutBoundValues("missingWeeklyHoursReviews", async () => {
		const { start, endExclusive } = input.window;
		const protection = await loadActiveProtection(db, {
			organizationId: input.organizationId,
			employeeIds: input.employeeIds,
			range: { from: start, until: endExclusive },
		});
		const limited = [...protection].flatMap(([employeeId, { limits }]) =>
			limits.length > 0 ? [{ employeeId, limits }] : [],
		);
		const weeklyMinutes = await loadContractualWeeklyMinutes(db, {
			...input,
			employeeIds: limited.map(({ employeeId }) => employeeId),
			from: start,
			until: endExclusive,
		});
		const lastDay = parsePlainDate(endExclusive).subtract({ days: 1 }).toString();
		return limited.flatMap(({ employeeId, limits }): StatutoryFinding[] => {
			const weeklyMinutesOn = weeklyMinutes(employeeId);
			const months = new Set(
				limits.flatMap(({ startsOn, endsOn }) =>
					daysOfMonths(
						startsOn > start ? startsOn : start,
						parsePlainDate(endsOn < lastDay ? endsOn : lastDay)
							.add({ days: 1 })
							.toString(),
					),
				),
			);
			const missing = [...months].filter((day) => weeklyMinutesOn(day) === null).sort();
			const first = missing[0];
			const last = missing.at(-1);
			if (!first || !last) return [];
			const kind = MATERNITY_WEEKLY_HOURS_MISSING_KIND;
			const subjectKey = "terms";
			return [
				{
					id: statutoryFindingId(kind, employeeId, subjectKey),
					organizationId: input.organizationId,
					employeeId,
					domain: "maternity_protection",
					kind,
					severity: "warning",
					subjectKey,
					periodStart: first,
					periodEnd: parsePlainDate(last).add({ days: 1 }).toString(),
					legalReference: MATERNITY_MONTHLY_AVERAGE_REFERENCE,
					summary: {},
					adminDetail: null,
					inputFingerprint: statutoryInputFingerprint({ kind, employeeId, first, last }),
					acknowledgementKind: null,
					blocksPublication: false,
				},
			];
		});
	});
}
