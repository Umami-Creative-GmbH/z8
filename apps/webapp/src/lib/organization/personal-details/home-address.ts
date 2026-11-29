/**
 * Home address input (spec #2107, #2108). Pure and client-safe: the form checks
 * as the user types with the same rules the personal details module enforces
 * before anything is stored.
 *
 * Addresses outside Germany are accepted, so cross-border commuters can be
 * recorded: only a German postal code is format-checked, every other country's
 * is taken as typed.
 */
import { ISO_3166_1_ALPHA_2 } from "./iso-3166-1-alpha-2";

/**
 * Kosovo has no officially assigned ISO 3166-1 code, but `XK` is the code the
 * EU, Germany's authorities and CLDR use for it, and many people working in
 * Germany live there.
 */
const KOSOVO = "XK";

/**
 * The countries a home address may be in: every officially assigned ISO
 * 3166-1 alpha-2 code, plus Kosovo (`XK`). The picker offers this list and the
 * server accepts only it, so no other flag-set region or user-assigned code
 * (XA, EU, …) is stored.
 */
export const HOME_ADDRESS_COUNTRIES: readonly string[] = [...ISO_3166_1_ALPHA_2, KOSOVO];
const homeAddressCountries = new Set(HOME_ADDRESS_COUNTRIES);

export const STREET_MAX_LENGTH = 120;
export const ADDITIONAL_LINE_MAX_LENGTH = 120;
export const POSTAL_CODE_MAX_LENGTH = 16;
export const CITY_MAX_LENGTH = 100;

const GERMAN_POSTAL_CODE = /^[0-9]{5}$/;

/** A home address as it is stored: every field trimmed, a blank optional one as none. */
export type HomeAddressValue = {
	/** Street and house number. */
	street: string | null;
	additionalLine: string | null;
	postalCode: string;
	city: string;
	/** ISO 3166-1 alpha-2, upper case. */
	country: string;
};

export type HomeAddressInput = {
	street?: string | null;
	additionalLine?: string | null;
	postalCode: string;
	city: string;
	country: string;
};

export type HomeAddressErrors = {
	street?: "street_too_long";
	additionalLine?: "additional_line_too_long";
	postalCode?: "postal_code_required" | "postal_code_too_long" | "postal_code_format";
	city?: "city_required" | "city_too_long";
	country?: "country_required" | "country_unknown";
};

export type HomeAddressRefusal = NonNullable<HomeAddressErrors[keyof HomeAddressErrors]>;

/**
 * An address in one line: street, additional line, postal code and city, then
 * the country as `countryName` writes its code (the code itself by default).
 */
export function homeAddressLine(
	address: HomeAddressValue,
	countryName: (code: string) => string = (code) => code,
): string {
	return [
		address.street,
		address.additionalLine,
		`${address.postalCode} ${address.city}`,
		countryName(address.country),
	]
		.filter((line): line is string => line !== null)
		.join(", ");
}

function optional(input: string | null | undefined): string | null {
	const value = (input ?? "").trim();
	return value === "" ? null : value;
}

function postalCodeError(
	postalCode: string,
	country: string,
): HomeAddressErrors["postalCode"] | undefined {
	if (postalCode === "") return "postal_code_required";
	if (postalCode.length > POSTAL_CODE_MAX_LENGTH) return "postal_code_too_long";
	if (country === "DE" && !GERMAN_POSTAL_CODE.test(postalCode)) return "postal_code_format";
	return undefined;
}

function countryError(country: string): HomeAddressErrors["country"] | undefined {
	if (country === "") return "country_required";
	return homeAddressCountries.has(country) ? undefined : "country_unknown";
}

export function parseHomeAddress(
	input: HomeAddressInput,
): { ok: true; value: HomeAddressValue } | { ok: false; errors: HomeAddressErrors } {
	const street = optional(input.street);
	const additionalLine = optional(input.additionalLine);
	const postalCode = (input.postalCode ?? "").trim();
	const city = (input.city ?? "").trim();
	const country = (input.country ?? "").trim().toUpperCase();
	const errors: HomeAddressErrors = {};
	if (street !== null && street.length > STREET_MAX_LENGTH) errors.street = "street_too_long";
	if (additionalLine !== null && additionalLine.length > ADDITIONAL_LINE_MAX_LENGTH) {
		errors.additionalLine = "additional_line_too_long";
	}
	const postalCodeRefusal = postalCodeError(postalCode, country);
	if (postalCodeRefusal) errors.postalCode = postalCodeRefusal;
	if (city === "") errors.city = "city_required";
	else if (city.length > CITY_MAX_LENGTH) errors.city = "city_too_long";
	const countryRefusal = countryError(country);
	if (countryRefusal) errors.country = countryRefusal;
	if (Object.keys(errors).length > 0) return { ok: false, errors };
	return { ok: true, value: { street, additionalLine, postalCode, city, country } };
}
