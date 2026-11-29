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

export const WORK_RESTRICTION_KIND = "work_restriction";

/** Whether a finding must reach restricted readers only as a neutral work restriction. */
export function isWorkRestrictionFinding(finding: Pick<StatutoryFinding, "domain">): boolean {
	return finding.domain === "maternity_protection";
}

/** The operative limit of a maternity finding, by its rule. */
function operativeLimitOf(finding: Pick<StatutoryFinding, "kind">): WorkRestrictionLimit {
	switch (finding.kind) {
		case MATERNITY_WORK_BAN_KIND:
			return "no_work";
		default:
			// A new maternity rule must name its operative limit here before it can reach Scheduling.
			throw new Error("A maternity protection finding has no operative limit");
	}
}

export function workRestrictionProjection(finding: StatutoryFinding): StatutoryComplianceFinding {
	const restriction = operativeLimitOf(finding);
	const { limit } = restrictedSummary(finding);
	return {
		type: "statutory",
		employeeId: finding.employeeId,
		// Unique per operative limit, so two limits broken by one shift stay two findings.
		findingId: statutoryFindingId(
			`${WORK_RESTRICTION_KIND}:${restriction}`,
			finding.employeeId,
			finding.subjectKey,
		),
		statutoryKind: WORK_RESTRICTION_KIND,
		domain: "work_restriction",
		severity: finding.severity,
		subjectKey: finding.subjectKey,
		legalReference: "",
		// The limit only: the minutes inside the restriction would tell where it starts or ends.
		summary: limit ? { limit } : {},
		restriction,
		day: finding.periodStart,
		// Nothing a planner can do documents a work restriction.
		acknowledgementStatus: null,
		blocksPublication: finding.blocksPublication ?? false,
	};
}
