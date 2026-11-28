"use server";
import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
	HistoricalLeaveLossReviewRefused,
	loadHistoricalLeaveLosses,
	reviewHistoricalLeaveLoss as recordHistoricalLeaveLossReview,
} from "@/lib/absences/historical-leave-loss";
import { systemClock } from "@/lib/datetime/temporal-core";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";

/**
 * Identifiable leave of the active organization's employees lost before its earning policy was
 * classified, with HR's decisions (#2087). Like policy designations, the review needs an org admin.
 */
export const listHistoricalLeaveLosses = organizationAction(
	{ name: "vacation.listHistoricalLeaveLosses", requires: "orgAdmin", schema: noInput },
	({ organizationId }) =>
		storeStep("vacation.listHistoricalLeaveLosses", (db) =>
			loadHistoricalLeaveLosses(db, { organizationId }),
		),
);

const reviewSchema = z.object({
	lossKey: z.string().min(1).max(200),
	/** The days HR was shown; a loss that changed since is refused. */
	lostDays: z.number().nonnegative().optional(),
	decision: z.enum(["restored", "expiry_stands"]),
	reason: z.string().max(2000).nullable(),
});

/**
 * HR restores one historical loss to its earning year, which makes the days requestable at once,
 * or documents why its expiry stands. Each loss is decided once.
 */
export const reviewHistoricalLeaveLoss = organizationAction(
	{ name: "vacation.reviewHistoricalLeaveLoss", requires: "orgAdmin", schema: reviewSchema },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const reviewed = yield* storeStep(
				"vacation.reviewHistoricalLeaveLoss",
				(db) =>
					recordHistoricalLeaveLossReview(db, {
						organizationId,
						...input,
						decidedBy: actor.userId,
						decidedAt: systemClock.nowInstant(),
					}),
				{ refusal: HistoricalLeaveLossReviewRefused },
			);
			if (reviewed.decision === "restored") {
				revalidatePath("/[locale]/(app)/absences", "page");
				revalidatePath("/[locale]/(app)/team/absences", "page");
				revalidatePath("/[locale]/(app)/dashboard", "page");
			}
			revalidatePath("/[locale]/(app)/settings/vacation", "layout");
			return reviewed;
		}),
);
