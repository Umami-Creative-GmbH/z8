import "server-only";

import { Document, Font, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import { Temporal } from "temporal-polyfill";
import {
	formatInstant,
	formatPlainDate,
	localeDefaultTimeFormat,
} from "@/lib/datetime/temporal-format";
import { loadPdfTextFonts } from "@/lib/pdf/pdf-fonts";
import { wrapPdfLines } from "@/lib/pdf/pdf-wrap";
import type { EquipmentCondition } from "./contracts";
import type { EquipmentHandoutPdfLanguage } from "./handout-contracts";
import type { EquipmentHandoutPdfText } from "./handout-pdf-text";

/** One line of the handout as it was issued: the original handover values, never a later correction. */
export type EquipmentHandoutPdfLine = {
	typeName: string;
	/** Individually identified items only. */
	identifier: string | null;
	serialNumber: string | null;
	/** The item's usable-until date at issue (#2185), as an organization-local calendar date. */
	usableUntilDate?: string | null;
	quantity: number;
	condition: EquipmentCondition;
	/** The equipment accessories handed over with the item, as counted at issue. */
	accessories: { name: string; quantity: number }[];
	returnRequired: boolean;
	/** The effective return deadline as an organization-local calendar date. */
	returnDeadline: string | null;
	/** An effective correction changed this line after it was recorded. */
	corrected: boolean;
};

/** A fully resolved handout: plain data only, so rendering never reads the database. */
export type EquipmentHandoutPdfInput = {
	language: EquipmentHandoutPdfLanguage;
	text: EquipmentHandoutPdfText;
	/** The document reference printed on the receipt. */
	reference: string;
	/** The organization's IANA timezone, which every date on the receipt refers to. */
	timezone: string;
	organization: { name: string; address: string[] };
	employee: { name: string; personnelNumber: string | null };
	issuedBy: string | null;
	/** The organization-local calendar date of the handout; null for a historical entry without one. */
	handoutDate: string | null;
	/** The UTC instant the handout was recorded. */
	recordedAt: string;
	lines: EquipmentHandoutPdfLine[];
	/** Equipment record retention removed some of the handout's lines. */
	linesRemoved: boolean;
};

/** Words never break into hyphenated syllables: a hyphen an identifier lacks would misread it. */
const keepWords = (word: string) => [word];
const INK = "#172033";
const MUTED = "#475569";
const RULE = "#cbd5e1";
const PAGE_PADDING = 42;
const CELL_PADDING = 4;
const CELL_FONT_SIZE = 9;
/** The table spans the A4 page between its side paddings. */
const TABLE_WIDTH = 595.28 - 2 * PAGE_PADDING;
/** Kerning and rounding can set a line slightly wider than its glyph advances add up to. */
const WIDTH_SLACK = 0.96;
/** Accessory text lines up to which a row is kept together on one page. */
const UNBREAKABLE_ROW_LINES = 30;
/** Each column's share of the table; a cell's text wraps to its share less its padding. */
const COLUMNS = (
	[
		{ field: "type", share: 0.17 },
		{ field: "identifier", share: 0.12 },
		{ field: "serialNumber", share: 0.12 },
		{ field: "quantity", share: 0.06 },
		{ field: "condition", share: 0.09 },
		{ field: "accessories", share: 0.17 },
		{ field: "returnRequirement", share: 0.13 },
		{ field: "returnDeadline", share: 0.14 },
	] as const
).map((column) => ({
	...column,
	width: column.share * TABLE_WIDTH,
	textWidth: (column.share * TABLE_WIDTH - CELL_PADDING) * WIDTH_SLACK,
}));

function handoutStyles(families: string[]) {
	return StyleSheet.create({
		page: {
			padding: PAGE_PADDING,
			paddingBottom: 64,
			fontFamily: families,
			fontSize: CELL_FONT_SIZE,
			lineHeight: 1.3,
			color: INK,
		},
		title: { fontSize: 18, marginBottom: 4 },
		organization: { fontSize: 10, color: MUTED, marginBottom: 16 },
		facts: { flexDirection: "row", flexWrap: "wrap", marginBottom: 18 },
		fact: { width: "50%", marginBottom: 6 },
		label: { fontSize: 7.5, color: MUTED },
		table: { borderTopWidth: 1, borderColor: RULE },
		row: {
			flexDirection: "row",
			borderBottomWidth: 1,
			borderColor: RULE,
			paddingVertical: 4,
		},
		cell: { paddingRight: CELL_PADDING },
		heading: { fontSize: 7.5, color: MUTED },
		usableUntil: { fontSize: 7.5, color: MUTED, marginTop: 2 },
		corrected: { fontSize: 7, color: "#b45309", marginTop: 2 },
		note: { marginTop: 8, color: MUTED },
		confirmation: { marginTop: 22, marginBottom: 40 },
		signatures: { flexDirection: "row", justifyContent: "space-between" },
		signature: { width: "45%" },
		signatureLine: { borderTopWidth: 1, borderColor: INK, paddingTop: 3, marginBottom: 28 },
		footer: {
			position: "absolute",
			left: PAGE_PADDING,
			right: PAGE_PADDING,
			bottom: 28,
			fontSize: 7.5,
			color: MUTED,
		},
	});
}

/**
 * An equipment handout as a printable A4 receipt (#2168, spec #2165): the
 * organization, the employee, the issuing staff member, the handout date and
 * reference, one row per retained line, a neutral receipt sentence and
 * signature fields. Dates are formatted with Temporal in the organization's
 * timezone, which the footer names.
 *
 * Text is set in the embedded Noto Sans (with Droid Sans Fallback); a character
 * neither covers rejects the whole PDF with `PdfFontCoverageError`.
 */
export async function renderEquipmentHandoutPdf(input: EquipmentHandoutPdfInput): Promise<Buffer> {
	const { text, language } = input;
	const date = (value: string | null) =>
		value
			? formatPlainDate(Temporal.PlainDate.from(value), language, "dateMedium")
			: text.unknownDate;
	const recordedAt = formatInstant(
		Temporal.Instant.from(input.recordedAt),
		{ locale: language, timezone: input.timezone, timeFormat: localeDefaultTimeFormat(language) },
		"dateTimeMedium",
	);
	const condition = {
		good: text.conditionGood,
		worn: text.conditionWorn,
		damaged: text.conditionDamaged,
		unknown: text.conditionUnknown,
	};
	const accessoryLines = input.lines.map((line) =>
		line.accessories.map((accessory) => `${accessory.quantity} × ${accessory.name}`),
	);
	const rows = input.lines.map((line) => ({
		type: line.typeName,
		identifier: line.identifier ?? "",
		serialNumber: line.serialNumber ?? "",
		usableUntil: line.usableUntilDate ? date(line.usableUntilDate) : "",
		quantity: String(line.quantity),
		condition: condition[line.condition],
		// Drawn one accessory per line; see the accessories cell below.
		accessories: "",
		returnRequirement: line.returnRequired ? text.returnRequired : text.keep,
		returnDeadline: line.returnRequired && line.returnDeadline ? date(line.returnDeadline) : "",
		corrected: line.corrected,
	}));
	const facts: [string, string][] = [
		[text.employee, input.employee.name],
		...(input.employee.personnelNumber
			? ([[text.personnelNumber, input.employee.personnelNumber]] as [string, string][])
			: []),
		[text.handoutDate, date(input.handoutDate)],
		[text.issuedBy, input.issuedBy ?? ""],
		[text.reference, input.reference],
		[text.recordedAt, recordedAt],
	];
	const fonts = await loadPdfTextFonts(Font, [
		...Object.values(text),
		input.organization.name,
		...input.organization.address,
		...facts.flat(),
		...rows.flatMap((row) => [
			row.type,
			row.identifier,
			row.serialNumber,
			row.usableUntil,
			row.returnDeadline,
		]),
		...accessoryLines.flat(),
		input.timezone,
	]);
	const styles = handoutStyles(fonts.families);
	const accessoryWidth =
		COLUMNS.find((column) => column.field === "accessories")?.textWidth ?? TABLE_WIDTH;
	/**
	 * A row normally stays on one page. One whose accessories alone would fill much of
	 * a page may break across pages instead of being cut off; the column headings
	 * repeat above its continuation.
	 */
	const breakable = accessoryLines.map(
		(lines) =>
			lines.reduce(
				(count, line) =>
					count + Math.ceil(fonts.widthOf(line, CELL_FONT_SIZE) / accessoryWidth) + 1,
				0,
			) > UNBREAKABLE_ROW_LINES,
	);
	/** Words that fit stay whole for react-pdf to wrap between; a longer one is broken into lines that fit. */
	const breakLongWords = (value: string, width: number) =>
		value
			.split(/(\s+)/)
			.map((part) =>
				/\s/.test(part) || fonts.widthOf(part, CELL_FONT_SIZE) <= width
					? part
					: wrapPdfLines(fonts, part, width, CELL_FONT_SIZE).join("\n"),
			)
			.join("");
	return renderToBuffer(
		<Document title={`${text.title} ${input.reference}`} author="Z8" language={language}>
			<Page size="A4" style={styles.page}>
				<Text style={styles.title}>{text.title}</Text>
				<View style={styles.organization}>
					<Text>{input.organization.name}</Text>
					{input.organization.address.map((line) => (
						<Text key={line}>{line}</Text>
					))}
				</View>
				<View style={styles.facts}>
					{facts.map(([label, value]) => (
						<View key={label} style={styles.fact}>
							<Text style={styles.label}>{label}</Text>
							<Text>{value}</Text>
						</View>
					))}
				</View>
				<View style={styles.table}>
					<View style={styles.row} fixed>
						{COLUMNS.map((column) => (
							<Text
								key={column.field}
								style={[styles.cell, styles.heading, { width: column.width }]}
							>
								{text[column.field]}
							</Text>
						))}
					</View>
					{rows.map((row, index) => (
						<View
							// Lines have no identity of their own on paper; their order is the handout's.
							// oxlint-disable-next-line react/no-array-index-key
							key={index}
							style={styles.row}
							wrap={breakable[index] ?? false}
						>
							{COLUMNS.map((column) => (
								<View key={column.field} style={[styles.cell, { width: column.width }]}>
									{column.field === "accessories" ? (
										(accessoryLines[index] ?? []).map((accessory) => (
											// Names are unique within one item's list. One accessory never splits across pages.
											<Text key={accessory} hyphenationCallback={keepWords} wrap={false}>
												{breakLongWords(accessory, column.textWidth)}
											</Text>
										))
									) : (
										// A word too wide for its column, such as a long identifier, breaks inside it instead of overflowing.
										<Text hyphenationCallback={keepWords}>
											{breakLongWords(row[column.field], column.textWidth)}
										</Text>
									)}
									{column.field === "type" && row.usableUntil ? (
										<Text style={styles.usableUntil} hyphenationCallback={keepWords}>
											{`${breakLongWords(`${text.usableUntil}:`, column.textWidth)}\n${breakLongWords(row.usableUntil, column.textWidth)}`}
										</Text>
									) : null}
									{column.field === "type" && row.corrected ? (
										<Text style={styles.corrected}>{text.corrected}</Text>
									) : null}
								</View>
							))}
						</View>
					))}
				</View>
				{input.linesRemoved ? <Text style={styles.note}>{text.linesRemoved}</Text> : null}
				<Text style={styles.confirmation}>{text.confirmation}</Text>
				<View style={styles.signatures} wrap={false}>
					{[text.signatureEmployee, text.signatureStaff].map((role) => (
						<View key={role} style={styles.signature}>
							<Text style={styles.signatureLine}>{text.placeAndDate}</Text>
							<Text style={styles.signatureLine}>{role}</Text>
						</View>
					))}
				</View>
				<Text style={styles.footer} fixed>
					{`${text.timezone}: ${input.timezone} · ${text.reference}: ${input.reference}`}
				</Text>
			</Page>
		</Document>,
	);
}
