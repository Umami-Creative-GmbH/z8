/**
 * Parsing of emergency contacts and the private phone number (#2110, spec
 * #2107). Pure and client-safe: the form checks as the user types with the same
 * rules the emergency contacts module enforces before anything is stored.
 */

export type Parsed<T, Code extends string> = { ok: true; value: T } | { ok: false; code: Code };

/** Room for an international number with spaces; E.164 itself has at most 15 digits. */
export const PHONE_NUMBER_MAX_LENGTH = 30;

export type PhoneNumberRefusal =
	| "phone_number_required"
	| "phone_number_format"
	| "phone_number_too_long";

/** Digits, spaces, `+`, `-`, `/` and parentheses, with at least one digit. */
const PHONE_NUMBER_PATTERN = /^[0-9 +\-/()]*[0-9][0-9 +\-/()]*$/;

/** A phone number, trimmed. Only its characters and length are checked; no carrier lookup. */
export function parsePhoneNumber(input: string): Parsed<string, PhoneNumberRefusal> {
	const phoneNumber = input.trim();
	if (phoneNumber === "") return { ok: false, code: "phone_number_required" };
	if (!PHONE_NUMBER_PATTERN.test(phoneNumber)) return { ok: false, code: "phone_number_format" };
	if (phoneNumber.length > PHONE_NUMBER_MAX_LENGTH) {
		return { ok: false, code: "phone_number_too_long" };
	}
	return { ok: true, value: phoneNumber };
}

/** The private phone number is voluntary: blank or missing is none. */
export function parsePrivatePhoneNumber(
	input: string | null | undefined,
): Parsed<string | null, PhoneNumberRefusal> {
	if ((input ?? "").trim() === "") return { ok: true, value: null };
	return parsePhoneNumber(input ?? "");
}

/** An employee has at most two emergency contacts in one organization. */
export const EMERGENCY_CONTACTS_MAX = 2;
export const EMERGENCY_CONTACT_NAME_MAX_LENGTH = 100;
export const EMERGENCY_CONTACT_RELATIONSHIP_MAX_LENGTH = 50;

export type EmergencyContactInput = {
	/** A stored contact's id when the contact is one the form loaded; none for a new one. */
	id?: string;
	name: string;
	/** Free text, such as "partner" or "mother". */
	relationship: string;
	phoneNumber: string;
};

/** An emergency contact as stored: trimmed and checked. */
export type EmergencyContactValue = EmergencyContactInput;

export type EmergencyContactErrors = {
	name?: "name_required" | "name_too_long";
	relationship?: "relationship_required" | "relationship_too_long";
	phoneNumber?: PhoneNumberRefusal;
};

export type ParsedContact =
	| { ok: true; value: EmergencyContactValue }
	| { ok: false; errors: EmergencyContactErrors };

function requiredText<Required extends string, TooLong extends string>(
	input: string,
	maxLength: number,
	codes: { required: Required; tooLong: TooLong },
): Parsed<string, Required | TooLong> {
	const text = input.trim();
	if (text === "") return { ok: false, code: codes.required };
	if (text.length > maxLength) return { ok: false, code: codes.tooLong };
	return { ok: true, value: text };
}

export function parseEmergencyContact(input: EmergencyContactInput): ParsedContact {
	const name = requiredText(input.name, EMERGENCY_CONTACT_NAME_MAX_LENGTH, {
		required: "name_required",
		tooLong: "name_too_long",
	});
	const relationship = requiredText(input.relationship, EMERGENCY_CONTACT_RELATIONSHIP_MAX_LENGTH, {
		required: "relationship_required",
		tooLong: "relationship_too_long",
	});
	const phoneNumber = parsePhoneNumber(input.phoneNumber);
	if (name.ok && relationship.ok && phoneNumber.ok) {
		return {
			ok: true,
			value: {
				...(input.id === undefined ? {} : { id: input.id }),
				name: name.value,
				relationship: relationship.value,
				phoneNumber: phoneNumber.value,
			},
		};
	}
	return {
		ok: false,
		errors: {
			...(name.ok ? {} : { name: name.code }),
			...(relationship.ok ? {} : { relationship: relationship.code }),
			...(phoneNumber.ok ? {} : { phoneNumber: phoneNumber.code }),
		},
	};
}

/**
 * Everything one save replaces: the contacts in their order (each loaded one with
 * its id), and the private phone number.
 */
export type EmergencyContactsInput = {
	emergencyContacts: EmergencyContactInput[];
	privatePhoneNumber?: string | null;
};

export type EmergencyContactsValue = {
	emergencyContacts: EmergencyContactValue[];
	privatePhoneNumber: string | null;
};

export type EmergencyContactsFieldErrors = {
	/** The refused fields of each refused contact, by its position (0 or 1). */
	emergencyContacts?: Record<number, EmergencyContactErrors>;
	privatePhoneNumber?: PhoneNumberRefusal;
};

export type ParsedEmergencyContacts =
	| { ok: true; value: EmergencyContactsValue }
	| { ok: false; code: "too_many_contacts" }
	| { ok: false; code: "invalid_input"; fields: EmergencyContactsFieldErrors };

export function parseEmergencyContactsInput(
	input: EmergencyContactsInput,
): ParsedEmergencyContacts {
	if (input.emergencyContacts.length > EMERGENCY_CONTACTS_MAX) {
		return { ok: false, code: "too_many_contacts" };
	}
	const contacts = input.emergencyContacts.map(parseEmergencyContact);
	const privatePhoneNumber = parsePrivatePhoneNumber(input.privatePhoneNumber);
	const contactErrors: Record<number, EmergencyContactErrors> = {};
	const values: EmergencyContactValue[] = [];
	contacts.forEach((contact, position) => {
		if (contact.ok) values.push(contact.value);
		else contactErrors[position] = contact.errors;
	});
	if (Object.keys(contactErrors).length === 0 && privatePhoneNumber.ok) {
		return {
			ok: true,
			value: { emergencyContacts: values, privatePhoneNumber: privatePhoneNumber.value },
		};
	}
	return {
		ok: false,
		code: "invalid_input",
		fields: {
			...(Object.keys(contactErrors).length > 0 ? { emergencyContacts: contactErrors } : {}),
			...(privatePhoneNumber.ok ? {} : { privatePhoneNumber: privatePhoneNumber.code }),
		},
	};
}
