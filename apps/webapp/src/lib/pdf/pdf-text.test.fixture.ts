import { createRequire } from "node:module";
import { dirname } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * The text items of each page, as a PDF reader extracts them: embedded fonts are
 * read through their Unicode mappings, so a missing mapping shows as lost text.
 */
export async function pdfPageTextItems(pdf: Uint8Array): Promise<string[][]> {
	return (await pdfPageTextRuns(pdf)).map((runs) => runs.map((run) => run.text));
}

/** One run of text as drawn: where it starts and how wide it is, in points from the page's left edge. */
export type PdfTextRun = { text: string; x: number; y: number; width: number };

/** The text runs of each page with their position and drawn width. */
export async function pdfPageTextRuns(pdf: Uint8Array): Promise<PdfTextRun[][]> {
	const task = getDocument({
		data: new Uint8Array(pdf),
		useSystemFonts: false,
		standardFontDataUrl: `${dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"))}/standard_fonts/`,
	});
	const document = await task.promise;
	try {
		const pages: PdfTextRun[][] = [];
		for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
			const page = await document.getPage(pageNumber);
			const content = await page.getTextContent();
			pages.push(
				content.items.map((item) =>
					"str" in item
						? {
								text: item.str,
								x: item.transform[4] ?? 0,
								y: item.transform[5] ?? 0,
								width: item.width,
							}
						: { text: "", x: 0, y: 0, width: 0 },
				),
			);
		}
		return pages;
	} finally {
		await task.destroy();
	}
}
