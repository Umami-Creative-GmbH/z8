/**
 * A review list (see CONTEXT.md, "Review inbox"): one review domain's part of the review inbox.
 * Each judges its subjects over the planning horizon (or, for the § 3 ArbZG working-time average,
 * over completed work only) and says, through its monitor's review projection, whether each one is
 * acknowledgeable: the rule documenting a finding applies (`documenting/define-documentation.ts`).
 *
 * A review list owns its judgement (including `no_longer_applies`), its candidate population and
 * evidence period (always a widening of the horizon, never derived from `now`), its coverage and
 * its notices, and the typed detail the page shows of each subject (`present`). The inbox
 * (`review-inbox.ts`) owns everything the lists share: the memoized reader, the timezone and
 * horizon, the roster and preferences, failure isolation, dedup, the counts, names and the default
 * order. `judge` does not depend on how the inbox is read: counts and items call it alike.
 */
import type { PlainDate } from "@/lib/datetime/temporal-core";
import type { StatutoryAcknowledgementReviewStatus } from "./acknowledgement-history";
import type { ArbzgWorkingTimeReviewDetail } from "./arbzg-working-time/reviews";
import { acknowledgeabilityOf, type JudgedFinding } from "./documenting/define-documentation";
import type { StatutoryFinding, StatutorySeverity } from "./finding";
import type { EveningExceptionDetail } from "./maternity/evening-exception-review";
import type { MaternityLimitDetail } from "./maternity/monitor-limits";
import type { SundayHolidayExceptionDetail } from "./maternity/sunday-holiday-exception-review";
import { isAuthorizedWorkRestriction } from "./maternity/work-restriction";
import type { MinijobExceedanceDetail } from "./minijob/minijob-reviews";
import type { OnCallReviewDetail } from "./on-call/views";
import type { StatutoryPreferences } from "./preferences";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";
import type { StatutoryReviewDomain } from "./review-domains";
import type { StatutoryReviewInboxItem } from "./review-inbox";
import type {
	Acknowledgeability,
	StatutoryReviewProjection,
	StatutoryReviewReadContext,
} from "./review-projection";
import { toStatutoryComplianceFinding } from "./scheduling/evaluate";
import type { ShortTermBerufsmaessigkeitDetail } from "./short-term/monitor";
import type { SundayRestReviewDetail } from "./sunday-rest/views";
import type { WorkingStudentReviewDetail } from "./working-student/views";
import type { MinorContractorReviewDetail } from "./youth/minor-contractor-review";
import type { YouthSectorExceptionDetail } from "./youth/sector-exception-review";

/** `[start, endExclusive)` as `YYYY-MM-DD`. */
export interface StatutoryReviewDays {
	readonly start: string;
	readonly endExclusive: string;
}

/**
 * What every review list of one inbox read shares. It extends the projection's read context, so a
 * review list and its projection's `rejudge` run over the same reader.
 */
export interface StatutoryReviewListContext extends StatutoryReviewReadContext {
	/** Today in the organization's calendar. */
	readonly today: PlainDate;
	/** The planning horizon around today (`statutoryReviewWindow`). */
	readonly horizon: StatutoryReviewDays;
	/** The organization's current roster, read once per inbox read and only when asked for. */
	readonly roster: () => Promise<readonly string[]>;
	/** The organization's statutory preferences, read once per inbox read and only when asked for. */
	readonly preferences: () => Promise<StatutoryPreferences>;
	/**
	 * Runs `work` in a value-free failure scope: a failed query surfaces without its bound values,
	 * so no protected employee's id or values reach a log or span (maternity protection).
	 */
	readonly protect: <T>(operation: string, work: () => Promise<T>) => Promise<T>;
}

/** The projection a subject is documented through, and the target it is re-judged by. */
export interface StatutoryReviewTarget<
	Target = unknown,
	Evaluation extends JudgedFinding = JudgedFinding,
> {
	readonly projection: StatutoryReviewProjection<Target, Evaluation>;
	readonly target: Target;
}

/** One subject a review list judged, as the inbox counts and lists it. */
export interface JudgedReviewSubject<Evaluation extends JudgedFinding = JudgedFinding> {
	/** The projection's evaluation: the finding, and what the monitor judged with it. */
	readonly evaluation: Evaluation;
	/**
	 * `review`: in the monitor's review list, with its acknowledgement form; `monitor`: a finding only
	 * the monitor reports, which cannot be acknowledged.
	 */
	readonly listed: "review" | "monitor";
	/**
	 * Whether an acknowledgement documents the finding, as its monitor judged it. Null when the
	 * finding cannot be acknowledged at all.
	 */
	readonly acknowledgementStatus: StatutoryAcknowledgementReviewStatus | null;
	/** Whether an org admin can document the finding now: the projection's own rule. */
	readonly acknowledgeability: Acknowledgeability;
	/** Review subjects with an acknowledgement subject: what documenting it re-judges. */
	readonly documenting: StatutoryReviewTarget | null;
}

/** A limit to act on that Scheduling warns of too: the page words it from the same warning. */
export interface SchedulingLimitDetail {
	readonly type: "scheduling_limit";
	readonly warning: StatutoryComplianceFinding;
}

/** What the page shows of a subject beyond the finding's base fields, by the kind of finding. */
export type StatutoryReviewDetail =
	| SchedulingLimitDetail
	| MaternityLimitDetail
	| EveningExceptionDetail
	| SundayHolidayExceptionDetail
	| MinijobExceedanceDetail
	| ShortTermBerufsmaessigkeitDetail
	| OnCallReviewDetail
	| WorkingStudentReviewDetail
	| YouthSectorExceptionDetail
	| MinorContractorReviewDetail
	| SundayRestReviewDetail
	| ArbzgWorkingTimeReviewDetail;

/** An unjudged subject a review list shows beside its findings: never counted. */
export interface StatutoryReviewNotice {
	readonly reviewDomain: StatutoryReviewDomain;
	/** e.g. `arbzg_working_time_unjudged`. */
	readonly kind: string;
	readonly employeeId: string;
	/** The subjects it concerns, e.g. the ISO weeks recorded work could not be allocated in. */
	readonly subjectKeys: readonly string[];
}

export interface StatutoryReviewJudgement {
	readonly subjects: readonly JudgedReviewSubject[];
	readonly notices: readonly StatutoryReviewNotice[];
}

/**
 * `planning_horizon`: every finding in the horizon (7 days back, 56 ahead) is listed;
 * `completed_work_only`: the current week and the seven before it (the § 3 ArbZG average).
 */
export type StatutoryReviewCoverage = "planning_horizon" | "completed_work_only";

export interface StatutoryReviewList {
	readonly reviewDomain: StatutoryReviewDomain;
	readonly coverage: StatutoryReviewCoverage;
	judge(ctx: StatutoryReviewListContext): Promise<StatutoryReviewJudgement>;
	/**
	 * The typed detail of each subject, by finding id, for the page only. It neither adds nor drops
	 * subjects: a subject without an entry makes the domain's presentation unavailable.
	 */
	present?(
		ctx: StatutoryReviewListContext,
		subjects: readonly JudgedReviewSubject[],
	): Promise<ReadonlyMap<string, StatutoryReviewDetail>>;
	/** The page's order within the domain; `compareReviewItems` when left out. */
	compare?(a: StatutoryReviewInboxItem, b: StatutoryReviewInboxItem): number;
}

export const severityRank: Record<StatutorySeverity, number> = { critical: 0, warning: 1, info: 2 };

/** The default order within a domain: most severe, earliest, by name, then by id. */
export function compareReviewItems(
	a: StatutoryReviewInboxItem,
	b: StatutoryReviewInboxItem,
): number {
	return (
		severityRank[a.severity] - severityRank[b.severity] ||
		a.periodStart.localeCompare(b.periodStart) ||
		a.employeeName.localeCompare(b.employeeName) ||
		a.id.localeCompare(b.id)
	);
}

/**
 * What to document first, by `compareSubjects`, then by name and id; then the limits to act on, most
 * severe first.
 */
export function reviewsBeforeLimits(
	compareSubjects: (a: StatutoryReviewInboxItem, b: StatutoryReviewInboxItem) => number,
): (a: StatutoryReviewInboxItem, b: StatutoryReviewInboxItem) => number {
	return (a, b) => {
		if (a.listed !== b.listed) return a.listed === "review" ? -1 : 1;
		if (a.listed === "monitor") return compareReviewItems(a, b);
		return (
			compareSubjects(a, b) ||
			a.employeeName.localeCompare(b.employeeName) ||
			a.id.localeCompare(b.id)
		);
	};
}

/** Newest first, for subjects that are calendar months (`subjectKey` is `YYYY-MM`). */
export function compareNewestMonth(
	a: StatutoryReviewInboxItem,
	b: StatutoryReviewInboxItem,
): number {
	return b.subjectKey.localeCompare(a.subjectKey);
}

/** The details `detailOf` gives, by finding id; none for a subject it cannot present. */
export function presentEach(
	subjects: readonly JudgedReviewSubject[],
	detailOf: (subject: JudgedReviewSubject) => StatutoryReviewDetail | null,
): ReadonlyMap<string, StatutoryReviewDetail> {
	const details = new Map<string, StatutoryReviewDetail>();
	for (const subject of subjects) {
		const detail = detailOf(subject);
		if (detail) details.set(subject.evaluation.finding.id, detail);
	}
	return details;
}

export function schedulingLimitDetail({ evaluation }: JudgedReviewSubject): SchedulingLimitDetail {
	return { type: "scheduling_limit", warning: toStatutoryComplianceFinding(evaluation.finding) };
}

/** The status an acknowledgement-kind finding carries, as its monitor attached it. */
function attachedStatus(finding: StatutoryFinding): StatutoryAcknowledgementReviewStatus | null {
	return finding.acknowledgementKind ? (finding.acknowledgement?.status ?? "none") : null;
}

/**
 * A subject of the monitor's review list, acknowledgeable as its review projection judges it, so
 * what the inbox offers to acknowledge is what documenting it accepts (#2196).
 */
export function reviewSubject<Target, Evaluation extends JudgedFinding>(input: {
	readonly projection: StatutoryReviewProjection<Target, Evaluation>;
	readonly evaluation: Evaluation;
	readonly target: Target;
	/** The monitor's own judgement of the acknowledgement (`no_longer_applies`); default: attached. */
	readonly acknowledgementStatus?: StatutoryAcknowledgementReviewStatus | null;
}): JudgedReviewSubject<Evaluation> {
	const { projection, evaluation, target } = input;
	return {
		evaluation,
		listed: "review",
		acknowledgementStatus:
			input.acknowledgementStatus !== undefined
				? input.acknowledgementStatus
				: attachedStatus(evaluation.finding),
		acknowledgeability: acknowledgeabilityOf(projection, evaluation),
		documenting: { projection, target } as StatutoryReviewTarget,
	};
}

/** No projection: nothing without an acknowledgement subject is acknowledgeable. */
const noProjection: Pick<StatutoryReviewProjection<never, JudgedFinding>, "acknowledgeable"> = {};

/** A subject of the monitor's review list that has no acknowledgement (an on-call band week, a notice). */
export function unacknowledgeableReviewSubject(finding: StatutoryFinding): JudgedReviewSubject {
	return {
		evaluation: { finding },
		listed: "review",
		acknowledgementStatus: attachedStatus(finding),
		acknowledgeability: acknowledgeabilityOf(noProjection, { finding }),
		documenting: null,
	};
}

/** A finding only the monitor reports: it cannot be acknowledged. */
export function monitorSubject(finding: StatutoryFinding): JudgedReviewSubject {
	return {
		evaluation: { finding },
		listed: "monitor",
		acknowledgementStatus: attachedStatus(finding),
		acknowledgeability: acknowledgeabilityOf(noProjection, { finding }),
		documenting: null,
	};
}

/**
 * Findings no review list carries, as the monitors report them beside their review lists: they
 * cannot be acknowledged. What an authorization covers is none (#2121).
 */
export function isMonitorOnlyFinding(finding: StatutoryFinding): boolean {
	return (
		finding.acknowledgementKind === null &&
		finding.severity !== "info" &&
		!isAuthorizedWorkRestriction(finding)
	);
}

/** Whether a finding judged over `[periodStart, periodEnd)` touches `days`. */
export function touchesDays(finding: StatutoryFinding, days: StatutoryReviewDays): boolean {
	return finding.periodStart < days.endExclusive && finding.periodEnd > days.start;
}
