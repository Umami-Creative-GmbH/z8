/**
 * Reads a rendered equipment label PDF (#2105) the way a printer and a phone
 * camera would: page sizes, where each QR code sits on its page, and what every
 * QR code decodes to. It knows only enough of PDF for the files
 * `renderEquipmentLabelPdf` writes, and fails loudly on anything else.
 */
import jsQR from "jsqr";
import { numberIn, streamsOf } from "@/lib/time-tracking/kiosk/badge-pdf.test.fixture";

export { pdfTexts } from "@/lib/time-tracking/kiosk/badge-pdf.test.fixture";

const POINTS_PER_MM = 72 / 25.4;
const mm = (points: number) => Math.round((points / POINTS_PER_MM) * 10) / 10;

/** Each page's size in millimetres, in page order. */
export function pdfPageSizes(pdf: Buffer): { width: number; height: number }[] {
	const text = pdf.toString("latin1");
	return [...text.matchAll(/\/Type \/Page\b[\s\S]*?\/MediaBox \[([^\]]*)\]/g)].map((match) => {
		const [, , width, height] = (match[1] ?? "").trim().split(/\s+/).map(Number);
		if (width === undefined || height === undefined) throw new Error("Page without a MediaBox");
		return { width: mm(width), height: mm(height) };
	});
}

/**
 * Where each image is drawn, per page content stream in page order: its top
 * left corner and size in millimetres from the page's top left corner.
 */
export function pdfImagePlacements(
	pdf: Buffer,
): { x: number; y: number; width: number; height: number }[][] {
	const pageHeights = pdfPageSizes(pdf).map((size) => size.height * POINTS_PER_MM);
	const contents = streamsOf(pdf)
		.filter((stream) => !/\/Subtype \/Image/.test(stream.dictionary))
		.map((stream) => stream.data.toString("latin1"))
		.filter((content) => /\bDo\b|\bTJ\b/.test(content));
	if (contents.length !== pageHeights.length)
		throw new Error("Expected one content stream per page");
	return contents.map((content, page) => {
		const pageHeight = pageHeights[page] ?? 0;
		type Matrix = [number, number, number, number, number, number];
		let ctm: Matrix = [1, 0, 0, 1, 0, 0];
		const saved: Matrix[] = [];
		const placements: { x: number; y: number; width: number; height: number }[] = [];
		// Only the graphics state operators that move images: save, restore, concat and draw.
		const operators = /(?<=^|\s)(q|Q)(?=\s|$)|((?:[-\d.]+ ){6})cm|\/\w+ Do/g;
		for (const match of content.matchAll(operators)) {
			if (match[1] === "q") saved.push(ctm);
			else if (match[1] === "Q") ctm = saved.pop() ?? [1, 0, 0, 1, 0, 0];
			else if (match[2]) {
				const [a, b, c, d, e, f] = match[2].trim().split(" ").map(Number) as Matrix;
				const [A, B, C, D, E, F] = ctm;
				ctm = [
					a * A + b * C,
					a * B + b * D,
					c * A + d * C,
					c * B + d * D,
					e * A + f * C + E,
					e * B + f * D + F,
				];
			} else {
				// An image fills the unit square of the current matrix; PDF space starts bottom left.
				const [a, , , d, e, f] = ctm;
				const xs = [e, e + a];
				const ys = [f, f + d];
				placements.push({
					x: mm(Math.min(...xs)),
					y: mm(pageHeight - Math.max(...ys)),
					width: mm(Math.abs(a)),
					height: mm(Math.abs(d)),
				});
			}
		}
		return placements;
	});
}

/** What each of the PDF's RGB images decodes to as a QR code, in drawing order of the streams. */
export function pdfQrCodeTexts(pdf: Buffer): (string | null)[] {
	return streamsOf(pdf)
		.filter(
			(stream) =>
				/\/Subtype \/Image/.test(stream.dictionary) && /\/DeviceRGB/.test(stream.dictionary),
		)
		.map((image) => {
			const width = numberIn(image.dictionary, "Width");
			const height = numberIn(image.dictionary, "Height");
			if (image.data.length !== width * height * 3) throw new Error("Unexpected PDF image layout");
			const rgba = new Uint8ClampedArray(width * height * 4);
			for (let pixel = 0; pixel < width * height; pixel += 1) {
				rgba[pixel * 4] = image.data[pixel * 3] ?? 0;
				rgba[pixel * 4 + 1] = image.data[pixel * 3 + 1] ?? 0;
				rgba[pixel * 4 + 2] = image.data[pixel * 3 + 2] ?? 0;
				rgba[pixel * 4 + 3] = 255;
			}
			return jsQR(rgba, width, height)?.data ?? null;
		});
}
