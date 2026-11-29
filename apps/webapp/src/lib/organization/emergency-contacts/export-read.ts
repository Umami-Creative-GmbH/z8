import "server-only";

import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { type EmergencyContactsRecords, loadEmergencyContactsRecords } from "./store";

/*
 * The emergency contacts module's read for the personal data export (#2111,
 * spec #2107). Not a viewer's read: the export pipeline has already decided who
 * may export whose data (the employee themselves, or an org admin). It returns
 * everything stored, in full; nothing of it is withheld data. A former
 * employee's were deleted when their employment ended, so theirs is empty.
 */

export type EmergencyContactsExport = EmergencyContactsRecords;

/** Scoped to the organization and the employee. */
export function readEmergencyContactsForExport(
	database: Pick<DatabaseClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<EmergencyContactsExport> {
	return loadEmergencyContactsRecords(database, scope);
}
