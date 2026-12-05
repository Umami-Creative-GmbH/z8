import { describe, expect, it } from "vitest";
import { statutoryLegalNoteSchema, statutoryReasonSchema } from "./free-text-schema";

describe("the free text of a statutory acknowledgement", () => {
	it("takes a reason of up to 2000 characters, trimmed", () => {
		expect(statutoryReasonSchema.parse("  Covered a sick colleague \n")).toBe(
			"Covered a sick colleague",
		);
		expect(statutoryReasonSchema.safeParse("a".repeat(2000)).success).toBe(true);
		expect(statutoryReasonSchema.safeParse("a".repeat(2001)).success).toBe(false);
	});

	it("counts the 2000 characters after trimming", () => {
		const padded = ` ${"a".repeat(2000)} `;
		expect(statutoryReasonSchema.parse(padded)).toBe("a".repeat(2000));
		expect(statutoryLegalNoteSchema.parse(padded)).toBe("a".repeat(2000));
	});

	it("leaves a blank reason to the documenting command", () => {
		expect(statutoryReasonSchema.parse("")).toBe("");
		expect(statutoryReasonSchema.parse("   ")).toBe("");
	});

	it("takes a legal note of up to 2000 characters, trimmed", () => {
		expect(statutoryLegalNoteSchema.parse(" § 14 Abs. 2 ")).toBe("§ 14 Abs. 2");
		expect(statutoryLegalNoteSchema.safeParse("a".repeat(2000)).success).toBe(true);
		expect(statutoryLegalNoteSchema.safeParse("a".repeat(2001)).success).toBe(false);
	});
});
