import { describe, expect, it } from "vitest";
import { documentFreeText } from "./define-documentation";

describe("documenting free-text evidence", () => {
	it("records the reason and legal note with the metadata worth keeping", () => {
		expect(
			documentFreeText(
				{ reason: "Covered a sick colleague", legalNote: "§ 7 ArbZG" },
				{ week: 48 },
			),
		).toEqual({
			reason: "Covered a sick colleague",
			legalNote: "§ 7 ArbZG",
			metadata: { week: 48 },
		});
	});

	it("records no legal note when none was given", () => {
		expect(documentFreeText({ reason: "Covered a sick colleague" })).toEqual({
			reason: "Covered a sick colleague",
			legalNote: null,
		});
	});
});
