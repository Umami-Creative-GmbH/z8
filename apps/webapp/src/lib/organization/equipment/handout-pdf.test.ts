/**
 * #2168: the equipment handout receipt (Übergabeprotokoll). What the employee
 * and the issuing staff member read on the paper they sign.
 */
import { describe, expect, it, vi } from "vitest";
import { pdfPageTextRuns } from "@/lib/pdf/pdf-text.test.fixture";
import { pdfPageTexts } from "./label-pdf.test.fixture";

vi.mock("server-only", () => ({}));

const { renderEquipmentHandoutPdf } = await import("./handout-pdf");
const { equipmentHandoutPdfDefaultText } = await import("./handout-pdf-text");

const handout = {
	reference: "H-7F3A2C1E",
	timezone: "Europe/Berlin",
	organization: {
		name: "Bäckerei Müller GmbH",
		address: ["Hauptstraße 5", "10115 Berlin", "DE"],
	},
	employee: { name: "Jürgen Weiß", personnelNumber: "P-0042" },
	issuedBy: "Anna Officer",
	handoutDate: "2026-11-30",
	// 23:30 UTC on 30 November is already 1 December in Berlin.
	recordedAt: "2026-11-30T23:30:00Z",
	linesRemoved: false,
	lines: [
		{
			typeName: "Notebook Größe M",
			identifier: "LAP-0042",
			serialNumber: "SN-998877",
			quantity: 1,
			condition: "good" as const,
			accessories: [
				{ name: "Netzteil 65 W", quantity: 1 },
				{ name: "Tasche", quantity: 2 },
			],
			returnRequired: true,
			returnDeadline: "2027-03-31",
			corrected: false,
		},
	],
};

const textOf = async (pdf: Buffer) => (await pdfPageTexts(pdf)).join("");

describe("renderEquipmentHandoutPdf", () => {
	vi.setConfig({ testTimeout: 30_000 });

	it("prints an English receipt with the organization, employee, staff member, reference and each line", async () => {
		const pdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
		});

		expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		const text = await textOf(pdf);
		for (const shown of [
			"Equipment handout",
			"Bäckerei Müller GmbH",
			"Hauptstraße 5",
			"10115 Berlin",
			"Jürgen Weiß",
			"P-0042",
			"Anna Officer",
			"H-7F3A2C1E",
			"Nov 30, 2026",
			"Notebook Größe M",
			"LAP-0042",
			"SN-998877",
			"Good",
			"Mar 31, 2027",
			"Europe/Berlin",
			// The accessories that went out with the item, as counted at issue.
			"Accessories",
			"1 × Netzteil 65 W",
			"2 × Tasche",
		])
			expect(text).toContain(shown);
		// A narrow table cell wraps between words, which the text extraction joins without a space.
		expect(text.replace(/\s/g, "")).toContain("Returnrequired");
		// The neutral receipt sentence and both signature fields.
		expect(text).toContain("received the equipment listed above");
		expect(text).toContain("Signature employee");
		expect(text).toContain("Signature staff member");
		// The recording instant is shown in the organization's zone, not UTC.
		expect(text).toContain("Dec 1, 2026");
		// No liability or pay-deduction clause.
		expect(text.toLowerCase()).not.toMatch(/liab|deduct|salary|wage/);
	});

	it("prints the same handout in German with German dates", async () => {
		const pdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "de",
			text: equipmentHandoutPdfDefaultText("de"),
		});

		const text = await textOf(pdf);
		for (const shown of [
			"Übergabeprotokoll",
			"30. Nov. 2026",
			"31. März 2027",
			"Zubehör",
			"Unterschrift Mitarbeiter",
		])
			expect(text).toContain(shown);
		// A narrow table cell wraps between words, which the text extraction joins without a space.
		expect(text.replace(/\s/g, "")).toContain("Rückgabeerforderlich");
		expect(text).not.toContain("Equipment handout");
	});

	it("prints quantity lines, kept equipment, a missing personnel number and the display-name fallback", async () => {
		const pdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
			organization: { name: "Analytical Engines", address: [] },
			employee: { name: "Ada Lovelace", personnelNumber: null },
			lines: [
				{
					typeName: "T-Shirt",
					identifier: null,
					serialNumber: null,
					quantity: 3,
					condition: "worn",
					accessories: [],
					returnRequired: false,
					returnDeadline: null,
					corrected: false,
				},
			],
		});

		const text = await textOf(pdf);
		for (const shown of ["Analytical Engines", "Ada Lovelace", "T-Shirt", "3", "Worn", "Keep"])
			expect(text).toContain(shown);
		expect(text).not.toContain("Personnel number");
	});

	it("marks a line corrected later and notes lines removed by retention", async () => {
		const pdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
			linesRemoved: true,
			lines: [{ ...handout.lines[0], corrected: true }],
		});

		const text = await textOf(pdf);
		expect(text).toContain("corrected later, see Z8");
		expect(text).toContain("removed under the record retention policy");
	});

	it("wraps a 100-character identifier and serial number inside their own columns", async () => {
		const identifier = `LAP-${"X".repeat(96)}`;
		const serialNumber = `SN-${"Y".repeat(97)}`;
		const pdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
			lines: [{ ...handout.lines[0], identifier, serialNumber }],
		});

		const [runs = []] = await pdfPageTextRuns(pdf);
		const startOf = (heading: string) => {
			const run = runs.find((candidate) => candidate.text === heading);
			if (!run) throw new Error(`No ${heading} heading`);
			return run.x;
		};
		const parts = (marker: string) => runs.filter((run) => run.text.includes(marker));
		const columns = [
			{ parts: parts("XXX"), from: startOf("Identifier"), to: startOf("Serial number") },
			{ parts: parts("YYY"), from: startOf("Serial number"), to: startOf("Qty") },
		];
		for (const column of columns) {
			// Broken onto several lines, each drawn within its own column.
			expect(column.parts.length).toBeGreaterThan(1);
			for (const part of column.parts) {
				expect(part.x).toBeGreaterThanOrEqual(column.from - 0.5);
				expect(part.x + part.width).toBeLessThanOrEqual(column.to + 0.5);
			}
		}
		// Every character is still printed.
		const text = (await textOf(pdf)).replace(/\s/g, "");
		expect(text).toContain(identifier);
		expect(text).toContain(serialNumber);
	});

	it("prints every one of 50 long accessories, continuing the line on the next page with the column headings", async () => {
		const accessories = Array.from({ length: 50 }, (_, index) => ({
			name: `Accessory ${String(index).padStart(2, "0")} ${"Z".repeat(86)}`,
			quantity: 99,
		}));
		const pdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
			lines: [{ ...handout.lines[0], accessories }],
		});

		const pages = await pdfPageTexts(pdf);
		expect(pages.length).toBeGreaterThan(1);
		const text = pages.join("").replace(/\s/g, "");
		for (const accessory of accessories)
			expect(text).toContain(`99×${accessory.name}`.replace(/\s/g, ""));
		// The column headings repeat above the continued line.
		for (const page of pages) expect(page).toContain("Accessories");
	});

	it("refuses a name no PDF font can draw instead of printing missing glyphs", async () => {
		await expect(
			renderEquipmentHandoutPdf({
				...handout,
				language: "en",
				text: equipmentHandoutPdfDefaultText("en"),
				employee: { name: "Ada 😀", personnelNumber: null },
			}),
		).rejects.toMatchObject({ codePoints: ["U+1F600"] });
	});

	it("prints the snapshotted usable-until date in English and German inside the type column, and omits it when absent (#2185)", async () => {
		const datedLine = { ...handout.lines[0], usableUntilDate: "2027-06-30" };
		const englishPdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
			lines: [datedLine],
		});
		const englishText = await textOf(englishPdf);
		expect(englishText).toContain("Usable until:");
		expect(englishText).toContain("Jun 30, 2027");
		const [runs = []] = await pdfPageTextRuns(englishPdf);
		const typeStart = runs.find((run) => run.text === "Type")?.x;
		const identifierStart = runs.find((run) => run.text === "Identifier")?.x;
		if (typeStart === undefined || identifierStart === undefined)
			throw new Error("Missing Type or Identifier heading");
		const usableUntilRuns = runs.filter(
			(run) => run.text.includes("Usable") || (run.text.includes("2027") && run.x < identifierStart),
		);
		expect(usableUntilRuns.length).toBeGreaterThan(0);
		for (const run of usableUntilRuns) {
			expect(run.x).toBeGreaterThanOrEqual(typeStart - 0.5);
			expect(run.x + run.width).toBeLessThanOrEqual(identifierStart + 0.5);
		}

		const germanPdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "de",
			text: equipmentHandoutPdfDefaultText("de"),
			lines: [datedLine],
		});
		const germanText = await textOf(germanPdf);
		expect(germanText).toContain("Nutzbar bis:");
		expect(germanText).toContain("30. Juni 2027");
		expect(germanText).not.toContain("Usable until");

		const legacyPdf = await renderEquipmentHandoutPdf({
			...handout,
			language: "en",
			text: equipmentHandoutPdfDefaultText("en"),
			lines: [handout.lines[0], { ...handout.lines[0], usableUntilDate: null }],
		});
		const legacyText = await textOf(legacyPdf);
		expect(legacyText).not.toContain("Usable until");
		expect(legacyText).not.toContain("Nutzbar bis");
	});
});
