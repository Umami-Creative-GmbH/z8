import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { avvHostingDetails } from "@/lib/avv/avv-details";
import {
	getLegalLanguage,
	getLegalMetadata,
	LEGAL_DOCUMENTS,
	LEGAL_PLACEHOLDER,
	type LegalDocumentId,
} from "./documents";
import type { LegalDocument, LegalSection } from "./types";

const documents = Object.entries(LEGAL_DOCUMENTS) as [LegalDocumentId, LegalDocument][];

function texts(sections: readonly LegalSection[]): string[] {
	return sections.flatMap(({ heading, body }) => [
		heading,
		...body.flatMap((block) => (typeof block === "string" ? [block] : block.list)),
	]);
}

describe("legal documents", () => {
	it.each(documents)("serves %s from its own page", (id) => {
		expect(existsSync(path.resolve(`src/app/[locale]/legal/${id}/page.tsx`))).toBe(true);
	});

	it.each(documents)("keeps the German and English %s in step", (_id, { text }) => {
		const shape = (sections: readonly LegalSection[]) => sections.length;
		expect(shape(text.en)).toBe(shape(text.de));
	});

	it.each(documents)("never marks %s final while details are missing", (_id, document) => {
		const missing = [...texts(document.text.de), ...texts(document.text.en)].filter((text) =>
			LEGAL_PLACEHOLDER.test(text),
		);
		if (document.status === "final") expect(missing).toEqual([]);
	});

	it.each(documents)("keeps the draft of %s out of search engines", (id, document) => {
		expect(getLegalMetadata(id).robots).toEqual(
			document.status === "draft" ? { index: false, follow: false } : undefined,
		);
	});

	it("names every subprocessor of the data processing agreement in the privacy policy", () => {
		for (const language of ["de", "en"] as const) {
			const policy = texts(LEGAL_DOCUMENTS.privacy.text[language]).join("\n");
			for (const { providerName } of avvHostingDetails.subprocessors) {
				expect(policy).toContain(providerName);
			}
		}
	});

	it.each([
		["de", "de"],
		["gsw", "de"],
		["en", "en"],
		["fr", "en"],
	])("shows %s readers the %s text", (locale, language) => {
		expect(getLegalLanguage(locale)).toBe(language);
	});
});
