/**
 * Child input (spec #2107, #2109). Pure and client-safe: the form checks as the
 * user types with the same rules the personal details module enforces before
 * anything is stored.
 *
 * A child is its own record with only its current values (ADR 0015): no
 * valid-from, no history. It stays recorded whatever its age until removed.
 */
import { Temporal } from "temporal-polyfill";

/** The employee gender values (`genderEnum`), which a child's gender reuses. */
export const CHILD_GENDERS = ["male", "female", "other"] as const;
export type ChildGender = (typeof CHILD_GENDERS)[number];

export const CHILD_NAME_MAX_LENGTH = 100;

/** A child as it is stored: names trimmed, a blank last name or no gender as none. */
export type ChildValue = {
	firstName: string;
	lastName: string | null;
	/** The child's date of birth, a plain calendar day, YYYY-MM-DD. */
	dateOfBirth: string;
	gender: ChildGender | null;
};

export type ChildInput = {
	firstName: string;
	lastName?: string | null;
	dateOfBirth: string;
	gender?: string | null;
};

export type ChildErrors = {
	firstName?: "first_name_required" | "first_name_too_long";
	lastName?: "last_name_too_long";
	dateOfBirth?: "date_of_birth_required" | "date_of_birth_invalid" | "date_of_birth_future";
	gender?: "gender_invalid";
};

export type ChildRefusal = NonNullable<ChildErrors[keyof ChildErrors]>;

/** A child's name as shown: the first name, then the last name when one is recorded. */
export function childDisplayName(child: Pick<ChildValue, "firstName" | "lastName">): string {
	return [child.firstName, child.lastName].filter(Boolean).join(" ");
}

function dateOfBirthError(
	input: string,
	today: Temporal.PlainDate,
): { error: ChildErrors["dateOfBirth"] } | { value: string } {
	if (input === "") return { error: "date_of_birth_required" };
	if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return { error: "date_of_birth_invalid" };
	let day: Temporal.PlainDate;
	try {
		day = Temporal.PlainDate.from(input, { overflow: "reject" });
	} catch {
		return { error: "date_of_birth_invalid" };
	}
	if (Temporal.PlainDate.compare(day, today) > 0) {
		return { error: "date_of_birth_future" };
	}
	return { value: day.toString() };
}

/**
 * Checks a child: a first name, a date of birth that is not after `today` (today
 * in the organization's timezone), an optional last name and an optional gender
 * from the employee gender values.
 */
export function parseChild(
	input: ChildInput,
	today: Temporal.PlainDate,
): { ok: true; value: ChildValue } | { ok: false; errors: ChildErrors } {
	const firstName = (input.firstName ?? "").trim();
	const lastName = (input.lastName ?? "").trim();
	const gender = (input.gender ?? "").trim();
	const errors: ChildErrors = {};
	if (firstName === "") errors.firstName = "first_name_required";
	else if (firstName.length > CHILD_NAME_MAX_LENGTH) errors.firstName = "first_name_too_long";
	if (lastName.length > CHILD_NAME_MAX_LENGTH) errors.lastName = "last_name_too_long";
	const dateOfBirth = dateOfBirthError((input.dateOfBirth ?? "").trim(), today);
	if ("error" in dateOfBirth) errors.dateOfBirth = dateOfBirth.error;
	const knownGender = CHILD_GENDERS.find((candidate) => candidate === gender);
	if (gender !== "" && !knownGender) errors.gender = "gender_invalid";
	if (Object.keys(errors).length > 0 || "error" in dateOfBirth) return { ok: false, errors };
	return {
		ok: true,
		value: {
			firstName,
			lastName: lastName === "" ? null : lastName,
			dateOfBirth: dateOfBirth.value,
			gender: knownGender ?? null,
		},
	};
}

/**
 * A correction: only the fields it changes, as entered. A field it leaves out
 * keeps its recorded value, so a correction made from a form opened before
 * someone else changed another field never undoes that change.
 */
export type ChildChanges = Partial<ChildInput>;

const CHILD_FIELDS = ["firstName", "lastName", "dateOfBirth", "gender"] as const;

/**
 * The child fields a correction enters, and none it left out: a field given as
 * `undefined` is left out, and anything that is not a child field is dropped.
 */
export function childChangesOf(input: ChildChanges): ChildChanges {
	const changes: ChildChanges = {};
	for (const key of CHILD_FIELDS) {
		const value = input[key];
		if (value !== undefined) Object.assign(changes, { [key]: value });
	}
	return changes;
}

/** The recorded child with a correction's fields entered over it, to check as a whole. */
export function withChildChanges(recorded: ChildValue, changes: ChildChanges): ChildInput {
	return { ...recorded, ...childChangesOf(changes) };
}

type ChildFormFields = Record<(typeof CHILD_FIELDS)[number], string>;

/**
 * The fields of a child form entered differently from those it started with,
 * compared as `parseChild` stores them (trimmed, a blank as none): an entry
 * differing only in whitespace changes nothing, so it is not sent to overwrite
 * a value someone else set since the form opened.
 */
export function enteredChildChanges(
	started: ChildFormFields,
	entered: ChildFormFields,
): Partial<ChildFormFields> {
	const changed: Partial<ChildFormFields> = {};
	for (const key of CHILD_FIELDS) {
		if (entered[key].trim() !== started[key].trim()) changed[key] = entered[key];
	}
	return changed;
}

/** The fields a correction asks to change: those where `asked` differs from what it captured. */
export function changedChildFields(captured: ChildValue, asked: ChildValue): Partial<ChildValue> {
	const changed: Partial<ChildValue> = {};
	for (const key of CHILD_FIELDS) {
		if (captured[key] !== asked[key]) Object.assign(changed, { [key]: asked[key] });
	}
	return changed;
}
