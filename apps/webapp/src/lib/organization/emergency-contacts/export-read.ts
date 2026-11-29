import "server-only";

import { and, asc, eq } from "drizzle-orm";
import {
	employeeEmergencyContact,
	employeePrivatePhoneNumber,
} from "@/db/schema/emergency-contacts";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { EmergencyContact } from "./types";

/*
 * The emergency contacts module's read for the personal data export (#2111,
 * spec #2107). Not a viewer's read: the export pipeline has already decided who
 * may export whose data (the employee themselves, or an org admin). It returns
 * everything stored, in full; nothing of it is withheld data. A former
 * employee's were deleted when their employment ended, so theirs is empty.
 */

/** Who recorded an entry and when: the personal data export shows it. */
type StoredRecord = {
	createdAt: Date;
	createdBy: string | null;
	updatedAt: Date;
	updatedBy: string | null;
};

export type EmergencyContactsExport = {
	/** In the employee's order: `position` 1, then 2. */
	emergencyContacts: (EmergencyContact & StoredRecord & { position: number })[];
	privatePhoneNumber: ({ phoneNumber: string } & StoredRecord) | null;
};

/**
 * Everything stored for the employee in the organization, with who recorded
 * each entry. Scoped to the organization and the employee.
 */
export async function readEmergencyContactsForExport(
	database: Pick<DatabaseClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<EmergencyContactsExport> {
	// One after another: `database` may be a transaction, which is one connection.
	const emergencyContacts = await database
		.select({
			id: employeeEmergencyContact.id,
			position: employeeEmergencyContact.position,
			name: employeeEmergencyContact.name,
			relationship: employeeEmergencyContact.relationship,
			phoneNumber: employeeEmergencyContact.phoneNumber,
			createdAt: employeeEmergencyContact.createdAt,
			createdBy: employeeEmergencyContact.createdBy,
			updatedAt: employeeEmergencyContact.updatedAt,
			updatedBy: employeeEmergencyContact.updatedBy,
		})
		.from(employeeEmergencyContact)
		.where(
			and(
				eq(employeeEmergencyContact.organizationId, scope.organizationId),
				eq(employeeEmergencyContact.employeeId, scope.employeeId),
			),
		)
		.orderBy(asc(employeeEmergencyContact.position));
	const [privatePhoneNumber] = await database
		.select({
			phoneNumber: employeePrivatePhoneNumber.phoneNumber,
			createdAt: employeePrivatePhoneNumber.createdAt,
			createdBy: employeePrivatePhoneNumber.createdBy,
			updatedAt: employeePrivatePhoneNumber.updatedAt,
			updatedBy: employeePrivatePhoneNumber.updatedBy,
		})
		.from(employeePrivatePhoneNumber)
		.where(
			and(
				eq(employeePrivatePhoneNumber.organizationId, scope.organizationId),
				eq(employeePrivatePhoneNumber.employeeId, scope.employeeId),
			),
		)
		.limit(1);
	return { emergencyContacts, privatePhoneNumber: privatePhoneNumber ?? null };
}
