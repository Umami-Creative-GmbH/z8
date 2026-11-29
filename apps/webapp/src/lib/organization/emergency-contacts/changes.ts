import type { StoredEmergencyContacts } from "./store";
import type { EmergencyContactsValue, EmergencyContactValue } from "./validation";

/**
 * What one save changed, by kind of entry and never by value: what the audit
 * records and the notice tells. Contacts are matched by their id: a submitted
 * contact with a stored contact's id is that contact (changed if its values or
 * its place among the kept ones differ), one without is added, and a stored
 * one not submitted is removed.
 */
export type EmergencyContactsChange = {
	emergencyContacts: { added: number; changed: number; removed: number } | null;
	privatePhoneNumber: { outcome: "added" | "changed" | "removed" } | null;
};

function sameContact(left: EmergencyContactValue, right: EmergencyContactValue): boolean {
	return (
		left.name === right.name &&
		left.relationship === right.relationship &&
		left.phoneNumber === right.phoneNumber
	);
}

/** Each submitted contact's stored id, or null for a new one: an unknown or repeated id is new. */
export function storedIdsOf(
	before: StoredEmergencyContacts,
	after: EmergencyContactsValue,
): (string | null)[] {
	const unclaimed = new Set(before.emergencyContacts.map((contact) => contact.id));
	return after.emergencyContacts.map((contact) => {
		if (contact.id === undefined || !unclaimed.has(contact.id)) return null;
		unclaimed.delete(contact.id);
		return contact.id;
	});
}

export function changeOf(
	before: StoredEmergencyContacts,
	after: EmergencyContactsValue,
): EmergencyContactsChange {
	const counts = { added: 0, changed: 0, removed: 0 };
	const ids = storedIdsOf(before, after);
	const keptIds = ids.filter((id): id is string => id !== null);
	const keptInStoredOrder = before.emergencyContacts
		.map((contact) => contact.id)
		.filter((id) => keptIds.includes(id));
	after.emergencyContacts.forEach((next, index) => {
		const id = ids[index];
		const old = before.emergencyContacts.find((contact) => contact.id === id);
		if (!id || !old) {
			counts.added++;
		} else if (!sameContact(old, next) || keptInStoredOrder.indexOf(id) !== keptIds.indexOf(id)) {
			counts.changed++;
		}
	});
	counts.removed = before.emergencyContacts.length - keptIds.length;
	const contactsChanged = counts.added + counts.changed + counts.removed > 0;
	const oldPhone = before.privatePhoneNumber;
	const newPhone = after.privatePhoneNumber;
	const phoneOutcome =
		oldPhone === newPhone
			? null
			: oldPhone === null
				? "added"
				: newPhone === null
					? "removed"
					: "changed";
	return {
		emergencyContacts: contactsChanged ? counts : null,
		privatePhoneNumber: phoneOutcome ? { outcome: phoneOutcome } : null,
	};
}

export function changedAnything(change: EmergencyContactsChange): boolean {
	return change.emergencyContacts !== null || change.privatePhoneNumber !== null;
}
