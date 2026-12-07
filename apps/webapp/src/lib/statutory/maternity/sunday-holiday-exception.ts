/**
 * The Sunday and public-holiday exception (#2120, spec #2058): the work is allowed while an org admin's
 * acknowledgement documents the conditions of § 6 Abs. 1 MuSchG and its week has a work-free substitute
 * day. This module decides whether one covers a finding; `sunday-holiday-exception-review.ts` records it.
 *
 * An acknowledgement covers the finding it was given for, by its input fingerprint, like every
 * statutory acknowledgement. The substitute day is judged each time (`sunday-holiday-work.ts`): while it
 * is missing the acknowledgement documents nothing, and it applies again with the day. Scheduling is told
 * only whether one is current; for review it then no longer applies (`sundayHolidayReviewStatus`).
 *
 * Recorded work belongs to the shift it matches now, which may be deleted, edited away, or saved over it
 * later, and with it changes the finding's subject. What was acknowledged for that work goes with it.
 */
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { StatutoryAcknowledgementReviewStatus } from "../acknowledgement-history";
import type { StatutoryAcknowledgementKind } from "../acknowledgement-kinds";
import {
	listStatutoryAcknowledgements,
	type StatutoryAcknowledgementRecord,
} from "../acknowledgements";
import type { StatutoryFinding } from "../finding";
import type { SundayHolidayWork } from "./sunday-holiday-work";
import { withoutBoundValues } from "./value-free-failure";

type Reader = Pick<DatabaseClient, "select">;

export const MATERNITY_SUNDAY_HOLIDAY_EXCEPTION =
	"maternity_sunday_holiday_exception" satisfies StatutoryAcknowledgementKind;

/** Whether a Sunday or holiday exception may be acknowledged for a finding. */
export const isSundayHolidayExceptionFinding = (finding: StatutoryFinding) =>
	finding.acknowledgementKind === MATERNITY_SUNDAY_HOLIDAY_EXCEPTION;

/**
 * Whether an acknowledgement documents the finding, for org-admin review. While its week has no
 * substitute day nothing can be acknowledged, so an earlier one no longer applies and is never
 * `stale`, which asks to acknowledge again (#2196).
 */
export function sundayHolidayReviewStatus(
	finding: StatutoryFinding,
): StatutoryAcknowledgementReviewStatus {
	const status = finding.acknowledgement?.status ?? "none";
	return finding.exceptionUnavailable && status !== "none" ? "no_longer_applies" : status;
}

const sameSubject = (record: StatutoryAcknowledgementRecord, finding: StatutoryFinding) =>
	record.employeeId === finding.employeeId &&
	record.findingKind === finding.kind &&
	record.subjectKey === finding.subjectKey;

interface Documentation {
	/** All of the work, whether or not its week has a substitute day. */
	readonly whole: boolean;
	/** Newest first. */
	readonly records: readonly StatutoryAcknowledgementRecord[];
}

/**
 * The acknowledgements that document a finding as it is, or the recorded work of it that belonged to
 * another shift, or to none, when they were given (`documentedBy`), of each work the newest.
 */
function documentationOf(
	{ finding, recordedWork, documentedBy }: SundayHolidayWork,
	records: readonly StatutoryAcknowledgementRecord[],
): Documentation {
	const own = records.find(
		(record) =>
			sameSubject(record, finding) && record.inputFingerprint === finding.inputFingerprint,
	);
	if (own) return { whole: true, records: [own] };
	const documented = new Set<string>();
	const documenting = records.filter((record) => {
		const added = documentedBy(record).filter((ref) => !documented.has(ref));
		for (const ref of added) documented.add(ref);
		return added.length > 0;
	});
	return {
		whole: recordedWork?.every((ref) => documented.has(ref)) ?? false,
		records: documenting,
	};
}

/**
 * The findings with the state of their acknowledgements (`records`, newest first). Work outside the
 * judged days is reported only where its week takes the exception from it. There the planned work of
 * the week blocks publication too: it is what takes the substitute day, also of work already done
 * (`blocksForSubstituteDayAlone`). Restricted readers are told so on that planned work (`onTakingWork`); the work reported for its week
 * alone is withheld from them, as nothing tells of it without an acknowledgement.
 */
export function coveredSundayHolidayFindings(
	work: readonly SundayHolidayWork[],
	records: readonly StatutoryAcknowledgementRecord[],
): StatutoryFinding[] {
	return work.flatMap((found) => {
		const { finding, onlyThroughItsWeek, substituteDayTakenBy } = found;
		const documentation = documentationOf(found, records);
		const covered = documentation.whole && !finding.exceptionUnavailable;
		// Of work documented in part, that part keeps its substitute day.
		const lost = documentation.records.length > 0 && (finding.exceptionUnavailable ?? false);
		if (onlyThroughItsWeek && !lost) return [];
		const taken = lost && substituteDayTakenBy.length > 0;
		const latest =
			(covered ? documentation.records[0] : undefined) ??
			records.find((record) => sameSubject(record, finding)) ??
			documentation.records[0];
		return [
			{
				...finding,
				blocksPublication: finding.blocksPublication || taken,
				...(taken && !finding.blocksPublication ? { blocksForSubstituteDayAlone: true } : {}),
				...(lost ? { substituteDayTakenBy } : {}),
				...(onlyThroughItsWeek ? { subjectWithheld: true } : {}),
				acknowledgement: {
					status: covered ? ("current" as const) : latest ? ("stale" as const) : ("none" as const),
					acknowledgedAt: latest?.acknowledgedAt ?? null,
					acknowledgedBy: latest?.acknowledgedBy ?? null,
					reason: latest?.reason ?? null,
					recordIds: documentation.records.map(({ id }) => id),
				},
			},
		];
	});
}

/** The Sunday and holiday acknowledgements of the employees, newest first. */
export async function loadSundayHolidayAcknowledgements(
	db: Reader,
	input: { readonly organizationId: string; readonly employeeIds: readonly string[] },
): Promise<StatutoryAcknowledgementRecord[]> {
	if (input.employeeIds.length === 0) return [];
	return withoutBoundValues("loadSundayHolidayAcknowledgements", () =>
		listStatutoryAcknowledgements(db, {
			organizationId: input.organizationId,
			// Sorted, so callers passing the same employees share one memoized read.
			employeeIds: [...new Set(input.employeeIds)].sort(),
			kind: MATERNITY_SUNDAY_HOLIDAY_EXCEPTION,
		}),
	);
}

/** `coveredSundayHolidayFindings` with the acknowledgements stored for the employees. */
export async function withSundayHolidayExceptions(
	db: Reader,
	organizationId: string,
	work: readonly SundayHolidayWork[],
): Promise<StatutoryFinding[]> {
	return coveredSundayHolidayFindings(
		work,
		await loadSundayHolidayAcknowledgements(db, {
			organizationId,
			employeeIds: work.map(({ finding }) => finding.employeeId),
		}),
	);
}
