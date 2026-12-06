/**
 * The statutory review inbox (#1994, spec #2224): per review domain, the open findings and the
 * pending and stale acknowledgements of an organization, for the Compliance Command Center and
 * Settings → Contracts → Reviews & Conflicts. Org admins only.
 *
 * It never judges anything itself. Each review domain contributes one review list
 * (`review-list.ts`, registered in `review-lists.ts`), which judges its subjects over the planning
 * horizon (`review-window.ts`) or, for the § 3 ArbZG working-time average, over completed work only,
 * and says through its monitor's review projection whether each is acknowledgeable: what the inbox
 * offers to acknowledge is what documenting it accepts.
 *
 * Callers say what they read:
 *
 * - `"counts"` (the Command Center): every domain's open, pending and stale counts, a pure fold over
 *   the judged subjects. No names, no detail, no sort.
 * - `{ domains?, includeResolved? }` (Reviews & Conflicts): the items of all or the chosen domains,
 *   named and in a stable order, with their counts and notices.
 *
 * The inbox owns what the review lists share: one request-scoped `memoizedReader`, so the timezone,
 * preferences, roster and the data several monitors share are read once; the horizon; failure
 * isolation per domain (a domain that fails is `unavailable`, logged by domain without the raw
 * reason); dedup by finding id; the counts; the names; and the default order. Each read judges each
 * selected domain once, so each monitor is evaluated once.
 */
import { type Instant, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { StatutoryAcknowledgementReviewStatus } from "./acknowledgement-history";
import type { StatutoryAcknowledgementKind } from "./acknowledgement-kinds";
import { employeeDisplayNames } from "./employee-display-names";
import { loadCurrentRosterIds } from "./employee-scope";
import { apprenticeReleaseScheduleContributor } from "./apprenticeship/release-conflict-contributor";
import type { StatutoryEvidenceDates, StatutoryFinding, StatutorySeverity } from "./finding";
import { missingWeeklyHoursReviews } from "./maternity/contractual-hours";
import { maternityScheduleContributor } from "./maternity/maternity-contributor";
import { withoutBoundValues } from "./maternity/value-free-failure";
import { minijobScheduleContributor } from "./minijob/minijob-schedule-contributor";
import { loadOrganizationStatutoryPreferences, type StatutoryPreferences } from "./preferences";
import {
	type StatutoryReviewDomain,
	statutoryReviewDomainOf,
	statutoryReviewDomains,
} from "./review-domains";
import {
	isMonitorOnlyFinding,
	type JudgedReviewSubject,
	monitorSubject,
	type StatutoryReviewJudgement,
	type StatutoryReviewListContext,
	type StatutoryReviewNotice,
} from "./review-list";
import { statutoryReviewLists } from "./review-lists";
import {
	isCountedStatutoryReview,
	isOpenStatutoryReviewItem,
	summarizeStatutoryReviewDomain,
} from "./review-summary";
import { statutoryReviewWindow } from "./review-window";
import { evaluateStatutoryFindings, toStatutoryComplianceFinding } from "./scheduling/evaluate";
import { memoizedReader } from "./scheduling/read-memo";
import { shortTermScheduleContributor } from "./short-term/contributor";
import type { StatutoryDomain } from "./threshold-catalog";
import { jarbschgScheduleContributor } from "./youth/jarbschg-contributor";

type Reader = Pick<DatabaseClient, "select" | "query">;

export {
	statutoryReviewDomainOf,
	statutoryReviewDomains,
	type StatutoryReviewDomain,
} from "./review-domains";
export { STATUTORY_MONITOR_LOOKAHEAD_DAYS, STATUTORY_MONITOR_LOOKBACK_DAYS } from "./review-window";

export interface StatutoryReviewInboxItem {
	/** The finding id (`statutoryFindingId`). */
	readonly id: string;
	readonly reviewDomain: StatutoryReviewDomain;
	readonly domain: StatutoryDomain;
	readonly employeeId: string;
	/** The employee's display name, or the employee id when it cannot be read. */
	readonly employeeName: string;
	/** The monitor's finding kind, e.g. `minijob_monthly_cap`. */
	readonly kind: string;
	readonly severity: StatutorySeverity;
	readonly subjectKey: string;
	readonly periodStart: string;
	readonly periodEnd: string;
	readonly legalReference: string;
	/** Null when the finding cannot be acknowledged. */
	readonly acknowledgementKind: StatutoryAcknowledgementKind | null;
	/**
	 * Whether an acknowledgement documents the finding, as its monitor judged (`current` only
	 * while the finding still qualifies for one). Null when the finding cannot be acknowledged.
	 */
	readonly acknowledgementStatus: StatutoryAcknowledgementReviewStatus | null;
	/**
	 * Whether an org admin can document the finding now, as its review projection judges it (an
	 * acknowledgement kind alone is not enough, e.g. a third Minijob exceedance).
	 */
	readonly acknowledgeable: boolean;
	/** `review`: in the domain's review list (with its acknowledgement form); `monitor`: a finding only the monitor reports. */
	readonly listed: JudgedReviewSubject["listed"];
	/**
	 * Monitor findings only: the wage-free projection Scheduling shows, for its warning text. Not on a
	 * finding Scheduling never shows (missing contractual hours, #2118).
	 */
	readonly warning?: StatutoryComplianceFinding;
	/** True while the finding rests on days no published roster covers yet (ArbZG § 11). */
	readonly provisional?: boolean;
	/** The plain dates `[start, endExclusive)` the finding's decision rests on. */
	readonly evidence?: StatutoryEvidenceDates;
}

/** A notice beside a domain's findings, e.g. weeks the working-time average could not judge. */
export interface StatutoryReviewInboxNotice extends StatutoryReviewNotice {
	/** The employee's display name, or the employee id when it cannot be read. */
	readonly employeeName: string;
}

export interface StatutoryReviewDomainSummary {
	readonly domain: StatutoryReviewDomain;
	readonly status: "loaded" | "unavailable";
	/** Open findings by severity. */
	readonly critical: number;
	readonly warning: number;
	/** Open findings an org admin can document and nobody has yet. */
	readonly pendingAcknowledgements: number;
	/** Acknowledgements of open findings an org admin can document again, invalidated by newer work, shifts or figures. */
	readonly staleAcknowledgements: number;
}

/**
 * `"counts"`: every domain's counts, nothing else. `{ domains?, includeResolved? }`: the items of
 * the chosen domains (all when left out), open ones only unless `includeResolved`.
 */
export type StatutoryReviewInboxRead =
	| "counts"
	| {
			readonly domains?: readonly StatutoryReviewDomain[];
			/** Also list findings documented by a current acknowledgement. */
			readonly includeResolved?: boolean;
	  };

export interface StatutoryReviewInboxRequest {
	readonly organizationId: string;
	readonly now: Instant;
	readonly read: StatutoryReviewInboxRead;
}

export interface StatutoryReviewInbox {
	/** The organization's calendar timezone: every day here is local to it. */
	readonly timezone: string;
	/** `YYYY-MM-DD` in `timezone`. */
	readonly today: string;
	/** One per read domain, in `statutoryReviewDomains` order. */
	readonly domains: readonly StatutoryReviewDomainSummary[];
	/** Empty for counts. Most severe first. */
	readonly items: readonly StatutoryReviewInboxItem[];
	/** Empty for counts; never counted. */
	readonly notices: readonly StatutoryReviewInboxNotice[];
}

/**
 * The read context of one inbox read: one reader, roster and preferences for every review list.
 * Pass a request-scoped `memoizedReader`.
 */
export function statutoryReviewListContext(
	reader: Reader,
	input: { readonly organizationId: string; readonly timezone: string; readonly now: Instant },
): StatutoryReviewListContext {
	const today = plainDateAt(input.now, input.timezone);
	const timezone = Promise.resolve(input.timezone);
	let roster: Promise<readonly string[]> | null = null;
	let preferences: Promise<StatutoryPreferences> | null = null;
	return {
		db: reader,
		organizationId: input.organizationId,
		timezone: () => timezone,
		now: input.now,
		today,
		horizon: statutoryReviewWindow(today),
		roster: () => {
			roster ??= loadCurrentRosterIds(reader, input.organizationId, input.now);
			return roster;
		},
		preferences: () => {
			preferences ??= loadOrganizationStatutoryPreferences(reader, input.organizationId);
			return preferences;
		},
		protect: withoutBoundValues,
	};
}

/** One judged subject, with the domain whose review list judged it. */
interface DomainSubject {
	readonly reviewDomain: StatutoryReviewDomain;
	readonly subject: JudgedReviewSubject;
}

/** Subjects listed once each: the first domain to judge a finding keeps it. */
function uniqueSubjects(subjects: Iterable<DomainSubject>): DomainSubject[] {
	const seen = new Set<string>();
	const unique: DomainSubject[] = [];
	for (const entry of subjects) {
		const { id } = entry.subject.evaluation.finding;
		if (seen.has(id)) continue;
		seen.add(id);
		unique.push(entry);
	}
	return unique;
}

/** What the counts fold reads of a subject. */
function countedOf({ reviewDomain, subject }: DomainSubject) {
	const { finding } = subject.evaluation;
	return {
		reviewDomain,
		kind: finding.kind,
		severity: finding.severity,
		acknowledgementStatus: subject.acknowledgementStatus,
		acknowledgeable: subject.acknowledgeability.status === "acknowledgeable",
	};
}

function itemOf(
	{ reviewDomain, subject }: DomainSubject,
	employeeName: string,
): StatutoryReviewInboxItem {
	const { finding } = subject.evaluation;
	return {
		id: finding.id,
		reviewDomain,
		domain: finding.domain,
		employeeId: finding.employeeId,
		employeeName,
		kind: finding.kind,
		severity: finding.severity,
		subjectKey: finding.subjectKey,
		periodStart: finding.periodStart,
		periodEnd: finding.periodEnd,
		legalReference: finding.legalReference,
		acknowledgementKind: finding.acknowledgementKind,
		acknowledgementStatus: subject.acknowledgementStatus,
		acknowledgeable: subject.acknowledgeability.status === "acknowledgeable",
		listed: subject.listed,
		...(subject.listed === "monitor" && subject.scheduled
			? { warning: toStatutoryComplianceFinding(finding) }
			: {}),
		...(finding.provisional !== undefined ? { provisional: finding.provisional } : {}),
		...(finding.evidence ? { evidence: finding.evidence } : {}),
	};
}

const severityRank: Record<StatutorySeverity, number> = { critical: 0, warning: 1, info: 2 };

/** The default order within the inbox: most severe, earliest, by name, then by id. */
function compareItems(a: StatutoryReviewInboxItem, b: StatutoryReviewInboxItem): number {
	return (
		severityRank[a.severity] - severityRank[b.severity] ||
		a.periodStart.localeCompare(b.periodStart) ||
		a.employeeName.localeCompare(b.employeeName) ||
		a.id.localeCompare(b.id)
	);
}

/**
 * Judges each domain once, all concurrently; a domain whose review list fails is reported
 * unavailable, logged by domain only (the reason may carry an employee's id or values).
 */
async function judgeDomains(
	ctx: StatutoryReviewListContext,
	domains: readonly StatutoryReviewDomain[],
): Promise<{
	readonly judgements: ReadonlyMap<StatutoryReviewDomain, StatutoryReviewJudgement>;
	readonly unavailable: ReadonlySet<StatutoryReviewDomain>;
}> {
	const results = await Promise.allSettled(
		domains.map((domain) => statutoryReviewLists[domain].judge(ctx)),
	);
	const judgements = new Map<StatutoryReviewDomain, StatutoryReviewJudgement>();
	const unavailable = new Set<StatutoryReviewDomain>();
	for (const [index, result] of results.entries()) {
		const domain = domains[index] as StatutoryReviewDomain;
		if (result.status === "fulfilled") {
			judgements.set(domain, result.value);
			continue;
		}
		console.error("[statutory-review-inbox] A review list failed to load", { domain });
		unavailable.add(domain);
	}
	return { judgements, unavailable };
}

/** The employees' display names, the id where none can be read. */
async function namesOf(
	reader: Reader,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		/** Whether a protected employee may be among them: a failure then names no one. */
		readonly protect: boolean;
	},
): Promise<(employeeId: string) => string> {
	const load = () =>
		employeeDisplayNames(reader, input.organizationId, [...new Set(input.employeeIds)]);
	const names = await (input.protect
		? withoutBoundValues("statutoryReviewInboxNames", load)
		: load());
	return (employeeId) => names.get(employeeId) || employeeId;
}

/**
 * The organization's statutory review inbox, as `read` asks. The domains load concurrently, so
 * pass a pool-backed client, not a transaction.
 */
export async function loadStatutoryReviewInbox(
	db: Reader,
	input: StatutoryReviewInboxRequest,
): Promise<StatutoryReviewInbox> {
	const reader = memoizedReader(db);
	const timezone = await loadOrganizationTimezone(reader, input.organizationId);
	const ctx = statutoryReviewListContext(reader, {
		organizationId: input.organizationId,
		timezone,
		now: input.now,
	});
	const read = input.read;
	const selected =
		read === "counts" || !read.domains
			? statutoryReviewDomains
			: statutoryReviewDomains.filter((domain) => read.domains?.includes(domain));
	const { judgements, unavailable } = await judgeDomains(ctx, selected);
	const subjects = uniqueSubjects(
		selected.flatMap((reviewDomain) =>
			(judgements.get(reviewDomain)?.subjects ?? []).map((subject) => ({ reviewDomain, subject })),
		),
	);
	const counted = subjects.map(countedOf);
	const domains = selected.map((domain) => ({
		...summarizeStatutoryReviewDomain(domain, counted),
		...(unavailable.has(domain) ? { status: "unavailable" as const } : {}),
	}));
	const base = { timezone, today: ctx.today.toString(), domains };
	if (read === "counts") return { ...base, items: [], notices: [] };

	const notices = selected.flatMap((domain) => judgements.get(domain)?.notices ?? []);
	// Open findings, and what is shown but never counted (on-call terms without a frame, #2133).
	const shown = subjects.filter((entry) => {
		const counted = countedOf(entry);
		return (
			read.includeResolved ||
			isOpenStatutoryReviewItem(counted) ||
			!isCountedStatutoryReview(counted)
		);
	});
	const nameOf = await namesOf(reader, {
		organizationId: input.organizationId,
		employeeIds: [
			...shown.map(({ subject }) => subject.evaluation.finding.employeeId),
			...notices.map((notice) => notice.employeeId),
		],
		protect: selected.includes("maternity_protection"),
	});
	return {
		...base,
		items: shown
			.map((entry) => itemOf(entry, nameOf(entry.subject.evaluation.finding.employeeId)))
			.sort(compareItems),
		notices: notices.map((notice) => ({ ...notice, employeeName: nameOf(notice.employeeId) })),
	};
}

/** The monitors whose horizon findings Reviews & Conflicts lists beside their review lists. */
const monitorFindingContributors = [
	minijobScheduleContributor,
	shortTermScheduleContributor,
	jarbschgScheduleContributor,
	apprenticeReleaseScheduleContributor,
	maternityScheduleContributor,
];

/**
 * Findings of the monitors that only list acknowledgeable findings for review, in the planning
 * horizon around today, for the organization's current roster. Acknowledgeable findings are left
 * to the review lists, which judge them over their own periods. Reviews & Conflicts' monitor
 * findings section, until it reads the inbox's `monitor` items (#2226).
 */
export async function loadStatutoryMonitorFindings(
	db: Reader,
	input: { readonly organizationId: string; readonly timezone: string; readonly now: Instant },
): Promise<StatutoryReviewInboxItem[]> {
	const reader = memoizedReader(db);
	const ctx = statutoryReviewListContext(reader, input);
	const roster = await ctx.roster();
	const findings: StatutoryFinding[] =
		roster.length === 0
			? []
			: await evaluateStatutoryFindings(
					reader,
					{
						organizationId: input.organizationId,
						timezone: input.timezone,
						window: ctx.horizon,
						employeeIds: roster,
						now: input.now,
					},
					monitorFindingContributors,
				);
	const missingHours = await missingWeeklyHoursReviews(reader, {
		organizationId: input.organizationId,
		employeeIds: roster,
		timezone: input.timezone,
		window: ctx.horizon,
	});
	const subjects = uniqueSubjects(
		[
			...findings.filter(isMonitorOnlyFinding).map((finding) => monitorSubject(finding)),
			...missingHours.map((finding) => monitorSubject(finding, { scheduled: false })),
		].map((subject) => ({
			reviewDomain: statutoryReviewDomainOf(subject.evaluation.finding.domain),
			subject,
		})),
	);
	const nameOf = await namesOf(reader, {
		organizationId: input.organizationId,
		employeeIds: subjects.map(({ subject }) => subject.evaluation.finding.employeeId),
		// Maternity protection's findings are among them.
		protect: true,
	});
	return subjects.map((entry) =>
		itemOf(entry, nameOf(entry.subject.evaluation.finding.employeeId)),
	);
}
