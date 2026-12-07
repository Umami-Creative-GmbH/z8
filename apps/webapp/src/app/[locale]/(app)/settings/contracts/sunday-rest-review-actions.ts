"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	statutoryLegalNoteSchema,
	statutoryReasonSchema,
} from "@/lib/statutory/documenting/free-text-schema";
import { acknowledgeSundayRestFinding } from "@/lib/statutory/sunday-rest/acknowledge";
import { sundayRestFindingKinds } from "@/lib/statutory/sunday-rest/monitor";

// Documenting an adult ArbZG § 11 Sunday rest finding in Settings → Contracts → Reviews & Conflicts
// (#2123). Org admins only.

const acknowledgeSchema = z.strictObject({
	employeeId: z.uuid("Invalid selection."),
	findingKind: z.enum(sundayRestFindingKinds),
	subjectKey: z.string().trim().min(1).max(200),
	expectedFingerprint: z.string().min(1).max(200),
	reason: statutoryReasonSchema,
	legalNote: statutoryLegalNoteSchema.nullable().optional(),
});

export type AcknowledgeSundayRestFindingInput = z.input<typeof acknowledgeSchema>;

export const acknowledgeSundayRestFindingAction = organizationAction(
	{
		name: "statutory.sundayRestReviews.acknowledge",
		requires: "orgAdmin",
		schema: acknowledgeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep("statutory.sundayRestReviews.acknowledge", async (db) => {
			const { expectedFingerprint, reason, legalNote, ...target } = input;
			const record = await acknowledgeSundayRestFinding(db, {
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
