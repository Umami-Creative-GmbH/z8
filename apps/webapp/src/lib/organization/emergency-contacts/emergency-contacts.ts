import "server-only";

import { randomUUID } from "node:crypto";
import { db as applicationDatabase } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import type { AuditTrail } from "@/lib/audit-trail";
import { resolveEmergencyContactsRight } from "./access";
import {
	type EmergencyContactsChangedNotice,
	notifyEmergencyContactsChanged,
} from "./changed-notice";
import { changedAnything, changeOf, type EmergencyContactsChange } from "./changes";
import { loadEmergencyContacts, replaceEmergencyContacts } from "./store";
import { EmergencyContactsRefusal, type EmergencyContactsView } from "./types";
import { type EmergencyContactsInput, parseEmergencyContactsInput } from "./validation";
import { inEmergencyContactsWriteTransaction, type Transaction } from "./write-transaction";

/**
 * The emergency contacts module (#2110, spec #2107): an employee's emergency
 * contacts (at most two) and private phone number in one organization. Not
 * personal details: no requests, no history, no approval. Its operations are
 * the only way to read or change them; who may see and change is resolved by
 * `resolveEmergencyContactsRight` alone.
 *
 * Every applied change records value-free audit entries in its own
 * transaction (`inEmergencyContactsWriteTransaction`), and someone else's
 * change tells the employee after commit. Employment ending (#2111) deletes
 * them inside the cause's transaction under the same lock
 * (`lockEmergencyContacts`, then `deleteEmergencyContactsOf`); the personal
 * data export reads them with `loadEmergencyContacts`.
 */

export type EmergencyContactsDatabase = typeof applicationDatabase;

export type EmergencyContactsDependencies = {
	database?: EmergencyContactsDatabase;
	/** Tells the employee of someone else's committed change; in-app and by email by default. */
	notify?: (notice: EmergencyContactsChangedNotice) => Promise<void>;
};

type Scope = {
	organizationId: string;
	/** The acting user; the module resolves their right itself. */
	actorUserId: string;
	employeeId: string;
};

/**
 * The employee's emergency contacts and private phone number for the acting
 * user. Null when the actor has no right to see them, the employee is unknown
 * or another organization's.
 */
export async function readEmergencyContacts(
	input: Scope,
	dependencies: EmergencyContactsDependencies = {},
): Promise<EmergencyContactsView | null> {
	const database = dependencies.database ?? applicationDatabase;
	const right = await resolveEmergencyContactsRight(database, input);
	if (right.kind === "none") return null;
	const stored = await loadEmergencyContacts(database, input);
	return {
		employeeId: input.employeeId,
		viewer: { own: right.kind === "own", mayChange: right.kind !== "reader" },
		...stored,
	};
}

/**
 * Replaces the employee's emergency contacts and private phone number with the
 * ones given, in their order: the employee for themselves, or an org admin.
 */
export async function saveEmergencyContacts(
	input: Scope & EmergencyContactsInput,
	dependencies: EmergencyContactsDependencies = {},
): Promise<void> {
	const database = dependencies.database ?? applicationDatabase;
	const parsed = parseEmergencyContactsInput(input);
	if (!parsed.ok) {
		throw parsed.code === "too_many_contacts"
			? new EmergencyContactsRefusal("too_many_contacts", "At most two emergency contacts")
			: new EmergencyContactsRefusal("invalid_input", "The emergency contacts are not valid", {
					fields: parsed.fields,
				});
	}
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const notice = await inEmergencyContactsWriteTransaction(database, scope, async (tx, audit) => {
		const right = await resolveEmergencyContactsRight(tx, input);
		if (right.kind === "none")
			throw new EmergencyContactsRefusal("not_found", "Employee not found");
		if (right.kind === "reader") {
			throw new EmergencyContactsRefusal(
				"not_allowed",
				"Only the employee and org admins change emergency contacts",
			);
		}
		if (right.employeeLeft) {
			throw new EmergencyContactsRefusal(
				"former_employee",
				"No emergency contacts are recorded for an employee who has left",
			);
		}
		const change = changeOf(await loadEmergencyContacts(tx, scope), parsed.value);
		if (!changedAnything(change)) return null;
		await replaceEmergencyContacts(tx, {
			...scope,
			actorUserId: input.actorUserId,
			value: parsed.value,
		});
		await recordAudit(tx, audit, { ...scope, actorUserId: input.actorUserId }, change);
		// The employee is told only of someone else's change.
		if (right.kind === "own") return null;
		return { ...scope, employeeUserId: right.employeeUserId, changeId: randomUUID(), change };
	});
	if (notice) await (dependencies.notify ?? notifyEmergencyContactsChanged)(notice);
}

/** Value-free: which kind of entry changed and how, never a name, relationship or number. */
async function recordAudit(
	tx: Transaction,
	audit: AuditTrail,
	scope: Scope,
	change: EmergencyContactsChange,
) {
	const entry = {
		organizationId: scope.organizationId,
		actorUserId: scope.actorUserId,
		targetType: "employee",
		targetId: scope.employeeId,
		employeeId: scope.employeeId,
	} as const;
	if (change.emergencyContacts) {
		await audit.record(tx, {
			...entry,
			action: AuditAction.EMERGENCY_CONTACTS_CHANGED,
			metadata: change.emergencyContacts,
		});
	}
	if (change.privatePhoneNumber) {
		await audit.record(tx, {
			...entry,
			action: AuditAction.PRIVATE_PHONE_NUMBER_CHANGED,
			metadata: change.privatePhoneNumber,
		});
	}
}
