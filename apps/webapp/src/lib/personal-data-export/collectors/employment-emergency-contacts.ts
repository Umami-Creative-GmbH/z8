/**
 * Emergency contacts in the Employment category (#2111, spec #2107): the
 * employee's emergency contacts (at most two, in their order) and the private
 * phone number they chose to give. In full in both export kinds: not withheld
 * data, the employee sees and changes their own. Read through the emergency
 * contacts module's export read, never its tables. A former employee's were
 * deleted when the employment ended, so none are exported for them.
 */

import {
	type EmergencyContactsExport,
	readEmergencyContactsForExport,
} from "@/lib/organization/emergency-contacts/export-read";
import type {
	PersonalDataExportDatabase,
	PersonalDataExportScope,
	PersonalDataPart,
	PersonalDataRow,
} from "../collector";
import { recordPart, tablePart } from "../collector";
import { instantText, type NameLookup } from "../values";

export function loadEmergencyContacts(
	database: PersonalDataExportDatabase,
	scope: PersonalDataExportScope,
): Promise<EmergencyContactsExport> {
	return readEmergencyContactsForExport(database, scope);
}

/** Every user named on the emergency contacts, for the name lookup. */
export function emergencyContactsUserIds(stored: EmergencyContactsExport): (string | null)[] {
	return [
		...stored.emergencyContacts,
		...(stored.privatePhoneNumber ? [stored.privatePhoneNumber] : []),
	].flatMap((entry) => [entry.createdBy, entry.updatedBy]);
}

function recordColumns(
	entry: {
		createdAt: Date;
		createdBy: string | null;
		updatedAt: Date;
		updatedBy: string | null;
	},
	byUser: NameLookup,
): PersonalDataRow {
	return {
		created_at: instantText(entry.createdAt),
		created_by: byUser(entry.createdBy),
		updated_at: instantText(entry.updatedAt),
		updated_by: byUser(entry.updatedBy),
	};
}

export function emergencyContactsParts(
	stored: EmergencyContactsExport,
	byUser: NameLookup,
): PersonalDataPart[] {
	const phone = stored.privatePhoneNumber;
	return [
		tablePart(
			"emergency_contacts",
			[
				"position",
				"name",
				"relationship",
				"phone_number",
				"created_at",
				"created_by",
				"updated_at",
				"updated_by",
			],
			stored.emergencyContacts.map((contact) => ({
				position: contact.position,
				name: contact.name,
				relationship: contact.relationship,
				phone_number: contact.phoneNumber,
				...recordColumns(contact, byUser),
			})),
		),
		recordPart(
			"private_phone_number",
			phone && { phone_number: phone.phoneNumber, ...recordColumns(phone, byUser) },
		),
	];
}
