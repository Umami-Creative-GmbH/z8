import { eq } from "drizzle-orm";
import { organizationStatutoryPreference } from "@/db/schema";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import { ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	DEFAULT_WORKING_STUDENT_DAYTIME_END_MINUTE,
	DEFAULT_WORKING_STUDENT_DAYTIME_START_MINUTE,
	isWorkingStudentDaytimeMinute,
} from "./daytime-band";

/**
 * Organization statutory preferences: warning tiers (percentages of a statutory cap, 1..100,
 * warning < critical), the JArbSchG shift-publish block, whether minor contractors are judged
 * under JArbSchG, the working-student daytime band and the § 7 ArbZG averaging deviation.
 */

/** Longest agreement reference stored. */
export const ARBZG_DEVIATION_REFERENCE_MAX_LENGTH = 500;
/** § 7 deviation windows are whole weeks from 1 through 52. */
export const ARBZG_DEVIATION_MIN_WEEKS = 1;
export const ARBZG_DEVIATION_MAX_WEEKS = 52;

/**
 * A § 7 Abs. 1 Nr. 1 b / Abs. 2 ArbZG deviation (#2130): a collective or works agreement that sets
 * other averaging windows than § 3 (24 weeks) and § 6 Abs. 2 (4 weeks for night workers).
 */
export interface ArbzgAveragingDeviation {
	/** The collective or works agreement and its enabling clause, e.g. "MTV Metall NRW, § 3 Nr. 2". */
	readonly agreementReference: string;
	/** Whole weeks, 1..52: the standard rule and the night-worker fallback to it. */
	readonly standardWindowWeeks: number;
	/** Whole weeks, 1..52: night workers whose window holds night work. */
	readonly nightWorkerWindowWeeks: number;
}

/** Whether `weeks` is a valid § 7 deviation window length. */
export function isArbzgDeviationWindowWeeks(weeks: number): boolean {
	return (
		Number.isInteger(weeks) &&
		weeks >= ARBZG_DEVIATION_MIN_WEEKS &&
		weeks <= ARBZG_DEVIATION_MAX_WEEKS
	);
}

export interface StatutoryPreferences {
	readonly warningThresholdPercent: number;
	readonly criticalThresholdPercent: number;
	/** When true, JArbSchG hard-limit breaches block shift publication (never clock-in/out). */
	readonly blockJarbschgShiftPublish: boolean;
	/**
	 * When true, External Contractor days of minors are judged by the JArbSchG monitor like
	 * employee days (§ 1 Abs. 1 Nr. 3 JArbSchG); when false (default), each minor contractor
	 * engagement is flagged for review instead (#2022). Other monitors never judge contractors.
	 */
	readonly applyJarbschgToMinorContractors: boolean;
	/**
	 * Weekday daytime that counts against the working students' 20-hour lecture-week rule
	 * (§ 6 Abs. 1 Nr. 3 SGB V), as minutes after local midnight: `[start, end)`, whole quarter
	 * hours, 0 ≤ start < end ≤ 1440. Work outside it (evenings, nights) does not count.
	 */
	readonly workingStudentDaytimeStartMinute: number;
	readonly workingStudentDaytimeEndMinute: number;
	/** The § 7 ArbZG averaging deviation; null: the statutory windows apply. */
	readonly arbzgDeviation: ArbzgAveragingDeviation | null;
}

export interface LoadedStatutoryPreferences extends StatutoryPreferences {
	/** True when the organization never saved preferences and the defaults apply. */
	readonly isDefault: boolean;
}

export const DEFAULT_STATUTORY_PREFERENCES: StatutoryPreferences = Object.freeze({
	warningThresholdPercent: 80,
	criticalThresholdPercent: 95,
	blockJarbschgShiftPublish: false,
	applyJarbschgToMinorContractors: false,
	workingStudentDaytimeStartMinute: DEFAULT_WORKING_STUDENT_DAYTIME_START_MINUTE,
	workingStudentDaytimeEndMinute: DEFAULT_WORKING_STUDENT_DAYTIME_END_MINUTE,
	arbzgDeviation: null,
});

export type StatutoryPreferenceRefusal =
	| "statutory_percent_out_of_range"
	| "statutory_warning_not_below_critical"
	| "statutory_daytime_band_out_of_range"
	| "statutory_daytime_band_start_not_before_end"
	| "statutory_arbzg_deviation_reference_invalid"
	| "statutory_arbzg_deviation_weeks_out_of_range";

/**
 * The preference columns, read when a query runs rather than when the module loads: services far
 * from statutory work import this module, and their unit tests mock `@/db/schema` without it.
 */
const preferenceColumns = () => ({
	warningThresholdPercent: organizationStatutoryPreference.warningThresholdPercent,
	criticalThresholdPercent: organizationStatutoryPreference.criticalThresholdPercent,
	blockJarbschgShiftPublish: organizationStatutoryPreference.blockJarbschgShiftPublish,
	applyJarbschgToMinorContractors: organizationStatutoryPreference.applyJarbschgToMinorContractors,
	workingStudentDaytimeStartMinute:
		organizationStatutoryPreference.workingStudentDaytimeStartMinute,
	workingStudentDaytimeEndMinute: organizationStatutoryPreference.workingStudentDaytimeEndMinute,
	arbzgDeviationAgreementReference:
		organizationStatutoryPreference.arbzgDeviationAgreementReference,
	arbzgDeviationStandardWindowWeeks:
		organizationStatutoryPreference.arbzgDeviationStandardWindowWeeks,
	arbzgDeviationNightWorkerWindowWeeks:
		organizationStatutoryPreference.arbzgDeviationNightWorkerWindowWeeks,
});

/** The stored deviation columns; the table's check keeps them all set or all null. */
function deviationOf(row: {
	arbzgDeviationAgreementReference: string | null;
	arbzgDeviationStandardWindowWeeks: number | null;
	arbzgDeviationNightWorkerWindowWeeks: number | null;
}): ArbzgAveragingDeviation | null {
	const {
		arbzgDeviationAgreementReference: agreementReference,
		arbzgDeviationStandardWindowWeeks: standardWindowWeeks,
		arbzgDeviationNightWorkerWindowWeeks: nightWorkerWindowWeeks,
	} = row;
	if (
		agreementReference === null ||
		standardWindowWeeks === null ||
		nightWorkerWindowWeeks === null
	) {
		return null;
	}
	return { agreementReference, standardWindowWeeks, nightWorkerWindowWeeks };
}

function deviationColumnsOf(deviation: ArbzgAveragingDeviation | null) {
	return {
		arbzgDeviationAgreementReference: deviation?.agreementReference ?? null,
		arbzgDeviationStandardWindowWeeks: deviation?.standardWindowWeeks ?? null,
		arbzgDeviationNightWorkerWindowWeeks: deviation?.nightWorkerWindowWeeks ?? null,
	};
}

type PreferenceRow = Pick<
	typeof organizationStatutoryPreference.$inferSelect,
	keyof ReturnType<typeof preferenceColumns>
>;

function storedPreferencesOf(row: PreferenceRow): LoadedStatutoryPreferences {
	return {
		warningThresholdPercent: row.warningThresholdPercent,
		criticalThresholdPercent: row.criticalThresholdPercent,
		blockJarbschgShiftPublish: row.blockJarbschgShiftPublish,
		applyJarbschgToMinorContractors: row.applyJarbschgToMinorContractors,
		workingStudentDaytimeStartMinute: row.workingStudentDaytimeStartMinute,
		workingStudentDaytimeEndMinute: row.workingStudentDaytimeEndMinute,
		arbzgDeviation: deviationOf(row),
		isDefault: false,
	};
}

export async function loadOrganizationStatutoryPreferences(
	db: Pick<DatabaseClient, "select">,
	organizationId: string,
): Promise<LoadedStatutoryPreferences> {
	const [row] = await db
		.select(preferenceColumns())
		.from(organizationStatutoryPreference)
		.where(eq(organizationStatutoryPreference.organizationId, organizationId))
		.limit(1);
	if (!row) return { ...DEFAULT_STATUTORY_PREFERENCES, isDefault: true };
	return storedPreferencesOf(row);
}

/** Validates tiers, the daytime band and the § 7 deviation; throws a `ValidationError` with a `StatutoryPreferenceRefusal`. */
export function validateStatutoryPreferences(input: StatutoryPreferences): void {
	for (const [field, value] of [
		["warningThresholdPercent", input.warningThresholdPercent],
		["criticalThresholdPercent", input.criticalThresholdPercent],
	] as const) {
		if (!Number.isInteger(value) || value < 1 || value > 100) {
			throw new ValidationError({
				message: "Warning percentages must be whole numbers from 1 to 100",
				field,
				value,
				refusal: "statutory_percent_out_of_range" satisfies StatutoryPreferenceRefusal,
			});
		}
	}
	if (input.warningThresholdPercent >= input.criticalThresholdPercent) {
		throw new ValidationError({
			message: "The warning percentage must be below the critical percentage",
			field: "warningThresholdPercent",
			value: input.warningThresholdPercent,
			refusal: "statutory_warning_not_below_critical" satisfies StatutoryPreferenceRefusal,
		});
	}
	for (const [field, value] of [
		["workingStudentDaytimeStartMinute", input.workingStudentDaytimeStartMinute],
		["workingStudentDaytimeEndMinute", input.workingStudentDaytimeEndMinute],
	] as const) {
		if (!isWorkingStudentDaytimeMinute(value)) {
			throw new ValidationError({
				message: "The daytime band must use whole quarter hours from 00:00 to 24:00",
				field,
				value,
				refusal: "statutory_daytime_band_out_of_range" satisfies StatutoryPreferenceRefusal,
			});
		}
	}
	if (input.workingStudentDaytimeStartMinute >= input.workingStudentDaytimeEndMinute) {
		throw new ValidationError({
			message: "The daytime band must start before it ends",
			field: "workingStudentDaytimeStartMinute",
			value: input.workingStudentDaytimeStartMinute,
			refusal: "statutory_daytime_band_start_not_before_end" satisfies StatutoryPreferenceRefusal,
		});
	}
	if (input.arbzgDeviation !== null) validateArbzgDeviation(input.arbzgDeviation);
}

function validateArbzgDeviation(deviation: ArbzgAveragingDeviation): void {
	const reference =
		typeof deviation.agreementReference === "string" ? deviation.agreementReference.trim() : "";
	if (reference.length === 0 || reference.length > ARBZG_DEVIATION_REFERENCE_MAX_LENGTH) {
		throw new ValidationError({
			message:
				"Name the collective or works agreement and its enabling clause (up to 500 characters)",
			field: "arbzgDeviation.agreementReference",
			value: deviation.agreementReference,
			refusal: "statutory_arbzg_deviation_reference_invalid" satisfies StatutoryPreferenceRefusal,
		});
	}
	for (const [field, value] of [
		["arbzgDeviation.standardWindowWeeks", deviation.standardWindowWeeks],
		["arbzgDeviation.nightWorkerWindowWeeks", deviation.nightWorkerWindowWeeks],
	] as const) {
		if (!isArbzgDeviationWindowWeeks(value)) {
			throw new ValidationError({
				message: "Averaging windows must be whole weeks from 1 to 52",
				field,
				value,
				refusal:
					"statutory_arbzg_deviation_weeks_out_of_range" satisfies StatutoryPreferenceRefusal,
			});
		}
	}
}

/**
 * Org-admin write; the caller authorizes (`organizationAction` with `requires: "orgAdmin"`).
 * Returns the stored preferences and the ones they replaced (for the audit log): concurrent saves
 * of one organization take turns, so each returns the preferences it actually replaced.
 */
export async function saveOrganizationStatutoryPreferences(
	db: Pick<DatabaseClient, "transaction">,
	input: StatutoryPreferences & { organizationId: string; actorUserId: string },
): Promise<LoadedStatutoryPreferences & { readonly previous: LoadedStatutoryPreferences }> {
	validateStatutoryPreferences(input);
	const preferences: StatutoryPreferences = {
		warningThresholdPercent: input.warningThresholdPercent,
		criticalThresholdPercent: input.criticalThresholdPercent,
		blockJarbschgShiftPublish: input.blockJarbschgShiftPublish,
		applyJarbschgToMinorContractors: input.applyJarbschgToMinorContractors,
		workingStudentDaytimeStartMinute: input.workingStudentDaytimeStartMinute,
		workingStudentDaytimeEndMinute: input.workingStudentDaytimeEndMinute,
		arbzgDeviation: input.arbzgDeviation && {
			agreementReference: input.arbzgDeviation.agreementReference.trim(),
			standardWindowWeeks: input.arbzgDeviation.standardWindowWeeks,
			nightWorkerWindowWeeks: input.arbzgDeviation.nightWorkerWindowWeeks,
		},
	};
	const { arbzgDeviation, ...columns } = preferences;
	const values = {
		...columns,
		...deviationColumnsOf(arbzgDeviation),
		updatedBy: input.actorUserId,
	};
	const previous = await db.transaction(async (tx): Promise<LoadedStatutoryPreferences> => {
		// The first save inserts the row; a concurrent first save waits here for it to commit.
		const inserted = await tx
			.insert(organizationStatutoryPreference)
			.values({ organizationId: input.organizationId, ...values })
			.onConflictDoNothing({ target: organizationStatutoryPreference.organizationId })
			.returning({ organizationId: organizationStatutoryPreference.organizationId });
		if (inserted.length > 0) return { ...DEFAULT_STATUTORY_PREFERENCES, isDefault: true };
		const ownRow = eq(organizationStatutoryPreference.organizationId, input.organizationId);
		// The lock keeps the row read here the one the update replaces.
		const [row] = await tx
			.select(preferenceColumns())
			.from(organizationStatutoryPreference)
			.where(ownRow)
			.for("update");
		if (!row) throw new Error("The organization's statutory preferences were removed meanwhile");
		await tx
			.update(organizationStatutoryPreference)
			.set({ ...values, updatedAt: currentTimestamp() })
			.where(ownRow);
		return storedPreferencesOf(row);
	});
	return { ...preferences, isDefault: false, previous };
}
