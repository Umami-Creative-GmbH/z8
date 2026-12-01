import type { PdfTextFonts } from "./pdf-fonts";

/** Break opportunities: after a space, hyphen, slash, underscore or full stop. */
const SEGMENTS = /[^\s\-/_.]*[\s\-/_.]?/gu;

/**
 * `text` in lines no wider than `width` points at `fontSize`: broken after a
 * space or separator where one fits, else between characters, never with an
 * added hyphen. Every character is kept, so an identifier with no break
 * opportunity still fits its box.
 */
export function wrapPdfLines(
	fonts: PdfTextFonts,
	text: string,
	width: number,
	fontSize: number,
): string[] {
	const fits = (line: string) => fonts.widthOf(line.trimEnd(), fontSize) <= width;
	const lines: string[] = [];
	let line = "";
	for (const segment of text.match(SEGMENTS) ?? []) {
		if (!segment) continue;
		if (fits(line + segment)) {
			line += segment;
			continue;
		}
		if (line) lines.push(line.trimEnd());
		line = "";
		for (const character of segment) {
			if (line && !fits(line + character)) {
				lines.push(line);
				line = "";
			}
			line += character;
		}
	}
	if (line.trimEnd()) lines.push(line.trimEnd());
	return lines;
}
