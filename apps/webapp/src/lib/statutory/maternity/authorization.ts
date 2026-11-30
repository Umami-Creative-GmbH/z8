/**
 * An authority's authorization (#2121, spec #2058) for overtime past § 4 Abs. 1 MuSchG or night work from
 * 22:00 to 06:00 (§ 29 Abs. 3). Pure: whether the recorded ones cover work. An org admin records them
 * (`authorization-records.ts`); they apply to whatever work lies in their validity, so nothing is
 * acknowledged shift by shift.
 *
 * An authorization covers only work whole within its validity: every protected local day the work
 * touches is in it, or in that of another for the same scope (a renewal). Days without protection need
 * none. Each scope covers its own limits alone: overtime the hours of a day, of 14 days and of the month
 * on average; night work the hours after 22:00, not the evening before, which has its own exception
 * (§ 28, `evening-exception.ts`). Neither covers the rest, a work ban, or Sundays and holidays.
 */
import type { StatutoryFindingAcknowledgement } from "../finding";
import { isDayWithin } from "./work-spans";

/** An active authorization; first and last day of its validity, `YYYY-MM-DD`, both inclusive. */
export interface MaternityAuthorization {
	readonly id: string;
	readonly coversOvertime: boolean;
	readonly coversNightWork: boolean;
	readonly validFrom: string;
	readonly validUntil: string;
	readonly recordedAt: Date;
	readonly recordedBy: string;
}

export type MaternityAuthorizationScope = "overtime" | "night_work";

/**
 * The state of work on `days` (the protected local days it touches) under the authorizations; undefined
 * when they do not cover all of them.
 */
export function authorizationOn(
	authorizations: readonly MaternityAuthorization[],
	scope: MaternityAuthorizationScope,
	days: Iterable<string>,
): StatutoryFindingAcknowledgement | undefined {
	const ofScope = authorizations.filter((candidate) =>
		scope === "overtime" ? candidate.coversOvertime : candidate.coversNightWork,
	);
	const covering = [...days].map((day) =>
		ofScope.find((candidate) => isDayWithin(day, candidate.validFrom, candidate.validUntil)),
	);
	const [first] = covering;
	if (!first || covering.some((found) => !found)) return undefined;
	return {
		status: "current",
		acknowledgedAt: first.recordedAt,
		acknowledgedBy: first.recordedBy,
		recordIds: [...new Set(covering.flatMap((found) => found?.id ?? []))].sort(),
	};
}
