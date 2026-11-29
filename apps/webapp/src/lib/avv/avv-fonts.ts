import { loadPdfTextFonts, PdfFontCoverageError } from "@/lib/pdf/pdf-fonts";

type FontStore = typeof import("@react-pdf/renderer").Font;

/** Loaded only on export; fonts are self-hosted and embedded as PDF subsets. */
export async function loadAvvControllerFonts(
	Font: FontStore,
	values: string[],
) {
	try {
		return (await loadPdfTextFonts(Font, values)).families;
	} catch (error) {
		if (!(error instanceof PdfFontCoverageError)) throw error;
		throw new Error(
			`The AVV fonts cannot render ${error.codePoints.slice(0, 8).join(", ")}. Your profile has not been changed. Contact support to add font coverage.`,
		);
	}
}
