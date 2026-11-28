"use server";
import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { correctLeaveNoticeDeadline as correctLeaveNoticeDeadlineInStore } from "@/lib/absences/leave-notice-correction-store";
import { LeaveNoticeRefused } from "@/lib/absences/leave-notice-refusal";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";

const correctionSchema = z.object({
	noticeId: z.string().uuid(),
	correctedDeadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	basis: z.string().max(4000),
});

/**
 * HR confirms that a delivered leave notice of the active organization stated the wrong deadline
 * and records the corrected one (#2086). Org admin, like the other leave-expiry decisions. The
 * notice is kept as given but suspended; days it already expired are restored at once.
 */
export const correctLeaveNoticeDeadline = organizationAction(
	{ name: "vacation.correctLeaveNoticeDeadline", requires: "orgAdmin", schema: correctionSchema },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const corrected = yield* storeStep(
				"vacation.correctLeaveNoticeDeadline",
				(db) =>
					db.transaction(async (tx) =>
						correctLeaveNoticeDeadlineInStore(tx, {
							organizationId,
							...input,
							timezone: await loadOrganizationTimezone(tx, organizationId),
							confirmedBy: actor.userId,
							confirmedAt: new Date(),
						}),
					),
				{ refusal: LeaveNoticeRefused },
			);
			revalidatePath("/[locale]/(app)/settings/vacation", "layout");
			revalidatePath("/[locale]/(app)/absences", "page");
			revalidatePath("/[locale]/(app)/dashboard", "page");
			return corrected;
		}),
);
