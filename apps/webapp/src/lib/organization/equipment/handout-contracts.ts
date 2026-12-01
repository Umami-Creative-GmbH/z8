import { z } from "zod";

/**
 * The equipment handout PDF (#2168, spec #2165): a receipt document
 * (Übergabeprotokoll) the employee signs on paper. Its wording is German or
 * English; the UI preselects the employee's language.
 */
export const EQUIPMENT_HANDOUT_PDF_LANGUAGES = ["de", "en"] as const;
export type EquipmentHandoutPdfLanguage = (typeof EQUIPMENT_HANDOUT_PDF_LANGUAGES)[number];

export const equipmentHandoutPrintSchema = z.strictObject({
	handoutId: z.uuid(),
	language: z.enum(EQUIPMENT_HANDOUT_PDF_LANGUAGES),
});
export type EquipmentHandoutPrint = z.infer<typeof equipmentHandoutPrintSchema>;

/** The PDF language for a person's UI language: German stays German, everything else prints English. */
export function equipmentHandoutPdfLanguage(
	locale: string | null | undefined,
): EquipmentHandoutPdfLanguage {
	return locale?.toLowerCase().startsWith("de") ? "de" : "en";
}

/**
 * Why a well-formed print is refused, as `ValidationError.refusal`:
 * - `unprintable_characters`: a text the PDF fonts cannot draw; details
 *   `{ characters }`, the code points as `U+XXXX`.
 */
export type EquipmentHandoutRefusal = "unprintable_characters";

/** A printable handout PDF, base64, as the print action returns it. */
export type EquipmentHandoutPdf = { filename: string; pdf: string };
