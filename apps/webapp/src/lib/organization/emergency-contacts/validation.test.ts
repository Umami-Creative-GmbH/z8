import { describe, expect, it } from "vitest";
import {
	parseEmergencyContact,
	parseEmergencyContactsInput,
	parsePhoneNumber,
	parsePrivatePhoneNumber,
} from "./validation";

describe("parseEmergencyContact", () => {
	it("trims the name, relationship and phone number", () => {
		expect(
			parseEmergencyContact({
				name: "  Erika Mustermann ",
				relationship: " partner ",
				phoneNumber: " +49 171 2345678 ",
			}),
		).toEqual({
			ok: true,
			value: { name: "Erika Mustermann", relationship: "partner", phoneNumber: "+49 171 2345678" },
		});
	});

	it("names every refused field", () => {
		expect(parseEmergencyContact({ name: " ", relationship: "", phoneNumber: "call me" })).toEqual({
			ok: false,
			errors: {
				name: "name_required",
				relationship: "relationship_required",
				phoneNumber: "phone_number_format",
			},
		});
	});

	it("refuses a name over 100 characters and a relationship over 50", () => {
		expect(
			parseEmergencyContact({
				name: "a".repeat(101),
				relationship: "b".repeat(51),
				phoneNumber: "0301234567",
			}),
		).toEqual({
			ok: false,
			errors: { name: "name_too_long", relationship: "relationship_too_long" },
		});
		expect(
			parseEmergencyContact({
				name: "a".repeat(100),
				relationship: "b".repeat(50),
				phoneNumber: "0301234567",
			}).ok,
		).toBe(true);
	});
});

describe("parsePrivatePhoneNumber", () => {
	it("takes a blank or missing number as none, since it is voluntary", () => {
		expect(parsePrivatePhoneNumber("  ")).toEqual({ ok: true, value: null });
		expect(parsePrivatePhoneNumber(null)).toEqual({ ok: true, value: null });
		expect(parsePrivatePhoneNumber(undefined)).toEqual({ ok: true, value: null });
	});

	it("checks a given number like any phone number", () => {
		expect(parsePrivatePhoneNumber(" 0171 2345678 ")).toEqual({ ok: true, value: "0171 2345678" });
		expect(parsePrivatePhoneNumber("0171 CALL ME")).toEqual({
			ok: false,
			code: "phone_number_format",
		});
	});
});

describe("parseEmergencyContactsInput", () => {
	const contact = { name: "Erika", relationship: "mother", phoneNumber: "0301234567" };

	it("accepts no contacts, one or two", () => {
		for (const contacts of [[], [contact], [contact, { ...contact, name: "Max" }]]) {
			expect(
				parseEmergencyContactsInput({ emergencyContacts: contacts, privatePhoneNumber: null }).ok,
			).toBe(true);
		}
	});

	it("refuses a third contact", () => {
		expect(
			parseEmergencyContactsInput({
				emergencyContacts: [contact, contact, contact],
				privatePhoneNumber: null,
			}),
		).toEqual({ ok: false, code: "too_many_contacts" });
	});

	it("names the refused fields of each contact by its position, and of the private phone number", () => {
		expect(
			parseEmergencyContactsInput({
				emergencyContacts: [contact, { ...contact, phoneNumber: "" }],
				privatePhoneNumber: "abc",
			}),
		).toEqual({
			ok: false,
			code: "invalid_input",
			fields: {
				emergencyContacts: { 1: { phoneNumber: "phone_number_required" } },
				privatePhoneNumber: "phone_number_format",
			},
		});
	});
});

describe("parsePhoneNumber", () => {
	it.each([["+49 30 1234567"], ["030/1234567"], ["(0)30-123 45 67"], ["0049 (30) 123-4567"]])(
		"accepts %s",
		(phoneNumber) => {
			expect(parsePhoneNumber(phoneNumber)).toEqual({ ok: true, value: phoneNumber });
		},
	);

	it("trims the number", () => {
		expect(parsePhoneNumber("  +49 171 2345678 \t")).toEqual({
			ok: true,
			value: "+49 171 2345678",
		});
	});

	it("refuses a blank number", () => {
		expect(parsePhoneNumber("   ")).toEqual({ ok: false, code: "phone_number_required" });
	});

	it.each([["0171 2345678 ext. 12"], ["+49.30.1234567"], ["0171#2345678"], ["+49 30 12a4567"]])(
		"refuses %s, which has characters other than digits, spaces, + - / and parentheses",
		(phoneNumber) => {
			expect(parsePhoneNumber(phoneNumber)).toEqual({ ok: false, code: "phone_number_format" });
		},
	);

	it("refuses a number without digits", () => {
		expect(parsePhoneNumber("+ ( ) - /")).toEqual({ ok: false, code: "phone_number_format" });
	});

	it("accepts a number of 30 characters and refuses a longer one", () => {
		const longest = "+49 30 1234 5678 9012 3456 789";
		expect(longest).toHaveLength(30);
		expect(parsePhoneNumber(longest)).toEqual({ ok: true, value: longest });
		expect(parsePhoneNumber(`${longest}0`)).toEqual({ ok: false, code: "phone_number_too_long" });
	});
});
