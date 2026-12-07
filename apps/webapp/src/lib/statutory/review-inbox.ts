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
 *   named, with typed detail and in a stable order, with their counts and notices.
 *
 * The inbox owns what the review lists share: one request-scoped `memoizedReader`, so the timezone,
 * preferences, roster and the data several monitors share are read once; the horizon; failure
 * isolation per domain (a domain that fails is `unavailable`, logged by domain without the raw
 * reason); dedup by finding id; the counts; joining each subject to its review list's detail (a
 * domain that misses one is unpresented, never short of a row); the names; and the default order.
 * Each read judges each selected domain once, so each monitor is evaluated once.
 */
import { type Instant, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { StatutoryAcknowledgementReviewStatus } from "./acknowledgement-history";
import type { StatutoryAcknowledgementKind } from "./acknowledgement-kinds";
import { employeeDisplayNames } from "./employee-display-names";
import { loadCurrentRosterIds } from "./employee-scope";
import type { StatutoryEvidenceDates, StatutorySeverity } from "./finding";
import { withoutBoundValues } from "./maternity/value-free-failure";
import { loadOrganizationStatutoryPreferences, type StatutoryPreferences } from "./preferences";
import { type StatutoryReviewDomain, statutoryReviewDomains } from "./review-domains";
import {
	compareReviewItems,
	type JudgedReviewSubject,
	type StatutoryReviewDetail,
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
import { memoizedReader } from "./scheduling/read-memo";
import type { StatutoryDomain } from "./threshold-catalog";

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
	/** What an org admin documents: passed back as the acknowledgement's precondition. */
	readonly inputFingerprint: string;
	/** Null while the subject's section still loads its own list (`StatutoryReviewList.presents`). */
	readonly detail: StatutoryReviewDetail | null;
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
	/** Empty for counts. By domain, each in its review list's order (by default most severe first). */
	readonly items: readonly StatutoryReviewInboxItem[];
	/**
	 * Loaded domains whose detail could not be presented: their counts hold, but none of their items
	 * is listed, so the page shows them as unavailable. Empty for counts.
	 */
	readonly unpresentedDomains: readonly StatutoryReviewDomain[];
	/** Empty for counts; never counted. By domain, each by name. */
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
	input: { readonly employeeName: string; readonly detail: StatutoryReviewDetail | null },
): StatutoryReviewInboxItem {
	const { finding } = subject.evaluation;
	return {
		id: finding.id,
		reviewDomain,
		domain: finding.domain,
		employeeId: finding.employeeId,
		employeeName: input.employeeName,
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
		inputFingerprint: finding.inputFingerprint,
		detail: input.detail,
		...(finding.provisional !== undefined ? { provisional: finding.provisional } : {}),
		...(finding.evidence ? { evidence: finding.evidence } : {}),
	};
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

/**
 * The detail of the shown subjects, by finding id, from each domain's review list. A domain whose
 * `present` fails or misses one of them is unpresented, logged by domain only.
 */
async function presentDomains(
	ctx: StatutoryReviewListContext,
	shown: readonly DomainSubject[],
): Promise<{
	readonly details: ReadonlyMap<string, StatutoryReviewDetail>;
	readonly unpresented: ReadonlySet<StatutoryReviewDomain>;
}> {
	const details = new Map<string, StatutoryReviewDetail>();
	const unpresented = new Set<StatutoryReviewDomain>();
	await Promise.all(
		[...Map.groupBy(shown, (entry) => entry.reviewDomain)].map(async ([domain, entries]) => {
			const list = statutoryReviewLists[domain];
			if (!list.present) return;
			const subjects = entries
				.map((entry) => entry.subject)
				.filter((subject) => list.presents?.includes(subject.listed) ?? true);
			try {
				const presented = await list.present(ctx, subjects);
				for (const { evaluation } of subjects) {
					const detail = presented.get(evaluation.finding.id);
					if (!detail) throw new Error("A judged subject was not presented");
					details.set(evaluation.finding.id, detail);
				}
			} catch {
				console.error("[statutory-review-inbox] A review list failed to present", { domain });
				unpresented.add(domain);
			}
		}),
	);
	return { details, unpresented };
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
	if (read === "counts") return { ...base, items: [], unpresentedDomains: [], notices: [] };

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
	const [{ details, unpresented }, nameOf] = await Promise.all([
		presentDomains(ctx, shown),
		namesOf(reader, {
			organizationId: input.organizationId,
			employeeIds: [
				...shown.map(({ subject }) => subject.evaluation.finding.employeeId),
				...notices.map((notice) => notice.employeeId),
			],
			protect: selected.includes("maternity_protection"),
		}),
	]);
	const itemsOf = (domain: StatutoryReviewDomain) =>
		shown
			.filter((entry) => entry.reviewDomain === domain)
			.map((entry) => {
				const { finding } = entry.subject.evaluation;
				return itemOf(entry, {
					employeeName: nameOf(finding.employeeId),
					detail: details.get(finding.id) ?? null,
				});
			})
			.sort(statutoryReviewLists[domain].compare ?? compareReviewItems);
	const noticesOf = (domain: StatutoryReviewDomain) =>
		notices
			.filter((notice) => notice.reviewDomain === domain)
			.map((notice) => ({ ...notice, employeeName: nameOf(notice.employeeId) }))
			.sort(
				(a, b) =>
					a.employeeName.localeCompare(b.employeeName) || a.employeeId.localeCompare(b.employeeId),
			);
	return {
		...base,
		items: selected.filter((domain) => !unpresented.has(domain)).flatMap(itemsOf),
		unpresentedDomains: selected.filter((domain) => unpresented.has(domain)),
		notices: selected.flatMap(noticesOf),
	};
}
