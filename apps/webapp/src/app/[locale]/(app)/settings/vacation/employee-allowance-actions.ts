"use server";

import { Effect } from "effect";
import { z } from "zod";
import {
	EmployeeAllowanceSaveRefusal,
	saveEmployeeAllowance,
} from "@/lib/absences/employee-allowance-save";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { findManagedEmployee } from "./managed-employee";

// Checked here, so a mistyped number is a definite refusal; as a database error it would leave the
// client unsure whether the save went through.
const SIGNED_NUMBER_WITH_OPTIONAL_EXPONENT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const isNumber = (value: string) =>
	SIGNED_NUMBER_WITH_OPTIONAL_EXPONENT.test(value) && Number.isFinite(Number(value));

/** Blank leaves the amount unchanged. */
const customDaysSchema = z
	.string()
	.trim()
	.refine((value) => value === "" || isNumber(value), "Enter a number of days")
	.optional();

// Only what `vacation_adjustment.days` (numeric(5,2)) stores unrounded, so a resent save compares equal.
const SIGNED_DAYS_WITH_AT_MOST_TWO_DECIMALS = /^[+-]?(\d+(\.\d{0,2}0*)?|\.\d{1,2}0*)$/;
const adjustmentDaysSchema = z
	.string()
	.trim()
	.regex(SIGNED_DAYS_WITH_AT_MOST_TWO_DECIMALS, "Enter a number of days with at most two decimals")
	.refine((value) => Math.abs(Number(value)) < 1000, "Enter fewer than 1000 days");

const saveEmployeeAllowanceSchema = z.object({
	employeeId: z.string().min(1),
	year: z.number().int(),
	/** Null ends the employee's direct assignment. */
	policy: z.object({ policyId: z.string().min(1).nullable() }).optional(),
	customAllowance: z
		.object({ annualDays: customDaysSchema, carryoverDays: customDaysSchema })
		.optional(),
	adjustment: z
		.object({
			id: z.uuid(),
			days: adjustmentDaysSchema,
			// Trimmed here for the insert and the replay comparison alike.
			reason: z.string().trim().min(1),
		})
		.optional(),
});

/**
 * Saves an employee's direct vacation policy, custom allowance and manual adjustment for a year
 * together, or nothing of them (spec #2198).
 */
export const saveEmployeeAllowanceAction = organizationAction(
	{
		name: "vacation.saveEmployeeAllowance",
		requires: "scopedManager",
		schema: saveEmployeeAllowanceSchema,
		// Clearing stays possible; a new policy needs a current employee (#1438).
		addsEmployees: (input) => (input.policy?.policyId ? [input.employeeId] : []),
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			yield* findManagedEmployee(
				actor,
				organizationId,
				input.employeeId,
				"employee_allowance",
				"update",
			);
			return yield* storeStep(
				"vacation.saveEmployeeAllowance",
				(db) =>
					saveEmployeeAllowance(db, {
						...input,
						organizationId,
						actor: { userId: actor.userId, employeeId: actor.employee?.id ?? null },
					}),
				{ refusal: EmployeeAllowanceSaveRefusal },
			);
		}),
);
