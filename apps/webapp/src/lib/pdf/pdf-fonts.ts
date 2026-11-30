/**
 * Self-hosted text fonts for `@react-pdf/renderer` documents (AVV, equipment
 * labels): Noto Sans, with Droid Sans Fallback for scripts it lacks (CJK).
 * They are embedded as PDF subsets, so a document renders the same everywhere.
 * Client-safe: the AVV download renders in the browser.
 */
type FontStore = typeof import("@react-pdf/renderer").Font;
type LoadedFont = NonNullable<ReturnType<FontStore["getFont"]>["data"]>;

const primaryFamily = "PdfNotoSans";
const fallbackFamily = "PdfDroidSansFallback";

/** Some characters are covered by neither font; `codePoints` names them as `U+XXXX`. */
export class PdfFontCoverageError extends Error {
	readonly codePoints: string[];
	constructor(codePoints: string[]) {
		super(`The PDF fonts cannot render ${codePoints.join(", ")}.`);
		this.name = "PdfFontCoverageError";
		this.codePoints = codePoints;
	}
}

/** The loaded fonts: their families for a `fontFamily` style, and how wide a text sets. */
export type PdfTextFonts = {
	families: string[];
	/** The advance width of `text` at `fontSize`, in points, with each character in the font that draws it. */
	widthOf: (text: string, fontSize: number) => number;
};

async function loadFont(Font: FontStore, family: string, filename: string) {
	if (!Font.getRegisteredFontFamilies().includes(family)) {
		// The supported download runs in the browser. Node document consumers run
		// from apps/webapp, using the same public assets without a network request.
		const directory =
			typeof window === "undefined" ? `${process.cwd()}/public/fonts/avv` : "/fonts/avv";
		Font.register({ family, src: `${directory}/${filename}` });
	}
	await Font.load({ fontFamily: family });
	const font = Font.getFont({ fontFamily: family }).data;
	if (!font) throw new Error("Could not load the PDF font");
	// Seed Unicode mappings before subsetting can cache composite components
	// without code points (e.g. Latin a inside Cyrillic а). Otherwise a later
	// download can render correctly but lose those letters in extracted text.
	for (const codePoint of font.characterSet) font.glyphForCodePoint(codePoint);
	return font;
}

const codePointOf = (character: string) => character.codePointAt(0) ?? 0;
const covers = (font: LoadedFont, character: string) =>
	font.hasGlyphForCodePoint(codePointOf(character));

/**
 * Loads the fonts the given texts need: Noto Sans, plus the fallback only when
 * a character needs it. Throws `PdfFontCoverageError` when a character is in
 * neither, rather than print a missing glyph.
 */
export async function loadPdfTextFonts(Font: FontStore, values: string[]): Promise<PdfTextFonts> {
	const primary = await loadFont(Font, primaryFamily, "NotoSans-Regular.ttf");
	const missing = [...new Set(values.join(""))].filter((character) => !covers(primary, character));
	const fallback = missing.length
		? await loadFont(Font, fallbackFamily, "DroidSansFallbackFull.ttf")
		: null;
	const unsupported = missing.filter((character) => !fallback || !covers(fallback, character));
	if (unsupported.length)
		throw new PdfFontCoverageError(
			unsupported.map(
				(character) => `U+${codePointOf(character).toString(16).toUpperCase().padStart(4, "0")}`,
			),
		);
	return {
		families: fallback ? [primaryFamily, fallbackFamily] : [primaryFamily],
		widthOf: (text, fontSize) => {
			let units = 0;
			for (const character of text) {
				const font = covers(primary, character) || !fallback ? primary : fallback;
				units += font.glyphForCodePoint(codePointOf(character)).advanceWidth / font.unitsPerEm;
			}
			return units * fontSize;
		},
	};
}
