"use server";
import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
	ContinuousIncapacityRefused,
	loadEmployeeIncapacityReviews,
	recordContinuousIncapacityReview as recordContinuousIncapacityReviewInStore,
} from "@/lib/absences/continuous-incapacity-store";
import { systemClock } from "@/lib/datetime/temporal-core";
import { storeStep } from "@/lib/organization-action/store-step";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { findManagedEmployee } from "./managed-employee";

const reviewSchema = z.object({
	employeeId: z.string().uuid(),
	leaveYear: z.number().int().min(2000).max(2100),
	finding: z.enum(["continuous", "partly_worked", "evidence_gap"]),
	incapableThroughoutLeaveYear: z.boolean(),
	incapableThroughDeadline: z.boolean(),
	basis: z.string().max(4000),
});

/**
 * HR records its finding on an employee's continuous incapacity during a leave year (#2085). Like
 * the other leave-expiry decisions it needs an org admin. Only a confirmed continuous incapacity
 * through the 15-month deadline lets the year's German-protected unused days lapse; any other
 * finding keeps them outstanding for individual review.
 */
export const recordContinuousIncapacityReview = organizationAction(
	{
		name: "vacation.recordContinuousIncapacityReview",
		requires: "orgAdmin",
		schema: reviewSchema,
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			yield* findManagedEmployee(
				actor,
				organizationId,
				input.employeeId,
				"vacation_incapacity_review",
				"create",
			);
			const recorded = yield* storeStep(
				"vacation.recordContinuousIncapacityReview",
				(db) =>
					db.transaction(async (tx) =>
						recordContinuousIncapacityReviewInStore(tx, {
							organizationId,
							...input,
							timezone: await loadOrganizationTimezone(tx, organizationId),
							reviewedBy: actor.userId,
							reviewedAt: systemClock.nowInstant(),
						}),
					),
				{ refusal: ContinuousIncapacityRefused },
			);
			revalidatePath("/[locale]/(app)/settings/vacation", "layout");
			revalidatePath("/[locale]/(app)/absences", "page");
			revalidatePath("/[locale]/(app)/dashboard", "page");
			return recorded;
		}),
);

/** An employee's leave years under the 15-month rule and HR's findings on them (#2085). */
export const getEmployeeIncapacityReviews = organizationAction(
	{
		name: "vacation.employeeIncapacityReviews",
		requires: "orgAdmin",
		schema: z.string().uuid(),
	},
	({ actor, organizationId, input: employeeId }) =>
		Effect.gen(function* () {
			yield* findManagedEmployee(
				actor,
				organizationId,
				employeeId,
				"vacation_incapacity_review",
				"read",
			);
			return yield* storeStep("vacation.employeeIncapacityReviews", async (db) =>
				loadEmployeeIncapacityReviews(db, {
					organizationId,
					employeeId,
					timezone: await loadOrganizationTimezone(db, organizationId),
					currentDate: new Date(),
				}),
			);
		}),
);
