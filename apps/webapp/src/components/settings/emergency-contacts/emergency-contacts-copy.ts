import type { RefusalMessages, Translate } from "@/lib/organization-action/action-error-message";
import type { EmergencyContactsRefusalCode } from "@/lib/organization/emergency-contacts/types";
import {
	EMERGENCY_CONTACT_NAME_MAX_LENGTH,
	EMERGENCY_CONTACT_RELATIONSHIP_MAX_LENGTH,
	type EmergencyContactErrors,
	PHONE_NUMBER_MAX_LENGTH,
	type PhoneNumberRefusal,
} from "@/lib/organization/emergency-contacts/validation";

/** How a refused save of emergency contacts is worded (#2110). */
export const EMERGENCY_CONTACTS_REFUSALS = {
	not_found: [
		"settings.emergencyContacts.refusals.notFound",
		"This employee's emergency contacts are not available to you.",
	],
	not_allowed: [
		"settings.emergencyContacts.refusals.notAllowed",
		"You may see but not change this employee's emergency contacts.",
	],
	former_employee: [
		"settings.emergencyContacts.refusals.formerEmployee",
		"This employee has left. No emergency contacts are kept for them.",
	],
	stale: [
		"settings.emergencyContacts.refusals.stale",
		"These emergency contacts were changed meanwhile. Reload the page to see the current ones, then make your change again.",
	],
	too_many_contacts: [
		"settings.emergencyContacts.refusals.tooManyContacts",
		"An employee can have at most two emergency contacts.",
	],
	invalid_input: [
		"settings.emergencyContacts.refusals.invalidInput",
		"Check the highlighted fields and try again.",
	],
} satisfies RefusalMessages<EmergencyContactsRefusalCode>;

type FieldRefusal = NonNullable<EmergencyContactErrors[keyof EmergencyContactErrors]>;

/** The message for one refused field; one static `t()` call per key for the extractor. */
export function emergencyContactFieldMessage(
	t: Translate,
	code: FieldRefusal | PhoneNumberRefusal,
): string {
	switch (code) {
		case "name_required":
			return t("settings.emergencyContacts.fields.nameRequired", "Enter the contact's name.");
		case "name_too_long":
			return t("settings.emergencyContacts.fields.nameTooLong", "Use at most {max} characters.", {
				max: EMERGENCY_CONTACT_NAME_MAX_LENGTH,
			});
		case "relationship_required":
			return t(
				"settings.emergencyContacts.fields.relationshipRequired",
				"Say how this person relates to the employee, such as partner or mother.",
			);
		case "relationship_too_long":
			return t(
				"settings.emergencyContacts.fields.relationshipTooLong",
				"Use at most {max} characters.",
				{ max: EMERGENCY_CONTACT_RELATIONSHIP_MAX_LENGTH },
			);
		case "phone_number_required":
			return t("settings.emergencyContacts.fields.phoneNumberRequired", "Enter a phone number.");
		case "phone_number_format":
			return t(
				"settings.emergencyContacts.fields.phoneNumberFormat",
				"Use only digits, spaces, +, -, / and parentheses.",
			);
		case "phone_number_too_long":
			return t(
				"settings.emergencyContacts.fields.phoneNumberTooLong",
				"Use at most {max} characters.",
				{ max: PHONE_NUMBER_MAX_LENGTH },
			);
	}
}
