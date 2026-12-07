/**
 * The § 3 ArbZG working-time average for org admins' review (#2128): the current roster's current
 * compliance week and the seven before it, completed work only. The review inbox's review list
 * (`review-list.ts`) judges them and presents each exceeded one.
 */
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { attachAcknowledgementStates } from "../acknowledgements";
import type { StatutoryFinding } from "../finding";
import { mondayOf } from "../working-student/weeks";
import {
	type ArbzgWorkingTimeAverage,
	type ArbzgWorkingTimeFinding,
	type ArbzgWorkingTimeTarget,
	evaluateArbzgWorkingTime,
	isArbzgWorkingTimeFinding,
} from "./monitor";

type Reader = Pick<DatabaseClient, "select" | "query">;

/** Weeks before the current one the review judges. */
const REVIEW_PAST_WEEKS = 7;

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

/** An exceeded week as Reviews & Conflicts shows it. */
export interface ArbzgWorkingTimeReviewDetail {
	readonly type: "arbzg_working_time_average";
	/** What the acknowledgement form submits. */
	readonly target: ArbzgWorkingTimeTarget;
	readonly average: ArbzgWorkingTimeAverage;
	/** Why the latest acknowledgement documented the week; null without one. */
	readonly acknowledgementReason: string | null;
}

/** The judged week is the window's last one (`periodStart` is the window's first day). */
export function arbzgWorkingTimeTargetOf(finding: ArbzgWorkingTimeFinding): ArbzgWorkingTimeTarget {
	return {
		employeeId: finding.employeeId,
		weekStart: parsePlainDate(finding.average.windowEnd).subtract({ days: 6 }).toString(),
	};
}

/** Null when the finding is not a working-time average's. */
export function arbzgWorkingTimeReviewDetail(
	finding: StatutoryFinding,
): ArbzgWorkingTimeReviewDetail | null {
	if (!isArbzgWorkingTimeFinding(finding)) return null;
	return {
		type: "arbzg_working_time_average",
		target: arbzgWorkingTimeTargetOf(finding),
		average: finding.average,
		acknowledgementReason: finding.acknowledgement?.reason ?? null,
	};
}
