"use server";

import { Effect } from "effect";
import { z } from "zod";
import { travelExpenseSettings } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { auditedTransaction } from "@/lib/travel-expenses/expense-audit";
import { loadReceiptExceptionsAllowed } from "@/lib/travel-expenses/receipt-exception-read";
import { revalidateExpenseSettings } from "./expense-settings-effects";

/**
 * Whether employees may submit an explained missing-receipt exception (#604).
 * Only org admins change it; submitted reports keep the exceptions they were
 * submitted with.
 */

export interface ReceiptExceptionSettings {
	missingReceiptExceptionsAllowed: boolean;
}

export const getReceiptExceptionSettings = organizationAction(
	{ name: "travelExpenses.getReceiptExceptions", requires: "orgAdmin", schema: noInput },
	({ organizationId }) =>
		Effect.gen(function* () {
			const allowed = yield* storeStep(
				"travelExpenses.getReceiptExceptions",
				(database) => loadReceiptExceptionsAllowed(database, organizationId),
				{ failure: "Failed to load the missing-receipt setting" },
			);
			return { missingReceiptExceptionsAllowed: allowed } satisfies ReceiptExceptionSettings;
		}),
);

export const saveReceiptExceptionSettings = organizationAction(
	{
		name: "travelExpenses.saveReceiptExceptions",
		requires: "orgAdmin",
		schema: z.object(
			{ missingReceiptExceptionsAllowed: z.boolean({ error: "Invalid setting" }) },
			"Invalid setting",
		),
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const allowed = input.missingReceiptExceptionsAllowed;
			const now = new Date();
			yield* storeStep(
				"travelExpenses.saveReceiptExceptions",
				(database) =>
					auditedTransaction(database, async (tx, audit) => {
						await tx
							.insert(travelExpenseSettings)
							.values({
								organizationId,
								missingReceiptExceptionsAllowed: allowed,
								updatedAt: now,
								updatedBy: actor.userId,
							})
							// Only this setting; the other columns belong to other settings.
							.onConflictDoUpdate({
								target: travelExpenseSettings.organizationId,
								set: {
									missingReceiptExceptionsAllowed: allowed,
									updatedAt: now,
									updatedBy: actor.userId,
								},
							});
						await audit.record(tx, {
							action: AuditAction.TRAVEL_EXPENSE_RECEIPT_EXCEPTIONS_CHANGED,
							organizationId,
							actorUserId: actor.userId,
							targetType: "organization",
							targetId: organizationId,
							metadata: { missingReceiptExceptionsAllowed: allowed },
							timestamp: now,
						});
					}),
				{ failure: "Failed to save the missing-receipt setting" },
			);
			yield* revalidateExpenseSettings();
			return { missingReceiptExceptionsAllowed: allowed } satisfies ReceiptExceptionSettings;
		}),
);
