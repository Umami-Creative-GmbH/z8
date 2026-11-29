import { createHash } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import {
	employeeEmergencyContact,
	employeePrivatePhoneNumber,
} from "@/db/schema/emergency-contacts";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { EmergencyContact } from "./types";
import type { EmergencyContactsValue } from "./validation";

/**
 * The emergency contacts tables, read and written only by this module. Callers
 * reach them through `emergency-contacts.ts`; Employment ending (#2111) deletes
 * them through `deleteEmergencyContactsOf` (`employment-ending.ts`), and the
 * personal data export reads them through `export-read.ts`.
 */

type Reader = Pick<DatabaseClient, "select">;
type Writer = Pick<DatabaseClient, "select" | "insert" | "delete">;

export type EmployeeScope = { organizationId: string; employeeId: string };

export type StoredEmergencyContacts = {
	emergencyContacts: EmergencyContact[];
	privatePhoneNumber: string | null;
};

export async function loadEmergencyContacts(
	db: Reader,
	scope: EmployeeScope,
): Promise<StoredEmergencyContacts> {
	const contacts = await db
		.select({
			id: employeeEmergencyContact.id,
			name: employeeEmergencyContact.name,
			relationship: employeeEmergencyContact.relationship,
			phoneNumber: employeeEmergencyContact.phoneNumber,
		})
		.from(employeeEmergencyContact)
		.where(
			and(
				eq(employeeEmergencyContact.organizationId, scope.organizationId),
				eq(employeeEmergencyContact.employeeId, scope.employeeId),
			),
		)
		.orderBy(asc(employeeEmergencyContact.position));
	const [phone] = await db
		.select({ phoneNumber: employeePrivatePhoneNumber.phoneNumber })
		.from(employeePrivatePhoneNumber)
		.where(
			and(
				eq(employeePrivatePhoneNumber.organizationId, scope.organizationId),
				eq(employeePrivatePhoneNumber.employeeId, scope.employeeId),
			),
		)
		.limit(1);
	return { emergencyContacts: contacts, privatePhoneNumber: phone?.phoneNumber ?? null };
}

/** Who recorded an entry and when: the personal data export shows it (#2111). */
export type StoredRecord = {
	createdAt: Date;
	createdBy: string | null;
	updatedAt: Date;
	updatedBy: string | null;
};

export type EmergencyContactsRecords = {
	/** In the employee's order: `position` 1, then 2. */
	emergencyContacts: (EmergencyContact & StoredRecord & { position: number })[];
	privatePhoneNumber: ({ phoneNumber: string } & StoredRecord) | null;
};

/**
 * Everything stored for the employee in the organization, with who recorded
 * each entry: for the personal data export (#2111).
 */
export async function loadEmergencyContactsRecords(
	db: Reader,
	scope: EmployeeScope,
): Promise<EmergencyContactsRecords> {
	const emergencyContacts = await db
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
	const [privatePhoneNumber] = await db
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

/**
 * What is stored, as a token that changes with any change: the ids, the values
 * and their order. A digest, so it holds no name or number itself.
 */
export function revisionOf(stored: StoredEmergencyContacts): string {
	const canonical = JSON.stringify([
		stored.emergencyContacts.map((contact) => [
			contact.id,
			contact.name,
			contact.relationship,
			contact.phoneNumber,
		]),
		stored.privatePhoneNumber,
	]);
	return createHash("sha256").update(canonical).digest("base64url");
}

/**
 * Replaces everything stored for the employee with `value`, in its order. A
 * contact with an `id` (one already stored, checked by the caller) keeps it.
 */
export async function replaceEmergencyContacts(
	tx: Writer,
	scope: EmployeeScope & { actorUserId: string; value: EmergencyContactsValue },
): Promise<void> {
	await deleteEmergencyContactsOf(tx, scope);
	if (scope.value.emergencyContacts.length > 0) {
		await tx.insert(employeeEmergencyContact).values(
			scope.value.emergencyContacts.map((contact, index) => ({
				...(contact.id === undefined ? {} : { id: contact.id }),
				organizationId: scope.organizationId,
				employeeId: scope.employeeId,
				position: index + 1,
				name: contact.name,
				relationship: contact.relationship,
				phoneNumber: contact.phoneNumber,
				createdBy: scope.actorUserId,
				updatedBy: scope.actorUserId,
			})),
		);
	}
	if (scope.value.privatePhoneNumber !== null) {
		await tx.insert(employeePrivatePhoneNumber).values({
			organizationId: scope.organizationId,
			employeeId: scope.employeeId,
			phoneNumber: scope.value.privatePhoneNumber,
			createdBy: scope.actorUserId,
			updatedBy: scope.actorUserId,
		});
	}
}

/**
 * Deletes the employee's emergency contacts and private phone number, and says
 * how many of each there were: what an Employment ending (#2111) records it ended.
 */
export async function deleteEmergencyContactsOf(
	tx: Pick<DatabaseClient, "delete">,
	scope: EmployeeScope,
): Promise<{ emergencyContacts: number; privatePhoneNumber: boolean }> {
	const contacts = await tx
		.delete(employeeEmergencyContact)
		.where(
			and(
				eq(employeeEmergencyContact.organizationId, scope.organizationId),
				eq(employeeEmergencyContact.employeeId, scope.employeeId),
			),
		)
		.returning({ id: employeeEmergencyContact.id });
	const phone = await tx
		.delete(employeePrivatePhoneNumber)
		.where(
			and(
				eq(employeePrivatePhoneNumber.organizationId, scope.organizationId),
				eq(employeePrivatePhoneNumber.employeeId, scope.employeeId),
			),
		)
		.returning({ employeeId: employeePrivatePhoneNumber.employeeId });
	return { emergencyContacts: contacts.length, privatePhoneNumber: phone.length > 0 };
}
