import "server-only";

import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadPeriodsForExport } from "./store";

/*
 * The severe disability module's read for the personal data export (#2138).
 * Not a viewer's read: the export pipeline has already decided who may export
 * whose data (the employee themselves, or an org admin). The record is the
 * employee's own personal data, so both export kinds hold it in full.
 */

export type SevereDisabilityExportRow = {
	id: string;
	validFrom: string;
	validUntil: string | null;
	createdAt: Date;
	createdBy: string | null;
	updatedAt: Date;
	updatedBy: string | null;
};

/** Every period of the employee, oldest first; scoped to the organization and the employee. */
export async function readSevereDisabilityForExport(
	database: Pick<DatabaseClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<SevereDisabilityExportRow[]> {
	const rows = await loadPeriodsForExport(database, scope);
	return rows.map((row) => ({
		id: row.id,
		validFrom: row.validFrom,
		validUntil: row.validUntil,
		createdAt: row.createdAt,
		createdBy: row.createdBy,
		updatedAt: row.updatedAt,
		updatedBy: row.updatedBy,
	}));
}
