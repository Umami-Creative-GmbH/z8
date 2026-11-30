/**
 * Severe disability periods in the Absences category (#2138, spec #2062): the
 * periods in which the employee's recognised severe disability applies, as HR
 * recorded them, with who recorded and last changed each. Dates only; the
 * record holds nothing else. In full in both export kinds: it is the
 * employee's own personal data. Read through the module's export read, never
 * its table.
 */

import {
	readSevereDisabilityAlreadyGrantedForExport,
	readSevereDisabilityForExport,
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
	const granted = await readSevereDisabilityAlreadyGrantedForExport(database, scope);
	const byUser = await actorNameLookup(
		database,
		scope.organizationId,
		[...rows, ...granted].flatMap((row) => [row.createdBy, row.updatedBy]),
	);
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
