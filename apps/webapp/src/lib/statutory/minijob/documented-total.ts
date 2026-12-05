/**
 * Documenting a month's total (#2204): what Minijob exceedances and short-term Berufsmäßigkeit
 * verifications both record. The admin documents the total they were shown; the month's figures may
 * have moved since only within one material step of it (`minijobTotalCoveredBy`, the rule that keeps
 * an acknowledgement current), else the documentation is refused as `statutory_finding_changed`.
 * Work added to a lapsed or short shift raises the total without changing the fingerprint, so the
 * fingerprint alone cannot see it. Each total documented is its own revision: documenting a risen
 * total under an unchanged fingerprint records a new acknowledgement, a retry of the same one none.
 */
import type { FreeTextEvidence, PreparedDocumentation } from "../documenting/define-documentation";
import { findingChanged } from "../documenting/refusals";
import { type MinijobMonth, minijobTotalCoveredBy } from "./minijob-months";

/** The admin's reason and legal note, and the month's total in EUR cents as they were shown it. */
export interface DocumentedTotalEvidence extends FreeTextEvidence {
	readonly shownTotalCents: number;
}

/**
 * The documentation of `month` with the total the admin was shown, or `statutory_finding_changed`
 * (on the `month` field) when the total now lies more than one step above it. `amountsCents` is the
 * evaluated breakdown as it is now, kept for the audit trail.
 */
export function documentShownTotal(
	month: Pick<MinijobMonth, "totalCents" | "materialRiseCents">,
	evidence: DocumentedTotalEvidence,
	details: {
		readonly amountsCents: Readonly<Record<string, number>>;
		readonly metadata?: Record<string, unknown>;
	},
): PreparedDocumentation {
	if (!minijobTotalCoveredBy(month, evidence.shownTotalCents)) throw findingChanged("month");
	return {
		reason: evidence.reason,
		legalNote: evidence.legalNote ?? null,
		metadata: {
			// What the acknowledgement documents: a later rise beyond it makes it stale.
			documentedTotalCents: evidence.shownTotalCents,
			amountsCents: details.amountsCents,
			...details.metadata,
		},
		revision: `total:${evidence.shownTotalCents}`,
	};
}
