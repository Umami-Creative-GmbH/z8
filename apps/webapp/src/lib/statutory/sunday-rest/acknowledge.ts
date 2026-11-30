/**
 * Documents an org admin's review of an ArbZG § 11 Sunday rest finding (#2123, #2124, #2126) with a reason. The
 * finding is recomputed here in the review projection (recorded work and published shifts) and its
 * own subject and fingerprint are recorded; the client's fingerprint is only a precondition, so
 * nobody documents figures they never saw. An acknowledgement documents a review: it never counts
 * as a free Sunday or a replacement day. Its metadata records the worked Sundays it documents: a
 * Sunday worked beyond them makes it stale, fewer worked Sundays do not. The reason for missing rest
 * beside a replacement day is the employer's technical or organizational one (§ 11 Abs. 4 ArbZG) and
 * documents that finding alone, with the free days and rest it saw.
 */
import type { Instant } from "@/lib/datetime/temporal-core";
import { ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	recordStatutoryAcknowledgement,
	type StatutoryAcknowledgementRecord,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { sundayRestArrangementsOf, sundayRestReplacementRestDaysOf } from "./monitor";
import { judgeSundayRestReviewFindings } from "./views";

export type SundayRestAcknowledgementRefusal =
	| "sunday_rest_finding_not_open"
	| "sunday_rest_finding_changed";

export async function acknowledgeSundayRestFinding(
	db: Pick<DatabaseClient, "select" | "query" | "insert">,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly actorUserId: string;
		readonly employeeId: string;
		readonly findingKind: string;
		readonly subjectKey: string;
		/** The finding's fingerprint as the admin was shown it. */
		readonly expectedFingerprint: string;
		readonly reason: string;
		readonly legalNote?: string | null;
		readonly now: Instant;
	},
): Promise<StatutoryAcknowledgementRecord> {
	const judged = await judgeSundayRestReviewFindings(db, {
		organizationId: input.organizationId,
		timezone: input.timezone,
		now: input.now,
		employeeIds: [input.employeeId],
	});
	const { finding, review } =
		judged.find(
			({ finding: candidate }) =>
				candidate.kind === input.findingKind && candidate.subjectKey === input.subjectKey,
		) ?? {};
	const subject = finding ? statutoryAcknowledgementSubjectOf(finding) : null;
	if (!finding || review === undefined || !subject) {
		throw new ValidationError({
			message: "This Sunday rest finding is no longer open",
			field: "subjectKey",
			refusal: "sunday_rest_finding_not_open" satisfies SundayRestAcknowledgementRefusal,
		});
	}
	if (finding.inputFingerprint !== input.expectedFingerprint) {
		throw new ValidationError({
			message: "What this finding rests on changed since it was shown; review it again",
			field: "expectedFingerprint",
			refusal: "sunday_rest_finding_changed" satisfies SundayRestAcknowledgementRefusal,
		});
	}
	return recordStatutoryAcknowledgement(db, {
		...subject,
		organizationId: input.organizationId,
		actorUserId: input.actorUserId,
		inputFingerprint: finding.inputFingerprint,
		reason: input.reason,
		legalNote: input.legalNote ?? null,
		metadata: {
			subjectKey: finding.subjectKey,
			severity: finding.severity,
			provisional: finding.provisional ?? false,
			...(finding.kind === "arbzg_replacement_rest_adjacency"
				? { replacementDays: sundayRestReplacementRestDaysOf(finding) }
				: {
						workedSundays: finding.summary.used?.value ?? null,
						workableSundays: finding.summary.limit?.value ?? null,
					}),
			// The legal basis it was reviewed under. For the record: a review follows the figures.
			legalReference: finding.legalReference,
			arrangements: sundayRestArrangementsOf(finding),
			// What an annual review documents: a worked Sunday beyond these makes it stale.
			...review,
		},
	});
}
