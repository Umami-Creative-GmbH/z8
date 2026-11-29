import { describe, expect, it } from "vitest";
import { CHILD_NAME_MAX_LENGTH, parseChild } from "./child";

/** 28 November 2026 in the organization's timezone. */
const TODAY = "2026-11-28";

describe("parseChild", () => {
	it("accepts a child with every field, names trimmed", () => {
		expect(
			parseChild(
				{
					firstName: "  Lena ",
					lastName: " Mustermann ",
					dateOfBirth: "2019-04-03",
					gender: "female",
				},
				TODAY,
			),
		).toEqual({
			ok: true,
			value: {
				firstName: "Lena",
				lastName: "Mustermann",
				dateOfBirth: "2019-04-03",
				gender: "female",
			},
		});
	});

	it("keeps a blank last name and no gender as none", () => {
		expect(
			parseChild(
				{ firstName: "Ben", lastName: "  ", dateOfBirth: "2024-01-31", gender: "" },
				TODAY,
			),
		).toEqual({
			ok: true,
			value: { firstName: "Ben", lastName: null, dateOfBirth: "2024-01-31", gender: null },
		});
		expect(parseChild({ firstName: "Ben", dateOfBirth: "2024-01-31" }, TODAY)).toMatchObject({
			ok: true,
			value: { lastName: null, gender: null },
		});
	});

	it("requires a first name and a date of birth", () => {
		expect(parseChild({ firstName: " ", dateOfBirth: "" }, TODAY)).toEqual({
			ok: false,
			errors: { firstName: "first_name_required", dateOfBirth: "date_of_birth_required" },
		});
	});

	it("bounds the names", () => {
		const long = "x".repeat(CHILD_NAME_MAX_LENGTH + 1);
		expect(
			parseChild({ firstName: long, lastName: long, dateOfBirth: "2020-01-01" }, TODAY),
		).toEqual({
			ok: false,
			errors: { firstName: "first_name_too_long", lastName: "last_name_too_long" },
		});
		expect(
			parseChild(
				{ firstName: "x".repeat(CHILD_NAME_MAX_LENGTH), dateOfBirth: "2020-01-01" },
				TODAY,
			),
		).toMatchObject({ ok: true });
	});

	it("takes a date of birth up to today in the organization's timezone, never a later day", () => {
		expect(parseChild({ firstName: "Mia", dateOfBirth: TODAY }, TODAY)).toMatchObject({ ok: true });
		expect(parseChild({ firstName: "Mia", dateOfBirth: "2026-11-29" }, TODAY)).toEqual({
			ok: false,
			errors: { dateOfBirth: "date_of_birth_future" },
		});
	});

	it("refuses a day that does not exist or is not a plain date", () => {
		for (const dateOfBirth of ["2023-02-29", "2023-13-01", "03.04.2019", "2019-04-03T00:00"]) {
			expect(parseChild({ firstName: "Mia", dateOfBirth }, TODAY)).toEqual({
				ok: false,
				errors: { dateOfBirth: "date_of_birth_invalid" },
			});
		}
	});

	it("takes a gender only from the employee gender values", () => {
		for (const gender of ["male", "female", "other"]) {
			expect(
				parseChild({ firstName: "Sam", dateOfBirth: "2020-01-01", gender }, TODAY),
			).toMatchObject({ ok: true, value: { gender } });
		}
		expect(
			parseChild({ firstName: "Sam", dateOfBirth: "2020-01-01", gender: "diverse" }, TODAY),
		).toEqual({ ok: false, errors: { gender: "gender_invalid" } });
	});
});
