"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { acknowledgeArbzgWorkingTimeFinding } from "@/lib/statutory/arbzg-working-time/monitor";
import { listArbzgWorkingTimeReviews } from "@/lib/statutory/arbzg-working-time/reviews";
import {
	statutoryLegalNoteSchema,
	statutoryReasonSchema,
} from "@/lib/statutory/documenting/free-text-schema";

// § 3 ArbZG working-time average (#2128): reading the review list and acknowledging an exceeded
// week are for org admins only.

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date");

export const listArbzgWorkingTimeReviewsAction = organizationAction(
	{ name: "contracts.listArbzgWorkingTimeReviews", requires: "orgAdmin", schema: noInput },
	({ organizationId }) =>
		storeStep("contracts.listArbzgWorkingTimeReviews", (db) =>
			listArbzgWorkingTimeReviews(db, { organizationId, now: systemClock.nowInstant() }),
		),
);

export const acknowledgeArbzgWorkingTimeFindingAction = organizationAction(
	{
		name: "contracts.acknowledgeArbzgWorkingTimeFinding",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: z.uuid("Invalid identifier"),
			weekStart: isoDateSchema,
			// The finding's fingerprint as the admin saw it: figures that changed since are refused.
			expectedInputFingerprint: z.string().min(1).max(200),
			reason: statutoryReasonSchema,
			legalNote: statutoryLegalNoteSchema.nullish(),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("contracts.acknowledgeArbzgWorkingTimeFinding", async (db) => {
			const record = await acknowledgeArbzgWorkingTimeFinding(db, {
				organizationId,
				actorUserId: actor.userId,
				now: systemClock.nowInstant(),
				target: { employeeId: input.employeeId, weekStart: input.weekStart },
				expectedFingerprint: input.expectedInputFingerprint,
				evidence: { reason: input.reason, legalNote: input.legalNote },
			});
			return { id: record.id, acknowledgedAt: record.acknowledgedAt };
		}),
);
