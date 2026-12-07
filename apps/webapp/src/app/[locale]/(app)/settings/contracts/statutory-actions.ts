"use server";

import { Effect } from "effect";
import { z } from "zod";
import { auditedTransaction } from "@/lib/audit/audited-transaction";
import { AuditAction } from "@/lib/audit-logger";
import { plainDateAt, systemClock } from "@/lib/datetime/temporal-core";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	ARBZG_DEVIATION_REFERENCE_MAX_LENGTH,
	isArbzgDeviationWindowWeeks,
} from "@/lib/statutory/arbzg-deviation";
import { isWorkingStudentDaytimeMinute } from "@/lib/statutory/daytime-band";
import {
	type StatutoryPreferences,
	saveOrganizationStatutoryPreferences,
} from "@/lib/statutory/preferences";
import { loadStatutorySettingsOverview } from "@/lib/statutory/settings-overview";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";

// German statutory baselines (read-only) and organization warning settings (#1988), with the
// working-student weekday daytime band (#2017) and whether minor contractors are judged under
// JArbSchG (#2022), and the § 7 ArbZG averaging deviation (#2130).
// Org admins only: the overview includes EUR baselines such as the Minijob cap.

const percentSchema = z.number().int().min(1).max(100);
const daytimeMinuteSchema = z.number().refine(isWorkingStudentDaytimeMinute, {
	message: "Use whole quarter hours from 00:00 to 24:00",
});

const deviationWeeksSchema = z.number().refine(isArbzgDeviationWindowWeeks, {
	message: "Use whole weeks from 1 to 52",
});

const arbzgDeviationSchema = z.strictObject({
	agreementReference: z.string().trim().min(1).max(ARBZG_DEVIATION_REFERENCE_MAX_LENGTH),
	standardWindowWeeks: deviationWeeksSchema,
	nightWorkerWindowWeeks: deviationWeeksSchema,
});

const updateStatutoryPreferencesSchema = z
	.strictObject({
		warningThresholdPercent: percentSchema,
		criticalThresholdPercent: percentSchema,
		blockJarbschgShiftPublish: z.boolean(),
		applyJarbschgToMinorContractors: z.boolean(),
		workingStudentDaytimeStartMinute: daytimeMinuteSchema,
		workingStudentDaytimeEndMinute: daytimeMinuteSchema,
		arbzgDeviation: arbzgDeviationSchema.nullable(),
	})
	.refine((input) => input.warningThresholdPercent < input.criticalThresholdPercent, {
		message: "The warning percentage must be below the critical percentage",
		path: ["warningThresholdPercent"],
	})
	.refine(
		(input) => input.workingStudentDaytimeStartMinute < input.workingStudentDaytimeEndMinute,
		{
			message: "The daytime band must start before it ends",
			path: ["workingStudentDaytimeStartMinute"],
		},
	);

export const getStatutorySettingsAction = organizationAction(
	{ name: "contracts.getStatutorySettings", requires: "orgAdmin", schema: noInput },
	({ organizationId }) =>
		storeStep("contracts.getStatutorySettings", async (db) => {
			const timezone = await loadOrganizationTimezone(db, organizationId);
			return loadStatutorySettingsOverview(db, {
				organizationId,
				today: plainDateAt(systemClock.nowInstant(), timezone).toString(),
			});
		}),
);

function preferenceFields(preferences: StatutoryPreferences): StatutoryPreferences {
	return {
		warningThresholdPercent: preferences.warningThresholdPercent,
		criticalThresholdPercent: preferences.criticalThresholdPercent,
		blockJarbschgShiftPublish: preferences.blockJarbschgShiftPublish,
		applyJarbschgToMinorContractors: preferences.applyJarbschgToMinorContractors,
		workingStudentDaytimeStartMinute: preferences.workingStudentDaytimeStartMinute,
		workingStudentDaytimeEndMinute: preferences.workingStudentDaytimeEndMinute,
		arbzgDeviation: preferences.arbzgDeviation,
	};
}

export const updateStatutoryPreferencesAction = organizationAction(
	{
		name: "contracts.updateStatutoryPreferences",
		requires: "orgAdmin",
		schema: updateStatutoryPreferencesSchema,
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			return yield* storeStep("contracts.updateStatutoryPreferences", (db) =>
				auditedTransaction(db, async (tx, audit) => {
					const { previous, ...saved } = await saveOrganizationStatutoryPreferences(tx, {
						organizationId,
						actorUserId: actor.userId,
						...input,
					});
					// Every change is audited with what it replaced.
					await audit.record(tx, {
						action: AuditAction.STATUTORY_PREFERENCES_UPDATED,
						actorUserId: actor.userId,
						employeeId: actor.employee?.id,
						targetId: organizationId,
						targetType: "organization",
						organizationId,
						changes: { before: preferenceFields(previous), after: preferenceFields(saved) },
						metadata: {
							setting: "statutory_preferences",
							previousWasDefault: previous.isDefault,
						},
					});
					return saved;
				}),
			);
		}),
);
