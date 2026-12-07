"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	statutoryLegalNoteSchema,
	statutoryReasonSchema,
} from "@/lib/statutory/documenting/free-text-schema";
import {
	acknowledgeYouthSectorException,
	jarbschgSectorExceptionKinds,
} from "@/lib/statutory/youth/sector-exception-review";
import { section14Permissions } from "@/lib/statutory/youth/section-14-permissions";

// Documenting a JArbSchG statutory sector exception from Settings → Contracts → Reviews & Conflicts
// (#1993). Org admins only; the review inbox lists them (`statutory-review-actions.ts`).

const acknowledgeSchema = z
	.strictObject({
		employeeId: z.uuid("Invalid selection."),
		findingKind: z.enum(jarbschgSectorExceptionKinds),
		subjectKey: z.string().min(1).max(200),
		periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
		expectedFingerprint: z.string().min(1).max(200),
		reason: statutoryReasonSchema,
		legalNote: statutoryLegalNoteSchema.nullable().optional(),
		// #2221: the permission of § 14 JArbSchG night work rests on; other work names none.
		section14Permission: z.enum(section14Permissions).nullable().optional(),
	})
	.superRefine((input, ctx) => {
		const night = input.findingKind === "jarbschg_night_work";
		if (night === Boolean(input.section14Permission)) return;
		ctx.addIssue({
			code: "custom",
			path: ["section14Permission"],
			message: night
				? "Choose the permission of § 14 JArbSchG the night work rests on"
				: "Only night work rests on a permission of § 14 JArbSchG",
		});
	});

export type AcknowledgeYouthSectorExceptionInput = z.input<typeof acknowledgeSchema>;

export const acknowledgeYouthSectorExceptionAction = organizationAction(
	{
		name: "statutory.youthSectorExceptions.acknowledge",
		requires: "orgAdmin",
		schema: acknowledgeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep("statutory.youthSectorExceptions.acknowledge", async (db) => {
			const { expectedFingerprint, reason, legalNote, section14Permission, ...target } = input;
			const record = await acknowledgeYouthSectorException(db, {
				organizationId,
				actorUserId: actor.userId,
				now: systemClock.nowInstant(),
				target,
				expectedFingerprint,
				evidence: { reason, legalNote, section14Permission },
			});
			return { id: record.id, acknowledgedAt: record.acknowledgedAt };
		}),
);
