import { describe, expect, it } from "vitest";
import { HOME_ADDRESS_COUNTRIES, parseHomeAddress } from "./home-address";

describe("parseHomeAddress", () => {
	it("accepts a German address, every field trimmed and the country in upper case", () => {
		expect(
			parseHomeAddress({
				street: "  Hauptstraße 12 ",
				additionalLine: " Hinterhaus, 3. OG ",
				postalCode: " 10115 ",
				city: " Berlin ",
				country: "de",
			}),
		).toEqual({
			ok: true,
			value: {
				street: "Hauptstraße 12",
				additionalLine: "Hinterhaus, 3. OG",
				postalCode: "10115",
				city: "Berlin",
				country: "DE",
			},
		});
	});

	it("keeps a blank street or additional line as none", () => {
		expect(
			parseHomeAddress({
				street: "  ",
				additionalLine: "",
				postalCode: "10115",
				city: "Berlin",
				country: "DE",
			}),
		).toEqual({
			ok: true,
			value: {
				street: null,
				additionalLine: null,
				postalCode: "10115",
				city: "Berlin",
				country: "DE",
			},
		});
	});

	it("accepts an address outside Germany with its own postal code format", () => {
		expect(
			parseHomeAddress({
				street: "10 Downing Street",
				postalCode: "SW1A 2AA",
				city: "London",
				country: "GB",
			}),
		).toEqual({
			ok: true,
			value: {
				street: "10 Downing Street",
				additionalLine: null,
				postalCode: "SW1A 2AA",
				city: "London",
				country: "GB",
			},
		});
	});

	it.each([
		["AT", "1010"],
		["NL", "1012 JS"],
		["PL", "00-950"],
		["CH", "8001"],
	])("accepts a postal code of %s as typed", (country, postalCode) => {
		const parsed = parseHomeAddress({ postalCode, city: "Somewhere", country });
		expect(parsed).toMatchObject({ ok: true, value: { postalCode, country } });
	});

	it.each(["1011", "101155", "1O115", "10 115"])(
		"refuses %s as a German postal code: five digits",
		(postalCode) => {
			expect(parseHomeAddress({ postalCode, city: "Berlin", country: "DE" })).toEqual({
				ok: false,
				errors: { postalCode: "postal_code_format" },
			});
		},
	);

	it("refuses a missing postal code, city and country", () => {
		expect(
			parseHomeAddress({ street: "Hauptstraße 12", postalCode: " ", city: "", country: "" }),
		).toEqual({
			ok: false,
			errors: {
				postalCode: "postal_code_required",
				city: "city_required",
				country: "country_required",
			},
		});
	});

	// Flag sets list regions, reserved and user-assigned codes too (XA, IC, …);
	// none of them is an officially assigned ISO 3166-1 alpha-2 code.
	it.each(["XX", "EU", "UN", "XA", "XC", "XO", "AC", "IC", "TA", "DEU", "D"])(
		"refuses %s, which is no ISO 3166-1 alpha-2 country",
		(country) => {
			expect(parseHomeAddress({ postalCode: "12345", city: "Somewhere", country })).toEqual({
				ok: false,
				errors: { country: "country_unknown" },
			});
		},
	);

	it.each(["AX", "BQ", "CW", "GG", "PS", "SS", "SX", "TW", "UM", "VA"])(
		"accepts %s, an officially assigned ISO 3166-1 alpha-2 code",
		(country) => {
			expect(parseHomeAddress({ postalCode: "12345", city: "Somewhere", country }).ok).toBe(true);
		},
	);

	it("accepts Kosovo (XK), the one user-assigned code allowed", () => {
		expect(parseHomeAddress({ postalCode: "10000", city: "Prishtina", country: "XK" })).toEqual({
			ok: true,
			value: expect.objectContaining({ country: "XK", postalCode: "10000" }),
		});
	});

	it("offers exactly the 249 officially assigned ISO 3166-1 alpha-2 codes plus Kosovo, each once", () => {
		expect(HOME_ADDRESS_COUNTRIES).toHaveLength(250);
		expect(new Set(HOME_ADDRESS_COUNTRIES).size).toBe(250);
		expect(HOME_ADDRESS_COUNTRIES).toContain("XK");
		for (const code of HOME_ADDRESS_COUNTRIES) expect(code).toMatch(/^[A-Z]{2}$/);
	});

	it("refuses fields over their length limit", () => {
		expect(
			parseHomeAddress({
				street: "s".repeat(121),
				additionalLine: "a".repeat(121),
				postalCode: "1".repeat(17),
				city: "c".repeat(101),
				country: "FR",
			}),
		).toEqual({
			ok: false,
			errors: {
				street: "street_too_long",
				additionalLine: "additional_line_too_long",
				postalCode: "postal_code_too_long",
				city: "city_too_long",
			},
		});
	});

	it("accepts fields at their length limit", () => {
		const parsed = parseHomeAddress({
			street: "s".repeat(120),
			additionalLine: "a".repeat(120),
			postalCode: "1".repeat(16),
			city: "c".repeat(100),
			country: "FR",
		});
		expect(parsed.ok).toBe(true);
	});
});
