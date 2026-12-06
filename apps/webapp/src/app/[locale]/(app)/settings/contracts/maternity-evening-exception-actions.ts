"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	acknowledgeEveningException,
	listEveningExceptions,
} from "@/lib/statutory/maternity/evening-exception-review";

// Maternity evening exceptions in Settings → Contracts → Reviews & Conflicts (#2119, spec #2058). Org
// admins only. Strict schemas: the confirmed conditions and the application date, never a note,
// a reason or any health detail. The module judges, records and audits in one transaction.

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date");

export const listEveningExceptionsAction = organizationAction(
	{
		name: "maternityProtection.eveningExceptions.list",
		requires: "orgAdmin",
		// "Show resolved" in Reviews & Conflicts also lists documented exceptions.
		schema: z.strictObject({ includeAcknowledged: z.boolean().optional() }),
	},
	({ organizationId, input }) =>
		storeStep("maternityProtection.eveningExceptions.list", (db) =>
			listEveningExceptions(db, {
				organizationId,
				now: systemClock.nowInstant(),
				includeAcknowledged: input.includeAcknowledged ?? false,
			}),
		),
);

export const acknowledgeEveningExceptionAction = organizationAction(
	{
		name: "maternityProtection.eveningExceptions.acknowledge",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: z.uuid("Invalid identifier"),
			subjectKey: z.string().min(1).max(200),
			periodStart: isoDateSchema,
			expectedFingerprint: z.string().min(1).max(200),
			willingness: z.boolean(),
			medicalClearance: z.boolean(),
			loneWorkRiskRuledOut: z.boolean(),
			applicationReceivedOn: isoDateSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.eveningExceptions.acknowledge", async (db) => {
			const { employeeId, subjectKey, periodStart, expectedFingerprint, ...conditions } = input;
			const record = await acknowledgeEveningException(db, {
				organizationId,
				actorUserId: actor.userId,
				now: systemClock.nowInstant(),
				target: { employeeId, subjectKey, periodStart },
				expectedFingerprint,
				evidence: conditions,
			});
			return { id: record.id };
		}),
);
