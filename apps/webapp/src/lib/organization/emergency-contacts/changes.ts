import type { StoredEmergencyContacts } from "./store";
import type { EmergencyContactsValue, EmergencyContactValue } from "./validation";

/**
 * What one save changed, by kind of entry and never by value: what the audit
 * records and the notice tells. Contacts are compared by position, the order
 * the employee gave them in.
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

export function changeOf(
	before: StoredEmergencyContacts,
	after: EmergencyContactsValue,
): EmergencyContactsChange {
	const counts = { added: 0, changed: 0, removed: 0 };
	const positions = Math.max(before.emergencyContacts.length, after.emergencyContacts.length);
	for (let position = 0; position < positions; position++) {
		const old = before.emergencyContacts[position];
		const next = after.emergencyContacts[position];
		if (!old && next) counts.added++;
		else if (old && !next) counts.removed++;
		else if (old && next && !sameContact(old, next)) counts.changed++;
	}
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
