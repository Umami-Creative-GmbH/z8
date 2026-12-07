"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	statutoryLegalNoteSchema,
	statutoryReasonSchema,
} from "@/lib/statutory/documenting/free-text-schema";
import { acknowledgeMinorContractorReview } from "@/lib/statutory/youth/minor-contractor-review";

// Documenting the youth-protection review of a minor contractor from Settings → Contracts → Reviews
// & Conflicts (#2022). Org admins only; the review inbox lists them (`statutory-review-actions.ts`).

const acknowledgeSchema = z.strictObject({
	employeeId: z.uuid("Invalid selection."),
	subjectKey: z.string().min(1).max(200),
	expectedFingerprint: z.string().min(1).max(200),
	reason: statutoryReasonSchema,
	legalNote: statutoryLegalNoteSchema.nullable().optional(),
});

export type AcknowledgeMinorContractorReviewInput = z.input<typeof acknowledgeSchema>;

export const acknowledgeMinorContractorReviewAction = organizationAction(
	{
		name: "statutory.minorContractorReviews.acknowledge",
		requires: "orgAdmin",
		schema: acknowledgeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep("statutory.minorContractorReviews.acknowledge", async (db) => {
			const { expectedFingerprint, reason, legalNote, ...target } = input;
			const record = await acknowledgeMinorContractorReview(db, {
				organizationId,
				actorUserId: actor.userId,
				now: systemClock.nowInstant(),
				target,
				expectedFingerprint,
				evidence: { reason, legalNote },
			});
			return { id: record.id, acknowledgedAt: record.acknowledgedAt };
		}),
);
