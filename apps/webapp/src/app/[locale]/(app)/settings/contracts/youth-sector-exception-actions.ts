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
	listOpenYouthSectorExceptions,
	type OpenYouthSectorException,
} from "@/lib/statutory/youth/sector-exception-review";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";

// JArbSchG statutory sector exceptions in Settings → Contracts → Reviews & Conflicts (#1993).
// Org admins only: the list carries the input fingerprints the acknowledgement must match.

const acknowledgeSchema = z.strictObject({
	employeeId: z.uuid("Invalid selection."),
	findingKind: z.enum(jarbschgSectorExceptionKinds),
	subjectKey: z.string().min(1).max(200),
	periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
	expectedFingerprint: z.string().min(1).max(200),
	reason: statutoryReasonSchema,
	legalNote: statutoryLegalNoteSchema.nullable().optional(),
});

export type AcknowledgeYouthSectorExceptionInput = z.input<typeof acknowledgeSchema>;

export const listYouthSectorExceptionsAction = organizationAction(
	{
		name: "statutory.youthSectorExceptions.list",
		requires: "orgAdmin",
		// "Show resolved" in Reviews & Conflicts also lists documented exceptions (#1994).
		schema: z.strictObject({ includeAcknowledged: z.boolean().optional() }),
	},
	({ organizationId, input }) =>
		storeStep(
			"statutory.youthSectorExceptions.list",
			async (db): Promise<OpenYouthSectorException[]> =>
				listOpenYouthSectorExceptions(db, {
					organizationId,
					timezone: await loadOrganizationTimezone(db, organizationId),
					now: systemClock.nowInstant(),
					includeAcknowledged: input.includeAcknowledged ?? false,
				}),
		),
);

export const acknowledgeYouthSectorExceptionAction = organizationAction(
	{
		name: "statutory.youthSectorExceptions.acknowledge",
		requires: "orgAdmin",
		schema: acknowledgeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep("statutory.youthSectorExceptions.acknowledge", async (db) => {
			const { expectedFingerprint, reason, legalNote, ...target } = input;
			const record = await acknowledgeYouthSectorException(db, {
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
