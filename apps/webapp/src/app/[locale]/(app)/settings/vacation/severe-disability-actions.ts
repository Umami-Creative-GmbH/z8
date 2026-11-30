"use server";

import { Effect } from "effect";
import { z } from "zod";
import {
	changeSevereDisabilityPeriod as changePeriod,
	readSevereDisabilityStatus,
	recordSevereDisabilityPeriod as recordPeriod,
	removeSevereDisabilityPeriod as removePeriod,
	setSevereDisabilityAlreadyGrantedDays as setAlreadyGrantedDays,
} from "@/lib/absences/severe-disability/severe-disability";
import { SevereDisabilityRefusal } from "@/lib/absences/severe-disability/types";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";

/*
 * The severe disability record (#2138, spec #2062). Every action needs only a
 * membership: the module resolves the dedicated severe disability permission
 * itself, so a custom role can grant it to someone who is no org admin.
 * Without it the read returns null and every write is refused.
 */

const dateSchema = z.string().max(10);
const datesSchema = {
	employeeId: z.string().uuid(),
	validFrom: dateSchema,
	validUntil: dateSchema.nullable(),
};

/** The employee's periods and their history, or null without the permission. */
export const getSevereDisabilityStatus = organizationAction(
	{ name: "vacation.severeDisabilityStatus", requires: "member", schema: z.string().uuid() },
	({ actor, organizationId, input: employeeId }) =>
		storeStep("vacation.severeDisabilityStatus", (database) =>
			readSevereDisabilityStatus(
				{ organizationId, actorUserId: actor.userId, employeeId },
				{ database },
			),
		),
);

export const recordSevereDisabilityPeriod = organizationAction(
	{
		name: "vacation.recordSevereDisabilityPeriod",
		requires: "member",
		schema: z.strictObject(datesSchema),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"vacation.recordSevereDisabilityPeriod",
			(database) =>
				recordPeriod({ organizationId, actorUserId: actor.userId, ...input }, { database }),
			{ refusal: SevereDisabilityRefusal },
		),
);

export const changeSevereDisabilityPeriod = organizationAction(
	{
		name: "vacation.changeSevereDisabilityPeriod",
		requires: "member",
		schema: z.strictObject({ ...datesSchema, periodId: z.string().uuid() }),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"vacation.changeSevereDisabilityPeriod",
			(database) =>
				changePeriod({ organizationId, actorUserId: actor.userId, ...input }, { database }),
			{ refusal: SevereDisabilityRefusal },
		).pipe(Effect.as({ changed: true })),
);

export const removeSevereDisabilityPeriod = organizationAction(
	{
		name: "vacation.removeSevereDisabilityPeriod",
		requires: "member",
		schema: z.strictObject({ employeeId: z.string().uuid(), periodId: z.string().uuid() }),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"vacation.removeSevereDisabilityPeriod",
			(database) =>
				removePeriod({ organizationId, actorUserId: actor.userId, ...input }, { database }),
			{ refusal: SevereDisabilityRefusal },
		).pipe(Effect.as({ removed: true })),
);

/** States the § 208 days a leave year's custom allowance or adjustments already include (#2140). */
export const setSevereDisabilityAlreadyGrantedDays = organizationAction(
	{
		name: "vacation.setSevereDisabilityAlreadyGrantedDays",
		requires: "member",
		schema: z.strictObject({
			employeeId: z.string().uuid(),
			leaveYear: z.number().int(),
			days: z.number(),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"vacation.setSevereDisabilityAlreadyGrantedDays",
			(database) =>
				setAlreadyGrantedDays(
					{ organizationId, actorUserId: actor.userId, ...input },
					{ database },
				),
			{ refusal: SevereDisabilityRefusal },
		).pipe(Effect.as({ saved: true })),
);
