/**
 * Documents an org admin's review of an ArbZG § 11 Sunday rest finding (#2123) with a reason. The
 * finding is recomputed here in the review projection (recorded work and published shifts) and its
 * own subject and fingerprint are recorded; the client's fingerprint is only a precondition, so
 * nobody documents figures they never saw. An acknowledgement documents a review: it never counts
 * as a free Sunday or a replacement day, and new worked Sundays make it stale.
 */
import type { Instant } from "@/lib/datetime/temporal-core";
import { ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	recordStatutoryAcknowledgement,
	type StatutoryAcknowledgementRecord,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { evaluateSundayRestReviewFindings } from "./views";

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
	const findings = await evaluateSundayRestReviewFindings(db, {
		organizationId: input.organizationId,
		timezone: input.timezone,
		now: input.now,
		employeeIds: [input.employeeId],
	});
	const finding = findings.find(
		(candidate) =>
			candidate.kind === input.findingKind && candidate.subjectKey === input.subjectKey,
	);
	const subject = finding ? statutoryAcknowledgementSubjectOf(finding) : null;
	if (!finding || !subject) {
		throw new ValidationError({
			message: "This Sunday rest finding is no longer open",
			field: "subjectKey",
			refusal: "sunday_rest_finding_not_open" satisfies SundayRestAcknowledgementRefusal,
		});
	}
	if (finding.inputFingerprint !== input.expectedFingerprint) {
		throw new ValidationError({
			message: "The worked Sundays changed since they were shown; review them again",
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
			workedSundays: finding.summary.used?.value ?? null,
			workableSundays: finding.summary.limit?.value ?? null,
		},
	});
}
