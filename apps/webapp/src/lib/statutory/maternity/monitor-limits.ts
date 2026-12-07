/**
 * The maternity protection findings an org admin can only act on, and their detail in the review
 * inbox. The page words each by its MuSchG rule; restricted readers only ever see the neutral work
 * restriction (`work-restriction.ts`).
 */
import type { StatutoryFinding } from "../finding";
import { MATERNITY_WEEKLY_HOURS_MISSING_KIND } from "./contractual-hours";
import { MATERNITY_NIGHT_WORK_KIND } from "./night-work";
import { MATERNITY_WORK_BAN_KIND } from "./work-ban";
import {
	MATERNITY_14_DAY_HOURS_KIND,
	MATERNITY_DAILY_HOURS_KIND,
	MATERNITY_MONTHLY_AVERAGE_KIND,
	MATERNITY_REST_KIND,
} from "./working-time-limits";

const maternityLimits = [
	MATERNITY_WORK_BAN_KIND,
	MATERNITY_DAILY_HOURS_KIND,
	MATERNITY_14_DAY_HOURS_KIND,
	MATERNITY_REST_KIND,
	MATERNITY_NIGHT_WORK_KIND,
	MATERNITY_MONTHLY_AVERAGE_KIND,
	MATERNITY_WEEKLY_HOURS_MISSING_KIND,
] as const;
export type MaternityLimit = (typeof maternityLimits)[number];

export interface MaternityLimitDetail {
	readonly type: "maternity_limit";
	readonly limit: MaternityLimit;
}

/** Null for a rule the page has no text for: the domain is then unpresented. */
export function maternityLimitDetail(finding: StatutoryFinding): MaternityLimitDetail | null {
	const limit = maternityLimits.find((kind) => kind === finding.kind);
	return limit ? { type: "maternity_limit", limit } : null;
}
