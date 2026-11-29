/**
 * #2105: printable equipment labels. What a person reads on each label, what a
 * phone camera reads from its QR code, and where the labels land on the page.
 */
import { describe, expect, it, vi } from "vitest";
import {
	pdfImagePlacements,
	pdfPageSizes,
	pdfQrCodeTexts,
	pdfTexts,
} from "./label-pdf.test.fixture";

vi.mock("server-only", () => ({}));

const { renderEquipmentLabelPdf } = await import("./label-pdf");

const laptop = {
	url: "https://app.z8.example/equipment/items/0b6f3c1e-2a4d-4e8f-9c1b-5d7a9e3f1a20",
	identifier: "LAP-0042",
	typeName: "Notebook Größe M",
};

describe("renderEquipmentLabelPdf", () => {
	vi.setConfig({ testTimeout: 30_000 });

	it("prints one 62 × 29 mm label with the identifier, type, organization and a QR code of the item URL", async () => {
		const pdf = await renderEquipmentLabelPdf({
			layout: "single",
			startPosition: 1,
			organizationName: "Bäckerei Müller GmbH",
			title: "Equipment labels",
			labels: [laptop],
		});

		expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		expect(pdfPageSizes(pdf)).toEqual([{ width: 62, height: 29 }]);
		const texts = pdfTexts(pdf);
		expect(texts).toContain("LAP-0042");
		expect(texts).toContain("Notebook Größe M");
		expect(texts).toContain("Bäckerei Müller GmbH");
		expect(pdfQrCodeTexts(pdf)).toEqual([laptop.url]);
	});

	it("puts a label on the A4 sheet at the chosen start position, so a partly used sheet can be reused", async () => {
		const pdf = await renderEquipmentLabelPdf({
			layout: "sheet",
			startPosition: 5,
			organizationName: "Analytical Engines",
			title: "Equipment labels",
			labels: [laptop],
		});

		expect(pdfPageSizes(pdf)).toEqual([{ width: 210, height: 297 }]);
		// Position 5 is the middle of the second row: 70–140 mm across, 37.5–74.5 mm down.
		expect(pdfImagePlacements(pdf)).toEqual([[expect.objectContaining({})]]);
		const [[qr]] = pdfImagePlacements(pdf) as [
			[{ x: number; y: number; width: number; height: number }],
		];
		expect(qr.x).toBeGreaterThanOrEqual(70);
		expect(qr.x + qr.width).toBeLessThanOrEqual(140);
		expect(qr.y).toBeGreaterThanOrEqual(37.5);
		expect(qr.y + qr.height).toBeLessThanOrEqual(74.5);
		expect(pdfQrCodeTexts(pdf)).toEqual([laptop.url]);
	});

	const items = ["01", "02", "03"].map((n) => ({
		url: `https://app.z8.example/equipment/items/0b6f3c1e-2a4d-4e8f-9c1b-5d7a9e3f1a${n}`,
		identifier: `PHONE-${n}`,
		typeName: "Phone",
	}));

	it("continues on a fresh sheet when the labels run past position 24", async () => {
		const pdf = await renderEquipmentLabelPdf({
			layout: "sheet",
			startPosition: 23,
			organizationName: "Analytical Engines",
			title: "Equipment labels",
			labels: items,
		});

		expect(pdfPageSizes(pdf)).toEqual([
			{ width: 210, height: 297 },
			{ width: 210, height: 297 },
		]);
		const [first, second] = pdfImagePlacements(pdf);
		// Positions 23 and 24 are the last row's middle and right; then position 1.
		expect(first?.map((qr) => [Math.floor(qr.x / 70), Math.floor((qr.y - 0.5) / 37)])).toEqual([
			[1, 7],
			[2, 7],
		]);
		expect(second?.map((qr) => [Math.floor(qr.x / 70), Math.floor((qr.y - 0.5) / 37)])).toEqual([
			[0, 0],
		]);
		expect(pdfQrCodeTexts(pdf).toSorted()).toEqual(items.map((item) => item.url));
		expect(pdfTexts(pdf)).toEqual(expect.arrayContaining(["PHONE-01", "PHONE-02", "PHONE-03"]));
	});

	it("prints one single label per page for a label printer, whatever the start position", async () => {
		const pdf = await renderEquipmentLabelPdf({
			layout: "single",
			startPosition: 7,
			organizationName: "Analytical Engines",
			title: "Equipment labels",
			labels: items,
		});

		expect(pdfPageSizes(pdf)).toEqual(items.map(() => ({ width: 62, height: 29 })));
		expect(pdfImagePlacements(pdf).map((page) => page.length)).toEqual([1, 1, 1]);
		expect(pdfQrCodeTexts(pdf).toSorted()).toEqual(items.map((item) => item.url));
	});
});
