/**
 * The neutral work-restriction projection of maternity protection findings (#2115, spec #2058).
 *
 * Only org admins read the MuSchG detail, in the Maternity protection review domain. Everyone else
 * (planners, scoped managers, workforce admins, the employee at clock-out) learns only that work
 * conflicts with a work restriction, and the operative limit. The projection carries no law name,
 * § reference, rule ID, record kind, reason, record ID, admin detail or fingerprint: its kind is
 * `work_restriction`, its ID names the operative limit and the shift or work it judges.
 *
 * Every Scheduling surface (banner, publish dialog and refusal, Staffing, the review inbox's warning
 * text) reads statutory findings through `toStatutoryComplianceFinding`, which projects these, and
 * the generic restricted redaction refuses them (`redaction.ts`), so the detail cannot leak by a
 * forgotten branch.
 */
import type {
	StatutoryComplianceFinding,
	WorkRestrictionLimit,
} from "@/lib/scheduling/compliance/types";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { restrictedSummary } from "../redaction";
import { MATERNITY_WORK_BAN_KIND } from "./work-ban";
import {
	MATERNITY_14_DAY_HOURS_KIND,
	MATERNITY_DAILY_HOURS_KIND,
	MATERNITY_MONTHLY_AVERAGE_KIND,
	MATERNITY_REST_KIND,
} from "./working-time-limits";

export const WORK_RESTRICTION_KIND = "work_restriction";

/** Whether a finding must reach restricted readers only as a neutral work restriction. */
export function isWorkRestrictionFinding(finding: Pick<StatutoryFinding, "domain">): boolean {
	return finding.domain === "maternity_protection";
}

/** The operative limit of a maternity finding, by its rule. */
export function operativeLimitOf(finding: Pick<StatutoryFinding, "kind">): WorkRestrictionLimit {
	switch (finding.kind) {
		case MATERNITY_WORK_BAN_KIND:
			return "no_work";
		case MATERNITY_DAILY_HOURS_KIND:
			return "max_daily_hours";
		case MATERNITY_14_DAY_HOURS_KIND:
			return "max_14_day_hours";
		case MATERNITY_REST_KIND:
			return "min_rest";
		case MATERNITY_MONTHLY_AVERAGE_KIND:
			return "monthly_average";
		default:
			// A new maternity rule must name its operative limit here before it can reach Scheduling.
			throw new Error("A maternity protection finding has no operative limit");
	}
}

export function workRestrictionProjection(finding: StatutoryFinding): StatutoryComplianceFinding {
	const restriction = operativeLimitOf(finding);
	// The monthly average is judged for a month by contractual hours no planner is told.
	const monthly = restriction === "monthly_average";
	const limit = monthly ? undefined : restrictedSummary(finding).limit;
	// Unique per operative limit, so two limits broken by one shift stay two findings; a limit of a
	// day may be broken on each day a shift touches.
	const findingId = statutoryFindingId(
		`${WORK_RESTRICTION_KIND}:${restriction}`,
		finding.employeeId,
		finding.subjectKey,
	);
	return {
		type: "statutory",
		employeeId: finding.employeeId,
		findingId: restriction === "no_work" ? findingId : `${findingId}:${finding.periodStart}`,
		statutoryKind: WORK_RESTRICTION_KIND,
		domain: "work_restriction",
		severity: finding.severity,
		subjectKey: finding.subjectKey,
		legalReference: "",
		// The limit only: how far the work breaks it, or lies inside a ban period, is admin detail.
		summary: limit ? { limit } : {},
		restriction,
		...(monthly ? {} : { day: finding.periodStart }),
		// Nothing a planner can do documents a work restriction.
		acknowledgementStatus: null,
		blocksPublication: finding.blocksPublication ?? false,
	};
}
