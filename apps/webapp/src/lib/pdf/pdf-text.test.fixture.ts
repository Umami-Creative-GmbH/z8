import { createRequire } from "node:module";
import { dirname } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * The text items of each page, as a PDF reader extracts them: embedded fonts are
 * read through their Unicode mappings, so a missing mapping shows as lost text.
 */
export async function pdfPageTextItems(pdf: Uint8Array): Promise<string[][]> {
	const task = getDocument({
		data: new Uint8Array(pdf),
		useSystemFonts: false,
		standardFontDataUrl: `${dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"))}/standard_fonts/`,
	});
	const document = await task.promise;
	try {
		const pages: string[][] = [];
		for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
			const page = await document.getPage(pageNumber);
			const content = await page.getTextContent();
			pages.push(content.items.map((item) => ("str" in item ? item.str : "")));
		}
		return pages;
	} finally {
		await task.destroy();
	}
}
