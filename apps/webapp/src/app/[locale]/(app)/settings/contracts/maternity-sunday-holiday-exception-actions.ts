"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { arbzgSundayGrounds } from "@/lib/statutory/maternity/protection-record-kinds";
import {
	acknowledgeSundayHolidayException,
	listSundayHolidayExceptions,
} from "@/lib/statutory/maternity/sunday-holiday-exception-review";

// Maternity Sunday and public-holiday exceptions in Settings → Contracts → Reviews & Conflicts (#2120,
// spec #2058). Org admins only. Strict schemas: the confirmed conditions and the ground, never a note,
// a reason or any health detail. The module judges, records and audits in one transaction.

export const listSundayHolidayExceptionsAction = organizationAction(
	{
		name: "maternityProtection.sundayHolidayExceptions.list",
		requires: "orgAdmin",
		// "Show resolved" in Reviews & Conflicts also lists documented exceptions.
		schema: z.strictObject({ includeAcknowledged: z.boolean().optional() }),
	},
	({ organizationId, input }) =>
		storeStep("maternityProtection.sundayHolidayExceptions.list", (db) =>
			listSundayHolidayExceptions(db, {
				organizationId,
				now: systemClock.nowInstant(),
				includeAcknowledged: input.includeAcknowledged ?? false,
			}),
		),
);

export const acknowledgeSundayHolidayExceptionAction = organizationAction(
	{
		name: "maternityProtection.sundayHolidayExceptions.acknowledge",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: z.uuid("Invalid identifier"),
			subjectKey: z.string().min(1).max(200),
			periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date"),
			expectedFingerprint: z.string().min(1).max(200),
			willingness: z.boolean(),
			loneWorkRiskRuledOut: z.boolean(),
			arbzgGround: z.enum(arbzgSundayGrounds),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.sundayHolidayExceptions.acknowledge", async (db) => {
			const { employeeId, subjectKey, periodStart, expectedFingerprint, ...conditions } = input;
			const record = await acknowledgeSundayHolidayException(db, {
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
