/**
 * The § 3 ArbZG working-time average for org admins' review (#2128): the current roster's current
 * compliance week and the seven before it, completed work only. The review inbox's review list
 * (`review-list.ts`) and Settings → Contracts → Reviews & Conflicts judge the same weeks.
 */
import { type Instant, type PlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { attachAcknowledgementStates } from "../acknowledgements";
import { employeeDisplayNames } from "../employee-display-names";
import { loadCurrentRosterIds } from "../employee-scope";
import { mondayOf } from "../working-student/weeks";
import { type ArbzgWorkingTimeFinding, evaluateArbzgWorkingTime } from "./monitor";

type Reader = Pick<DatabaseClient, "select" | "query">;

/** Weeks before the current one the review judges. */
const REVIEW_PAST_WEEKS = 7;

export interface ArbzgWorkingTimeReviewItem {
	readonly employeeName: string;
	readonly finding: ArbzgWorkingTimeFinding;
}

/** An employee with reviewed weeks left unjudged as `unresolvable_records`. */
export interface ArbzgWorkingTimeUnjudgedEmployee {
	readonly employeeId: string;
	readonly employeeName: string;
	/** ISO weeks in date order, e.g. `2026-W48`. */
	readonly weeks: readonly string[];
}

export interface ArbzgWorkingTimeReviews {
	readonly items: readonly ArbzgWorkingTimeReviewItem[];
	/** Not findings: what could not be judged until the recorded work is corrected. */
	readonly unjudged: readonly ArbzgWorkingTimeUnjudgedEmployee[];
}

/** The reviewed weeks' findings with acknowledgement states, and the weeks left unjudged. */
export interface JudgedArbzgWorkingTimeReviewWeeks {
	readonly findings: readonly ArbzgWorkingTimeFinding[];
	readonly unjudged: readonly { readonly employeeId: string; readonly weeks: readonly string[] }[];
}

/**
 * Judges `employeeIds`' week of `today` and the seven before it: completed work only. The findings
 * come with acknowledgement states; beside them the weeks that could not be judged because recorded
 * work cannot be allocated to days, so no exceeded week vanishes silently.
 */
export async function judgeArbzgWorkingTimeReviewWeeks(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly today: PlainDate;
		readonly employeeIds: readonly string[];
	},
): Promise<JudgedArbzgWorkingTimeReviewWeeks> {
	const monday = mondayOf(input.today);
	const evaluations = await evaluateArbzgWorkingTime(db, {
		organizationId: input.organizationId,
		employeeIds: input.employeeIds,
		weeks: {
			from: monday.subtract({ weeks: REVIEW_PAST_WEEKS }).toString(),
			toExclusive: monday.add({ weeks: 1 }).toString(),
		},
	});
	const findings = await attachAcknowledgementStates(
		db,
		input.organizationId,
		evaluations.flatMap((evaluation) => evaluation.findings),
	);
	const unjudged = evaluations.flatMap(({ employeeId, results }) => {
		const weeks = results
			.filter((result) => result.status === "unresolvable_records")
			.map((result) => result.subjectKey);
		return weeks.length > 0 ? [{ employeeId, weeks }] : [];
	});
	return { findings, unjudged };
}

/**
 * ArbZG working-time reviews for Settings → Contracts → Reviews & Conflicts (org admins): the
 * current roster's current compliance week and the seven before it, the most recent first, with
 * the employees and weeks that could not be judged.
 */
export async function listArbzgWorkingTimeReviews(
	db: Reader,
	input: { readonly organizationId: string; readonly now: Instant },
): Promise<ArbzgWorkingTimeReviews> {
	const timezone = await loadOrganizationTimezone(db, input.organizationId);
	const { findings, unjudged } = await judgeArbzgWorkingTimeReviewWeeks(db, {
		organizationId: input.organizationId,
		today: plainDateAt(input.now, timezone),
		employeeIds: await loadCurrentRosterIds(db, input.organizationId, input.now),
	});
	const names = await employeeDisplayNames(db, input.organizationId, [
		...new Set([...findings, ...unjudged].map(({ employeeId }) => employeeId)),
	]);
	return {
		items: findings
			.map((finding) => ({ employeeName: names.get(finding.employeeId) ?? "", finding }))
			.sort(
				(a, b) =>
					b.finding.subjectKey.localeCompare(a.finding.subjectKey) ||
					a.employeeName.localeCompare(b.employeeName),
			),
		unjudged: unjudged
			.map((entry) => ({ ...entry, employeeName: names.get(entry.employeeId) ?? "" }))
			.sort((a, b) => a.employeeName.localeCompare(b.employeeName)),
	};
}

/** The findings alone. */
export async function listArbzgWorkingTimeReviewItems(
	db: Reader,
	input: { readonly organizationId: string; readonly now: Instant },
): Promise<readonly ArbzgWorkingTimeReviewItem[]> {
	return (await listArbzgWorkingTimeReviews(db, input)).items;
}
