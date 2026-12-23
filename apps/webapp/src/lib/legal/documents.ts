import type { Metadata } from "next";
import { agb } from "./agb";
import { imprint } from "./imprint";
import { privacy } from "./privacy";
import { terms } from "./terms";
import { trustCenter } from "./trust-center";
import type { LegalDocument, LegalLanguage } from "./types";

/** Keyed by the page's path below `/legal`. */
export const LEGAL_DOCUMENTS = {
	terms,
	privacy,
	imprint,
	agb,
	"trust-center": trustCenter,
} satisfies Record<string, LegalDocument>;

export type LegalDocumentId = keyof typeof LEGAL_DOCUMENTS;

/** Matches a detail that still has to be filled in. The capture group keeps it in `split`. */
export const LEGAL_PLACEHOLDER = /(\[[^\]]+\])/;

/** The documents exist in German and English only; Swiss German readers get the German text. */
export function getLegalLanguage(locale: string): LegalLanguage {
	return locale === "de" || locale === "gsw" ? "de" : "en";
}

export function getLegalMetadata(id: LegalDocumentId): Metadata {
	const document: LegalDocument = LEGAL_DOCUMENTS[id];
	return {
		title: `${document.title} | Z8`,
		...(document.status === "draft" ? { robots: { index: false, follow: false } } : {}),
	};
}
