import { describe, expect, it } from "vitest";
import { changeOf } from "./changes";

const A = { id: "a", name: "Erika", relationship: "partner", phoneNumber: "0171 1" };
const B = { id: "b", name: "Max", relationship: "father", phoneNumber: "030 1" };

function before(...emergencyContacts: (typeof A)[]) {
	return { emergencyContacts, privatePhoneNumber: null };
}

describe("changeOf", () => {
	it("counts removing the first contact as one removal, not a change and a removal", () => {
		expect(changeOf(before(A, B), { emergencyContacts: [B], privatePhoneNumber: null })).toEqual({
			emergencyContacts: { added: 0, changed: 0, removed: 1 },
			privatePhoneNumber: null,
		});
	});

	it("counts a changed contact by its id, wherever it now is", () => {
		expect(
			changeOf(before(A, B), {
				emergencyContacts: [{ ...B, phoneNumber: "030 2" }],
				privatePhoneNumber: null,
			}).emergencyContacts,
		).toEqual({ added: 0, changed: 1, removed: 1 });
	});

	it("counts a contact without a known id as added, and the one it replaced as removed", () => {
		const unsaved = { name: A.name, relationship: A.relationship, phoneNumber: A.phoneNumber };
		expect(
			changeOf(before(A), {
				emergencyContacts: [unsaved, { ...B, id: "unknown" }],
				privatePhoneNumber: null,
			}).emergencyContacts,
		).toEqual({ added: 2, changed: 0, removed: 1 });
	});

	it("counts swapped contacts as changed: their order is the employee's", () => {
		expect(
			changeOf(before(A, B), { emergencyContacts: [B, A], privatePhoneNumber: null })
				.emergencyContacts,
		).toEqual({ added: 0, changed: 2, removed: 0 });
	});

	it("finds nothing changed when the same contacts come back unchanged", () => {
		expect(changeOf(before(A, B), { emergencyContacts: [A, B], privatePhoneNumber: null })).toEqual(
			{ emergencyContacts: null, privatePhoneNumber: null },
		);
	});
});
