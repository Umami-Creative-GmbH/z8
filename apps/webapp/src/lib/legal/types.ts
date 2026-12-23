/** A paragraph, or a bulleted list. Text in [square brackets] is a detail still to be filled in. */
export type LegalBlock = string | { list: readonly string[] };

export interface LegalSection {
	heading: string;
	body: readonly LegalBlock[];
}

export interface LegalDocument {
	/** Metadata title. The visible heading uses the footer's translated label. */
	title: string;
	titleKey: string;
	titleDefault: string;
	/**
	 * Drafts show a notice and are not indexed. Set to "final" only after legal review;
	 * a test rejects a final document that still has [placeholders].
	 */
	status: "draft" | "final";
	text: Record<LegalLanguage, readonly LegalSection[]>;
}

export type LegalLanguage = "de" | "en";
