/**
 * Severe disability periods in the Absences category (#2138, spec #2062): the
 * periods in which the employee's recognised severe disability applies, as HR
 * recorded them, with who recorded and last changed each. Dates only; the
 * record holds nothing else. In full in both export kinds: it is the
 * employee's own personal data. Read through the module's export read, never
 * its table. With them, HR's decisions on historical differences of the
 * additional leave in committed years (#2141).
 */

import {
	readSevereDisabilityAlreadyGrantedForExport,
	readSevereDisabilityForExport,
	readSevereDisabilityLeaveReviewsForExport,
	type SevereDisabilityExportRow,
} from "@/lib/absences/severe-disability/export-read";
import type {
	PersonalDataExportDatabase,
	PersonalDataExportScope,
	PersonalDataPart,
} from "../collector";
import { tablePart } from "../collector";
import { actorNameLookup, instantText } from "../values";

export async function collectSevereDisabilityParts(
	database: PersonalDataExportDatabase,
	scope: PersonalDataExportScope,
): Promise<PersonalDataPart[]> {
	const rows: SevereDisabilityExportRow[] = await readSevereDisabilityForExport(database, scope);
	const reviews = await readSevereDisabilityLeaveReviewsForExport(database, scope);
	const granted = await readSevereDisabilityAlreadyGrantedForExport(database, scope);
	const byUser = await actorNameLookup(database, scope.organizationId, [
		...[...rows, ...granted].flatMap((row) => [row.createdBy, row.updatedBy]),
		...reviews.map((review) => review.decidedBy),
	]);
	return [
		tablePart(
			"severe_disability_periods",
			["id", "valid_from", "valid_until", "created_at", "created_by", "updated_at", "updated_by"],
			rows.map((row) => ({
				id: row.id,
				valid_from: row.validFrom,
				valid_until: row.validUntil,
				created_at: instantText(row.createdAt),
				created_by: byUser(row.createdBy),
				updated_at: instantText(row.updatedAt),
				updated_by: byUser(row.updatedBy),
			})),
		),
		tablePart(
			"severe_disability_leave_reviews",
			[
				"id",
				"earning_year",
				"committed_days",
				"derived_days",
				"difference_days",
				"decision",
				"restored_days",
				"restored_into_year",
				"reason_code",
				"decided_at",
				"decided_by",
			],
			reviews.map((review) => ({
				id: review.id,
				earning_year: review.earningYear,
				committed_days: review.committedDays,
				derived_days: review.derivedDays,
				difference_days: review.differenceDays,
				decision: review.decision,
				restored_days: review.restoredDays,
				restored_into_year: review.restoredIntoYear,
				reason_code: review.reasonCode,
				decided_at: instantText(review.decidedAt),
				decided_by: byUser(review.decidedBy),
			})),
		),
		// #2140: the days HR stated the allowance or adjustments of a year already include.
		tablePart(
			"severe_disability_already_granted",
			["leave_year", "days", "created_at", "created_by", "updated_at", "updated_by"],
			granted.map((row) => ({
				leave_year: row.leaveYear,
				days: row.days,
				created_at: instantText(row.createdAt),
				created_by: byUser(row.createdBy),
				updated_at: instantText(row.updatedAt),
				updated_by: byUser(row.updatedBy),
			})),
		),
	];
}
