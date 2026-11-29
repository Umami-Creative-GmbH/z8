import "server-only";

import { randomUUID } from "node:crypto";
import { db as applicationDatabase } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import type { AuditTrail } from "@/lib/audit-trail";
import { type Clock, systemClock } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import {
	deliverPersonalDetailsChangedEmail,
	type PendingChangedEmail,
} from "@/lib/organization/personal-details/changed-notice";
import { resolveEmergencyContactsRight } from "./access";
import { recordEmergencyContactsChangedNotice } from "./changed-notice";
import { changedAnything, changeOf, type EmergencyContactsChange, storedIdsOf } from "./changes";
import { loadEmergencyContacts, replaceEmergencyContacts, revisionOf } from "./store";
import {
	EmergencyContactsRefusal,
	type EmergencyContactsSaveOutcome,
	type EmergencyContactsView,
} from "./types";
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
 * change records the employee's notice in that same transaction. Employment ending (#2111) deletes
 * them inside the cause's transaction under the same lock
 * (`lockEmergencyContacts`, then `deleteEmergencyContactsOf`); the personal
 * data export reads them with `loadEmergencyContacts`.
 */

const logger = createLogger("EmergencyContacts");

export type EmergencyContactsDatabase = typeof applicationDatabase;

export type EmergencyContactsDependencies = {
	database?: EmergencyContactsDatabase;
	clock?: Clock;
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
		viewer: {
			own: right.kind === "own",
			// Nothing is recorded for a former employee, so nobody is offered a change.
			mayChange: right.kind !== "reader" && !right.employeeLeft,
		},
		...stored,
		revision: revisionOf(stored),
	};
}

/**
 * Replaces the employee's emergency contacts and private phone number with the
 * ones given, in their order: the employee for themselves, or an org admin.
 * `revision` is the one the form was opened with: once anyone changed them
 * since, the save is refused (`stale`) rather than silently undoing that change.
 * Each contact the form loaded comes back with its id; one without is new.
 */
export async function saveEmergencyContacts(
	input: Scope & EmergencyContactsInput & { revision: string },
	dependencies: EmergencyContactsDependencies = {},
): Promise<EmergencyContactsSaveOutcome> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const parsed = parseEmergencyContactsInput(input);
	if (!parsed.ok) {
		throw parsed.code === "too_many_contacts"
			? new EmergencyContactsRefusal("too_many_contacts", "At most two emergency contacts")
			: new EmergencyContactsRefusal("invalid_input", "The emergency contacts are not valid", {
					fields: parsed.fields,
				});
	}
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const saved = await inEmergencyContactsWriteTransaction(database, scope, async (tx, audit) => {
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
		const stored = await loadEmergencyContacts(tx, scope);
		if (revisionOf(stored) !== input.revision) {
			throw new EmergencyContactsRefusal(
				"stale",
				"The emergency contacts changed since they were opened",
			);
		}
		const ids = storedIdsOf(stored, parsed.value);
		const value = {
			...parsed.value,
			emergencyContacts: parsed.value.emergencyContacts.map(({ id: _id, ...contact }, index) => ({
				...contact,
				...(ids[index] ? { id: ids[index] } : {}),
			})),
		};
		const change = changeOf(stored, value);
		if (!changedAnything(change)) return { changed: false, email: null, notified: false };
		await replaceEmergencyContacts(tx, { ...scope, actorUserId: input.actorUserId, value });
		await recordAudit(tx, audit, { ...scope, actorUserId: input.actorUserId }, change);
		// The employee is told only of someone else's change.
		if (right.kind === "own") return { changed: true, email: null, notified: false };
		const email = await recordEmergencyContactsChangedNotice(
			tx,
			{ ...scope, employeeUserId: right.employeeUserId, changeId: randomUUID(), change },
			clock.nowInstant(),
		);
		return { changed: true, email, notified: true };
	});
	if (saved.email) await attemptChangedEmail(database, saved.email, clock);
	return { changed: saved.changed, notified: saved.notified };
}

/** Emails the notice of a committed change; one that fails now is retried by the sweep. */
async function attemptChangedEmail(
	database: EmergencyContactsDatabase,
	email: PendingChangedEmail,
	clock: Clock,
) {
	// The change stands either way.
	try {
		await deliverPersonalDetailsChangedEmail(database, email, clock);
	} catch (error) {
		logger.error(
			{ error, organizationId: email.organizationId, deliveryId: email.id },
			"Failed to attempt the emergency contacts changed email",
		);
	}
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
