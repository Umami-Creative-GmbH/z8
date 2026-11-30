import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import {
	CHILD_NAME_MAX_LENGTH,
	childChangesOf,
	enteredChildChanges,
	parseChild,
	withChildChanges,
} from "./child";

/** 28 November 2026 in the organization's timezone. */
const TODAY = Temporal.PlainDate.from("2026-11-28");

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
		expect(parseChild({ firstName: "Mia", dateOfBirth: TODAY.toString() }, TODAY)).toMatchObject({
			ok: true,
		});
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

describe("withChildChanges", () => {
	const LENA = {
		firstName: "Lena",
		lastName: "Mustermann",
		dateOfBirth: "2019-04-03",
		gender: "female" as const,
	};

	it("changes only the fields a correction names, keeping the rest as recorded", () => {
		expect(withChildChanges(LENA, { firstName: "Lenna" })).toEqual({ ...LENA, firstName: "Lenna" });
		expect(withChildChanges(LENA, { firstName: undefined, dateOfBirth: undefined })).toEqual(LENA);
	});

	it("clears an optional field a correction names as blank or none", () => {
		expect(withChildChanges(LENA, { lastName: "", gender: null })).toEqual({
			...LENA,
			lastName: "",
			gender: null,
		});
	});
});

describe("childChangesOf", () => {
	it("keeps only the child fields a correction enters, none it left out and nothing else", () => {
		const entered = {
			employeeId: "employee",
			childId: "child",
			firstName: "Lenna",
			lastName: null,
			dateOfBirth: undefined,
		};
		expect(childChangesOf(entered)).toEqual({ firstName: "Lenna", lastName: null });
	});
});

describe("enteredChildChanges", () => {
	it("names only the fields entered differently from those the form started with", () => {
		const started = { firstName: "Lena", lastName: "", dateOfBirth: "2019-04-03", gender: "" };
		expect(enteredChildChanges(started, { ...started, firstName: "Lenna" })).toEqual({
			firstName: "Lenna",
		});
		expect(enteredChildChanges(started, { ...started, gender: "female", lastName: "M" })).toEqual({
			lastName: "M",
			gender: "female",
		});
		expect(enteredChildChanges(started, started)).toEqual({});
	});

	it("does not name a field whose entry differs only in the whitespace the module trims", () => {
		const started = {
			firstName: "Lena",
			lastName: "Meyer",
			dateOfBirth: "2019-04-03",
			gender: "female",
		};
		expect(
			enteredChildChanges(started, {
				firstName: " Lena",
				lastName: "Meyer ",
				dateOfBirth: "2019-04-03 ",
				gender: "female",
			}),
		).toEqual({});
		// A blank last name is none, however many spaces it holds.
		expect(
			enteredChildChanges({ ...started, lastName: "" }, { ...started, lastName: "   " }),
		).toEqual({});
		expect(enteredChildChanges(started, { ...started, lastName: " Meier " })).toEqual({
			lastName: " Meier ",
		});
	});
});
