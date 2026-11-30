/**
 * The neutral work-restriction projection of maternity protection findings (#2115, spec #2058).
 *
 * Only org admins read the MuSchG detail, in the Maternity protection review domain. Everyone else
 * (planners, scoped managers, workforce admins, the employee at clock-out) learns only that work
 * conflicts with a work restriction, and the operative limit. The projection carries no law name,
 * § reference, rule ID, record kind, reason, record ID, admin detail or fingerprint: its kind is
 * `work_restriction`, its ID names the operative limit and the shift or work it judges. A finding on a
 * month (the monthly average) names none: its identifier is opaque and it has no day or period. Likewise
 * a finding whose subject is withheld (#2120), unless it is told on the planned work that causes it.
 *
 * Every Scheduling surface (banner, publish dialog and refusal, Staffing, the review inbox's warning
 * text) reads statutory findings through `toStatutoryComplianceFinding`, which projects these, and
 * the generic restricted redaction refuses them (`redaction.ts`), so the detail cannot leak by a
 * forgotten branch.
 */
import { createHmac, hkdfSync } from "node:crypto";
import { env } from "@/env";
import type {
	StatutoryComplianceFinding,
	WorkRestrictionLimit,
} from "@/lib/scheduling/compliance/types";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { restrictedSummary } from "../redaction";
import type { StatutoryFindingPeriod } from "../scheduling/findings-list";
import { MATERNITY_EVENING_WORK_KIND, MATERNITY_NIGHT_WORK_KIND } from "./night-work";
import { MATERNITY_SUNDAY_HOLIDAY_KIND } from "./sunday-holiday-work";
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
		case MATERNITY_EVENING_WORK_KIND:
			return "no_evening_work";
		case MATERNITY_NIGHT_WORK_KIND:
			return "no_night_work";
		case MATERNITY_SUNDAY_HOLIDAY_KIND:
			return "no_sunday_holiday_work";
		default:
			// A new maternity rule must name its operative limit here before it can reach Scheduling.
			throw new Error("A maternity protection finding has no operative limit");
	}
}

/**
 * Whether a finding restricts nothing any more: a current acknowledgement documents a lawful exception
 * (#2119, #2120), or an authority's authorization allows the work (#2121). Restricted readers are then told nothing, as of a work ban she is willing to work in.
 */
export function isLiftedWorkRestriction(
	finding: Pick<StatutoryFinding, "domain" | "acknowledgement">,
): boolean {
	return isWorkRestrictionFinding(finding) && finding.acknowledgement?.status === "current";
}

/** Whether an authority's authorization lifted a finding: nothing can be acknowledged for it. */
export function isAuthorizedWorkRestriction(
	finding: Pick<StatutoryFinding, "domain" | "acknowledgement" | "acknowledgementKind">,
): boolean {
	return finding.acknowledgementKind === null && isLiftedWorkRestriction(finding);
}

const OPAQUE_SUBJECT_INFO = "z8/statutory/work-restriction-subject/v1";

/**
 * Stands for a subject that must not be told (its month). The same for one employee's month on every
 * evaluation and server, so findings are matched, acknowledged and listed by it; keyed, as a plain
 * hash of the few months there are would confirm a guess.
 */
function opaqueSubjectOf(finding: StatutoryFinding): string {
	const secret = env.BETTER_AUTH_SECRET;
	if (!secret) throw new Error("The server secret that keys work restriction subjects is missing");
	const key = Buffer.from(hkdfSync("sha256", secret, "", OPAQUE_SUBJECT_INFO, 32));
	const mac = createHmac("sha256", key)
		.update(
			JSON.stringify([
				finding.organizationId,
				finding.employeeId,
				finding.kind,
				finding.subjectKey,
			]),
		)
		.digest();
	return `period:${mac.subarray(0, 16).toString("base64url")}`;
}

/** Whether a projection may name neither the finding's subject nor its days. */
const namesNoWork = (finding: StatutoryFinding) =>
	operativeLimitOf(finding) === "monthly_average" || (finding.subjectWithheld ?? false);

/**
 * A finding as restricted readers are told it: one that work takes the substitute day of (#2120), on
 * each such planned work that `isShown`; any other, and where none is, the finding itself.
 */
export function onTakingWork(
	finding: StatutoryFinding,
	isShown: (taking: NonNullable<StatutoryFinding["substituteDayTakenBy"]>[number]) => boolean,
): StatutoryFinding[] {
	const shown = (finding.substituteDayTakenBy ?? []).filter(isShown);
	if (shown.length === 0) return [finding];
	return shown.map(({ subjectKey, workDays }) => ({
		...finding,
		id: statutoryFindingId(finding.kind, finding.employeeId, subjectKey),
		subjectKey,
		workDays,
		subjectWithheld: false,
		blocksForSubstituteDayAlone: undefined,
		substituteDayTakenBy: undefined,
	}));
}

/**
 * The period Scheduling may show beside a finding: none for a limit that names no day, and the work's
 * own days where the judged ones would tell a limits period's edge (night, Sunday and holiday work).
 * None either where the subject is withheld.
 */
export function schedulingPeriodOf(finding: StatutoryFinding): StatutoryFindingPeriod | null {
	return isWorkRestrictionFinding(finding) && namesNoWork(finding)
		? null
		: (finding.workDays ?? { start: finding.periodStart, endExclusive: finding.periodEnd });
}

export function workRestrictionProjection(finding: StatutoryFinding): StatutoryComplianceFinding {
	const restriction = operativeLimitOf(finding);
	// The monthly average is judged for a month by contractual hours; no planner is told either.
	const monthly = restriction === "monthly_average";
	const day = schedulingPeriodOf(finding)?.start;
	const limit = monthly ? undefined : restrictedSummary(finding).limit;
	const subjectKey = namesNoWork(finding) ? opaqueSubjectOf(finding) : finding.subjectKey;
	// Unique per operative limit, so two limits broken by one shift stay two findings; a limit of a
	// day may be broken on each day a shift touches.
	const findingId = statutoryFindingId(
		`${WORK_RESTRICTION_KIND}:${restriction}`,
		finding.employeeId,
		subjectKey,
	);
	return {
		type: "statutory",
		employeeId: finding.employeeId,
		findingId: restriction === "no_work" || !day ? findingId : `${findingId}:${day}`,
		statutoryKind: WORK_RESTRICTION_KIND,
		domain: "work_restriction",
		severity: finding.severity,
		subjectKey,
		legalReference: "",
		// The limit only: how far the work breaks it, or lies inside a ban period, is admin detail.
		summary: limit ? { limit } : {},
		restriction,
		...(day ? { day } : {}),
		// Nothing a planner can do documents a work restriction.
		acknowledgementStatus: null,
		blocksPublication: finding.blocksPublication ?? false,
	};
}
