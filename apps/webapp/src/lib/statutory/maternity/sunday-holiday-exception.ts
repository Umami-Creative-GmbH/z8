/**
 * The Sunday and public-holiday exception (#2120, spec #2058): the work is allowed while an org admin's
 * acknowledgement documents the conditions of § 6 Abs. 1 MuSchG and its week has a work-free substitute
 * day. This module decides whether one covers a finding; `sunday-holiday-exception-review.ts` records it.
 *
 * An acknowledgement covers the finding it was given for, by its input fingerprint, like every
 * statutory acknowledgement. The substitute day is judged each time (`sunday-holiday-work.ts`): while it
 * is missing the acknowledgement documents nothing, as a stale one, and it applies again with the day.
 */
import type { DatabaseClient } from "@/lib/effect/services/database.service";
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

const sameSubject = (record: StatutoryAcknowledgementRecord, finding: StatutoryFinding) =>
	record.employeeId === finding.employeeId &&
	record.findingKind === finding.kind &&
	record.subjectKey === finding.subjectKey;

/** The acknowledgement given for a finding as it is, whether or not its week has a substitute day. */
export const sundayHolidayAcknowledgementOf = (
	finding: StatutoryFinding,
	records: readonly StatutoryAcknowledgementRecord[],
): StatutoryAcknowledgementRecord | undefined =>
	records.find(
		(record) =>
			sameSubject(record, finding) && record.inputFingerprint === finding.inputFingerprint,
	);

/** The acknowledgement that covers a finding. */
export const sundayHolidayExceptionOf = (
	finding: StatutoryFinding,
	records: readonly StatutoryAcknowledgementRecord[],
): StatutoryAcknowledgementRecord | undefined =>
	finding.exceptionUnavailable ? undefined : sundayHolidayAcknowledgementOf(finding, records);

/**
 * The findings with the state of their acknowledgements (`records`, newest first). Work outside the
 * judged days is reported only where its week takes the exception from it. There the planned work of
 * the week blocks publication too: it is what takes the substitute day, also of work already done.
 * Restricted readers are told so on that planned work (`onTakingWork`); the work reported for its week
 * alone is withheld from them, as nothing tells of it without an acknowledgement.
 */
export function coveredSundayHolidayFindings(
	work: readonly SundayHolidayWork[],
	records: readonly StatutoryAcknowledgementRecord[],
): StatutoryFinding[] {
	return work.flatMap(({ finding, onlyThroughItsWeek, substituteDayTakenBy }) => {
		const covering = sundayHolidayExceptionOf(finding, records);
		const lost = !covering && !!sundayHolidayAcknowledgementOf(finding, records);
		if (onlyThroughItsWeek && !lost) return [];
		const latest = covering ?? records.find((record) => sameSubject(record, finding));
		return [
			{
				...finding,
				blocksPublication: finding.blocksPublication || (lost && substituteDayTakenBy.length > 0),
				...(lost ? { substituteDayTakenBy } : {}),
				...(onlyThroughItsWeek ? { subjectWithheld: true } : {}),
				acknowledgement: {
					status: covering ? ("current" as const) : latest ? ("stale" as const) : ("none" as const),
					acknowledgedAt: latest?.acknowledgedAt ?? null,
					acknowledgedBy: latest?.acknowledgedBy ?? null,
					reason: latest?.reason ?? null,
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
