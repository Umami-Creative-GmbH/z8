/**
 * Documents an org admin's review of an ArbZG § 11 Sunday rest finding (#2123, #2124, #2126) with a
 * reason, through the documenting command (`documenting/`): the finding is judged again by the
 * review projection (`sundayRestReviewProjection`: recorded work and published shifts) and its own
 * subject and fingerprint are recorded; the client's fingerprint is only a precondition, so nobody
 * documents figures they never saw. An acknowledgement documents a review: it never counts as a free
 * Sunday or a replacement day. Its metadata records the worked Sundays it documents: a Sunday worked
 * beyond them makes it stale, fewer worked Sundays do not. The reason for missing rest beside a
 * replacement day is the employer's technical or organizational one (§ 11 Abs. 4 ArbZG) and
 * documents that finding alone, with the free days and rest it saw.
 */
import { defineDocumentation, type FreeTextEvidence } from "../documenting/define-documentation";
import type { StatutoryDocumentationRefusal } from "../documenting/refusals";
import {
	type JudgedSundayRestFinding,
	sundayRestArrangementsOf,
	sundayRestReplacementRestDaysOf,
} from "./monitor";
import { sundayRestReviewProjection } from "./views";

export type SundayRestAcknowledgementRefusal = Extract<
	StatutoryDocumentationRefusal,
	"statutory_finding_not_found" | "statutory_finding_changed"
>;

/** What an acknowledgement of a Sunday rest finding keeps beside its reason. */
function documentedMetadata({ finding, review }: JudgedSundayRestFinding) {
	return {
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
	};
}

/** Documents one Sunday rest finding as an org admin, with a reason. */
export const acknowledgeSundayRestFinding = defineDocumentation({
	acknowledgementKind: "arbzg_sunday_rest_review",
	projection: sundayRestReviewProjection,
	// The fields these refusals named before the documenting command.
	fields: { findingNotFound: "subjectKey", findingChanged: "expectedFingerprint" },
	prepare: (_ctx, judged, { reason, legalNote }: FreeTextEvidence) => ({
		reason,
		legalNote: legalNote ?? null,
		metadata: documentedMetadata(judged),
	}),
});
