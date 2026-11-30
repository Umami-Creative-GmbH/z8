import type { RefusalMessages, Translate } from "@/lib/organization-action/action-error-message";
import {
	CHILD_NAME_MAX_LENGTH,
	type ChildGender,
	type ChildRefusal,
} from "@/lib/organization/personal-details/child";
import {
	type HealthInsuranceKind,
	type HealthInsuranceRefusal,
	INSURER_NAME_MAX_LENGTH,
} from "@/lib/organization/personal-details/health-insurance";
import {
	ADDITIONAL_LINE_MAX_LENGTH,
	CITY_MAX_LENGTH,
	type HomeAddressRefusal,
	POSTAL_CODE_MAX_LENGTH,
	STREET_MAX_LENGTH,
} from "@/lib/organization/personal-details/home-address";
import {
	type ChildRemovalReason,
	PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH,
	type PersonalDetailsRefusalCode,
} from "@/lib/organization/personal-details/types";
import {
	ACCOUNT_HOLDER_MAX_LENGTH,
	type BankAccountRefusal,
	type ValidFromRefusal,
} from "@/lib/organization/personal-details/validation";

/** How a refused change or end of personal details is worded (#2069, #2070, #2071). */
export const PERSONAL_DETAILS_REFUSALS = {
	not_found: [
		"settings.personalDetails.refusals.notFound",
		"This employee's personal details are not available to you.",
	],
	not_allowed: [
		"settings.personalDetails.refusals.notAllowed",
		"You may see but not change this employee's personal details.",
	],
	own_details: [
		"settings.personalDetails.refusals.ownDetails",
		"You can't change your own personal details directly.",
	],
	nothing_to_end: [
		"settings.personalDetails.refusals.nothingToEnd",
		"Nothing is on file from that date, so there is nothing to end.",
	],
	external_contractor: [
		"settings.personalDetails.refusals.externalContractor",
		"External Contractors have no health insurance or children on file.",
	],
	child_not_found: [
		"settings.personalDetails.refusals.childNotFound",
		"This child is no longer on file. It may have been removed in the meantime.",
	],
	child_unchanged: [
		"settings.personalDetails.refusals.childUnchanged",
		"Nothing was changed. Change at least one field.",
	],
	invalid_input: [
		"settings.personalDetails.refusals.invalidInput",
		"Check the highlighted fields and try again.",
	],
	request_open: [
		"settings.personalDetails.refusals.requestOpen",
		"You already have an open request for this. Withdraw it or wait for its decision.",
	],
	request_not_open: [
		"settings.personalDetails.refusals.requestNotOpen",
		"This request was already decided or withdrawn.",
	],
	no_decider: [
		"settings.personalDetails.refusals.noDecider",
		"No one in your organization can approve this request yet. Ask an administrator.",
	],
	decider_without_employee_record: [
		"settings.personalDetails.refusals.deciderWithoutEmployeeRecord",
		"Your request can't be sent yet: the administrators who approve it have no employee record. Ask HR to set one up for them.",
	],
	reason_required: [
		"settings.personalDetails.refusals.reasonRequired",
		"Give the employee a reason for the rejection.",
	],
} satisfies RefusalMessages<PersonalDetailsRefusalCode>;

/** The message for one refused field; one static `t()` call per key for the extractor. */
export function fieldRefusalMessage(
	t: Translate,
	code:
		| BankAccountRefusal
		| HealthInsuranceRefusal
		| HomeAddressRefusal
		| ChildRefusal
		| ValidFromRefusal
		| "valid_from_past"
		| "reason_too_long"
		| "reason_required",
): string {
	switch (code) {
		case "first_name_required":
			return t("settings.personalDetails.fields.firstNameRequired", "Enter the first name.");
		case "first_name_too_long":
			return t(
				"settings.personalDetails.fields.firstNameTooLong",
				"The first name can have at most {max, number} characters.",
				{ max: CHILD_NAME_MAX_LENGTH },
			);
		case "last_name_too_long":
			return t(
				"settings.personalDetails.fields.lastNameTooLong",
				"The last name can have at most {max, number} characters.",
				{ max: CHILD_NAME_MAX_LENGTH },
			);
		case "date_of_birth_required":
			return t("settings.personalDetails.fields.dateOfBirthRequired", "Enter the date of birth.");
		case "date_of_birth_invalid":
			return t("settings.personalDetails.fields.dateOfBirthInvalid", "Enter a valid date.");
		case "date_of_birth_future":
			return t(
				"settings.personalDetails.fields.dateOfBirthFuture",
				"The date of birth can't be in the future.",
			);
		case "gender_invalid":
			return t("settings.personalDetails.fields.genderInvalid", "Choose a gender from the list.");
		case "reason_required":
			return t("settings.personalDetails.fields.reasonRequired", "Give a reason.");
		case "account_holder_required":
			return t(
				"settings.personalDetails.fields.accountHolderRequired",
				"Enter the account holder.",
			);
		case "account_holder_too_long":
			return t(
				"settings.personalDetails.fields.accountHolderTooLong",
				"The account holder can have at most {max, number} characters.",
				{ max: ACCOUNT_HOLDER_MAX_LENGTH },
			);
		case "iban_required":
			return t("settings.personalDetails.fields.ibanRequired", "Enter the IBAN.");
		case "iban_format":
			return t(
				"settings.personalDetails.fields.ibanFormat",
				"An IBAN starts with a two-letter country code and two check digits.",
			);
		case "iban_not_sepa":
			return t(
				"settings.personalDetails.fields.ibanNotSepa",
				"Only IBANs from SEPA countries are accepted.",
			);
		case "iban_length":
			return t(
				"settings.personalDetails.fields.ibanLength",
				"This IBAN has the wrong length for its country.",
			);
		case "iban_checksum":
			return t(
				"settings.personalDetails.fields.ibanChecksum",
				"This IBAN's check digits don't match. Check it for typos.",
			);
		case "bic_format":
			return t(
				"settings.personalDetails.fields.bicFormat",
				"A BIC has 8 or 11 letters and digits, such as COBADEFFXXX.",
			);
		case "kind_invalid":
			return t(
				"settings.personalDetails.fields.healthInsuranceKindInvalid",
				"Choose statutory or private.",
			);
		case "insurer_unknown":
			return t(
				"settings.personalDetails.fields.insurerUnknown",
				"This insurer is not on the list. Choose one from the list or type its name.",
			);
		case "insurer_removed":
			return t(
				"settings.personalDetails.fields.insurerRemoved",
				"This insurer has left the list, for example after a merger. Choose its successor or type the name.",
			);
		case "insurer_name_required":
			return t("settings.personalDetails.fields.insurerNameRequired", "Enter the insurer's name.");
		case "insurer_name_too_long":
			return t(
				"settings.personalDetails.fields.insurerNameTooLong",
				"The insurer's name can have at most {max, number} characters.",
				{ max: INSURER_NAME_MAX_LENGTH },
			);
		case "street_too_long":
			return t(
				"settings.personalDetails.fields.streetTooLong",
				"The street and house number can have at most {max, number} characters.",
				{ max: STREET_MAX_LENGTH },
			);
		case "additional_line_too_long":
			return t(
				"settings.personalDetails.fields.additionalLineTooLong",
				"The additional line can have at most {max, number} characters.",
				{ max: ADDITIONAL_LINE_MAX_LENGTH },
			);
		case "postal_code_required":
			return t("settings.personalDetails.fields.postalCodeRequired", "Enter the postal code.");
		case "postal_code_too_long":
			return t(
				"settings.personalDetails.fields.postalCodeTooLong",
				"The postal code can have at most {max, number} characters.",
				{ max: POSTAL_CODE_MAX_LENGTH },
			);
		case "postal_code_format":
			return t(
				"settings.personalDetails.fields.postalCodeFormat",
				"A German postal code has five digits.",
			);
		case "city_required":
			return t("settings.personalDetails.fields.cityRequired", "Enter the city.");
		case "city_too_long":
			return t(
				"settings.personalDetails.fields.cityTooLong",
				"The city can have at most {max, number} characters.",
				{ max: CITY_MAX_LENGTH },
			);
		case "country_required":
			return t("settings.personalDetails.fields.countryRequired", "Choose the country.");
		case "country_unknown":
			return t("settings.personalDetails.fields.countryUnknown", "Choose a country from the list.");
		case "valid_from_invalid":
			return t("settings.personalDetails.fields.validFromInvalid", "Enter a valid date.");
		case "valid_from_past":
			return t(
				"settings.personalDetails.fields.validFromPast",
				"A request can take effect today or later.",
			);
		case "reason_too_long":
			return t(
				"settings.personalDetails.fields.reasonTooLong",
				"The note can have at most {max, number} characters.",
				{ max: PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH },
			);
	}
}

/** The kind of health insurance, as a label. */
export function healthInsuranceKindLabel(t: Translate, kind: HealthInsuranceKind): string {
	return kind === "statutory"
		? t("settings.personalDetails.healthInsurance.statutory", "Statutory")
		: t("settings.personalDetails.healthInsurance.private", "Private");
}

/** A child's gender, as a label. */
export function childGenderLabel(t: Translate, gender: ChildGender): string {
	switch (gender) {
		case "male":
			return t("settings.personalDetails.children.genderMale", "Male");
		case "female":
			return t("settings.personalDetails.children.genderFemale", "Female");
		case "other":
			return t("settings.personalDetails.children.genderOther", "Other");
	}
}

/** Why a decider removes a child, as a label. */
export function childRemovalReasonLabel(t: Translate, reason: ChildRemovalReason): string {
	switch (reason) {
		case "recorded_by_mistake":
			return t("settings.personalDetails.children.reasonRecordedByMistake", "Recorded by mistake");
		case "duplicate":
			return t("settings.personalDetails.children.reasonDuplicate", "Recorded twice");
		case "other":
			return t("settings.personalDetails.children.reasonOther", "Other reason");
	}
}

/** An IBAN in groups of four, as banks print it. */
export function formatIban(iban: string): string {
	return iban.replace(/(.{4})(?=.)/g, "$1 ");
}

/** A masked IBAN: only its last four characters. */
export function maskedIban(lastFour: string): string {
	return `•••• ${lastFour}`;
}
