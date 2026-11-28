"use server";
import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import {
	decideLeaveReview,
	LeaveReviewRefused,
	loadLeaveReviews,
} from "@/lib/absences/leave-review";
import { storeStep } from "@/lib/organization-action/store-step";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { findManagedEmployee } from "./managed-employee";

/**
 * The days of an employee that returned to HR review after their deadline (#2081): a timely
 * request held them and was denied, or its approved vacation cancelled, after the deadline. Like
 * the other leave-expiry decisions, reviewing them needs an org admin.
 */
export const getVacationLeaveReviews = organizationAction(
	{
		name: "vacation.getLeaveReviews",
		requires: "orgAdmin",
		schema: z.object({ employeeId: z.string().uuid() }),
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			yield* findManagedEmployee(
				actor,
				organizationId,
				input.employeeId,
				"vacation_leave_review",
				"read",
			);
			return yield* storeStep("vacation.getLeaveReviews", (db) =>
				loadLeaveReviews(db, { organizationId, employeeId: input.employeeId }),
			);
		}),
);

/**
 * HR decides one review once: keep the days outstanding, or document why expiry stands and expire
 * the days still unused. Another organization's review is not found.
 */
export const decideVacationLeaveReview = organizationAction(
	{
		name: "vacation.decideLeaveReview",
		requires: "orgAdmin",
		schema: z.object({
			reviewId: z.string().uuid(),
			decision: z.enum(["keep", "expire"]),
			basis: z.string().max(2000).nullable(),
		}),
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const decided = yield* storeStep(
				"vacation.decideLeaveReview",
				(db) =>
					db.transaction((tx) =>
						decideLeaveReview(tx, {
							organizationId,
							...input,
							decidedBy: actor.userId,
							decidedAt: systemClock.nowInstant(),
						}),
					),
				{ refusal: LeaveReviewRefused },
			);
			revalidatePath("/[locale]/(app)/settings/vacation", "layout");
			revalidatePath("/[locale]/(app)/absences", "page");
			revalidatePath("/[locale]/(app)/dashboard", "page");
			return decided;
		}),
);
