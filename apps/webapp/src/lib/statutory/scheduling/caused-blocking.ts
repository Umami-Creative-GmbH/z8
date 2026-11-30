/**
 * What the JArbSchG publish block's guards (an edit of a published shift, a publication) count as
 * caused (#1993). Shared so both judge a change the same way.
 */
import { and, eq, inArray } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { shift } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { apprenticeReleaseScopeOf } from "../apprenticeship/release-conflict-contributor";
import type { StatutoryFinding } from "../finding";
import { youthBreachScopeOf } from "../youth/youth-findings";
import { isAuthorizedWorkRestriction } from "../maternity/work-restriction";
import { MATERNITY_REST_KIND, maternityBreachScopeOf } from "../maternity/working-time-limits";
import { deepensBreachedLimit } from "./evaluate";

type Reader = Pick<DatabaseClient, "select">;

/**
 * What a blocking breach is about, so a change that carries it elsewhere is a new breach:
 * - a breach the rules attribute by position (rest period, daily and weekly maximum, days per
 *   week): its judged day or compliance week, whichever shift carries it;
 * - an apprentice release conflict: its release day, whichever shift conflicts and whichever rule
 *   it cites; work past a block week's training allowance: its compliance week;
 * - a maternity working-time breach (#2117): its judged day, whichever work of it carries it;
 * - any other breach is about its own work (night, weekend, holiday work, breaks): that finding on
 *   its local day.
 */
export function breachScopeOf(
	finding: Pick<StatutoryFinding, "id" | "kind" | "employeeId" | "periodStart"> &
		Partial<Pick<StatutoryFinding, "summary">>,
): string {
	return (
		youthBreachScopeOf(finding) ??
		apprenticeReleaseScopeOf(finding) ??
		maternityBreachScopeOf(finding) ??
		JSON.stringify([finding.id, "day", finding.periodStart])
	);
}

/**
 * Whether `prior` (before the change) is a blocking breach of the same scope and standing. A
 * breach whose block a current acknowledgement lifted (an acknowledged sector exception) counts as
 * blocking: the change makes that acknowledgement stale, and the new state cannot be acknowledged
 * before it is saved. Not so where the change leaves it no exception at all (#2120: it takes the week's
 * substitute day): nothing can be acknowledged afterwards either, so that is a breach it causes; a
 * week that had none before loses nothing, also where no planned work blocked yet. Nor does a breach an
 * authority's authorization allowed (#2121) excuse one outside it: nothing acknowledges that.
 */
function sameScope(prior: StatutoryFinding, finding: StatutoryFinding, scope: string): boolean {
	return (
		((prior.blocksPublication ?? false) ||
			(finding.exceptionUnavailable
				? (prior.exceptionUnavailable ?? false)
				: wasAcknowledged(prior))) &&
		prior.severity === finding.severity &&
		(prior.summary.tier ?? null) === (finding.summary.tier ?? null) &&
		breachScopeOf(prior) === scope
	);
}

/** Whether `prior`'s block was lifted by an acknowledgement, not by an authorization (#2121). */
const wasAcknowledged = (prior: StatutoryFinding) =>
	(prior.publicationBlockLifted ?? false) && !isAuthorizedWorkRestriction(prior);

/**
 * Whether work already done had no substitute day before the change either (#2120): its week tells, also
 * when the change leaves the work to another shift, or to none, and so to another finding.
 */
const wasLostBefore = (before: readonly StatutoryFinding[], finding: StatutoryFinding) =>
	(finding.blocksForSubstituteDayAlone ?? false) &&
	before.some(
		(prior) =>
			prior.kind === finding.kind &&
			prior.employeeId === finding.employeeId &&
			prior.periodStart < finding.periodEnd &&
			finding.periodStart < prior.periodEnd &&
			(prior.exceptionUnavailable ?? false),
	);

const MILLISECONDS_PER_MINUTE = 60_000;

/**
 * The minutes of work `findings` cover (`coveredMinutes`): work at the same time on several
 * findings (`coveredSpan`, overlapping shifts) counted once, and a finding an edit judges on two
 * days too.
 */
function coveredTotal(findings: readonly StatutoryFinding[]): number {
	const spans: { start: number; end: number }[] = [];
	const unplaced = new Map<string, number>();
	for (const finding of findings) {
		if (finding.coveredSpan) {
			spans.push({
				start: Temporal.Instant.from(finding.coveredSpan.start).epochMilliseconds,
				end: Temporal.Instant.from(finding.coveredSpan.end).epochMilliseconds,
			});
		} else {
			const key = JSON.stringify([finding.id, finding.periodStart, finding.periodEnd]);
			unplaced.set(key, Math.max(unplaced.get(key) ?? 0, finding.coveredMinutes ?? 0));
		}
	}
	spans.sort((a, b) => a.start - b.start);
	let covered = 0;
	let reach = Number.NEGATIVE_INFINITY;
	for (const span of spans) {
		const from = Math.max(span.start, reach);
		if (span.end > from) covered += span.end - from;
		reach = Math.max(reach, span.end);
	}
	const unplacedTotal = [...unplaced.values()].reduce((sum, minutes) => sum + minutes, 0);
	return unplacedTotal + covered / MILLISECONDS_PER_MINUTE;
}

const sameCoverage = (prior: StatutoryFinding, after: StatutoryFinding) =>
	prior.coveredMinutes === after.coveredMinutes &&
	prior.coveredSpan?.start === after.coveredSpan?.start &&
	prior.coveredSpan?.end === after.coveredSpan?.end;

/**
 * The maternity rest breaches of `after` the change causes. Unlike the hours of a day, a day may hold
 * several, each a rest of its own, so they are matched one by one within their scope: a breach is not
 * caused while some breach of `before`, matched to no other, cut the rest at least as short. The
 * shortest rests are matched first, so as many as possible are.
 */
function causedRestBreaches(
	before: readonly StatutoryFinding[],
	after: readonly StatutoryFinding[],
): Set<string> {
	const blockingRests = (findings: readonly StatutoryFinding[]) =>
		// By id: an edit judges two days, and a rest between them is found on both.
		new Map(
			findings
				.filter((finding) => finding.kind === MATERNITY_REST_KIND && finding.blocksPublication)
				.map((finding) => [finding.id, finding]),
		);
	const unmatched = blockingRests(before);
	const caused = new Set<string>();
	const rests = [...blockingRests(after).values()];
	for (const finding of rests.toSorted(
		(a, b) => (a.summary.used?.value ?? 0) - (b.summary.used?.value ?? 0),
	)) {
		const scope = breachScopeOf(finding);
		const priors = [...unmatched.values()].filter(
			(prior) => sameScope(prior, finding, scope) && !deepensBreachedLimit(prior, finding),
		);
		const match = priors.find((prior) => prior.id === finding.id) ?? priors[0];
		if (match) unmatched.delete(match.id);
		else caused.add(finding.id);
	}
	return caused;
}

/**
 * The blocking findings of `after` that a change causes, against `before` (the same judgement
 * without the change): a breach in a scope (`breachScopeOf`) that had none, or one the change
 * takes deeper than every breach the scope had (a longer day or week, a shorter rest). Where
 * breaches count the work they cover (`coveredMinutes`: sector exceptions, apprentice release
 * conflicts), the scope is judged by its total covered work: more of it (more Saturday work, more
 * work during the exam or the lessons, also on another shift) is caused, on each finding whose
 * coverage the change made. Maternity rest breaches are matched one by one. A breach the change leaves as it is, or eases, in its scope does not
 * block it, also when it moves to another shift of the same day or its sector exception goes
 * stale; carried to another day or week, it is a new breach there.
 */
export function causedBlockingFindings<F extends StatutoryFinding>(
	before: readonly StatutoryFinding[],
	after: readonly F[],
): F[] {
	const causedRests = causedRestBreaches(before, after);
	return after.filter((finding) => {
		if (!finding.blocksPublication) return false;
		if (finding.kind === MATERNITY_REST_KIND) return causedRests.has(finding.id);
		if (wasLostBefore(before, finding)) return false;
		const scope = breachScopeOf(finding);
		const priors = before.filter((prior) => sameScope(prior, finding, scope));
		if (priors.every((prior) => deepensBreachedLimit(prior, finding))) return true;
		if (finding.coveredMinutes === undefined) return false;
		const peers = after.filter((peer) => sameScope(peer, finding, scope));
		return (
			coveredTotal(peers) > coveredTotal(priors) &&
			!priors.some((prior) => prior.id === finding.id && sameCoverage(prior, finding))
		);
	});
}

const SHIFT_SUBJECT = /^shift:([0-9a-f-]{36})$/i;

/**
 * Those of `findings` a change can cause besides the ones on its own shifts: on published shifts of the
 * organization, and on work whose exception is lost (#2120), recorded without a published shift too (for
 * the guards, maternity protection judges no other draft's plan). A finding on another draft is judged
 * when that draft is published.
 */
export async function findingsInForce<F extends StatutoryFinding>(
	db: Reader,
	organizationId: string,
	findings: readonly F[],
): Promise<F[]> {
	const ids = [
		...new Set(
			findings.flatMap(({ subjectKey }) => {
				const match = SHIFT_SUBJECT.exec(subjectKey);
				return match ? [match[1]] : [];
			}),
		),
	];
	const rows =
		ids.length === 0
			? []
			: await db
					.select({ id: shift.id })
					.from(shift)
					.where(
						and(
							eq(shift.organizationId, organizationId),
							inArray(shift.id, ids),
							eq(shift.status, "published"),
						),
					);
	const published = new Set(rows.map((row) => `shift:${row.id}`));
	return findings.filter(
		(finding) => finding.substituteDayTakenBy || published.has(finding.subjectKey),
	);
}
