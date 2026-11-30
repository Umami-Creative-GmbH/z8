import "server-only";

import {
	Document,
	Font,
	Image,
	Page,
	renderToBuffer,
	StyleSheet,
	Text,
	View,
} from "@react-pdf/renderer";
import QRCode from "qrcode";
import { loadPdfTextFonts, type PdfTextFonts } from "@/lib/pdf/pdf-fonts";
import {
	EQUIPMENT_LABEL_SHEET,
	EQUIPMENT_LABEL_SHEET_POSITIONS,
	type EquipmentLabelLayout,
} from "./label-contracts";

/** One equipment label's content (Q35): never the holder. */
export type EquipmentLabelContent = {
	/** The permanent, locale-free item URL its QR code opens (ADR 0014). */
	url: string;
	identifier: string;
	typeName: string;
};

export type EquipmentLabelPdfInput = {
	layout: EquipmentLabelLayout;
	/** Where the first label goes on the first A4 sheet, 1–24; ignored for single labels. */
	startPosition: number;
	organizationName: string;
	/** The document's title, in the printer's language. */
	title: string;
	labels: EquipmentLabelContent[];
};

const MM = 72 / 25.4;
const A4 = { width: 210 * MM, height: 297 * MM };
const SHEET_LABEL = { width: 70 * MM, height: 37 * MM };
const SINGLE_LABEL = { width: 62 * MM, height: 29 * MM };
// 3 × 70 mm fill the sheet's width; 8 × 37 mm leave half a millimetre above and below.
const SHEET_TOP = (A4.height - EQUIPMENT_LABEL_SHEET.rows * SHEET_LABEL.height) / 2;
const QR_PIXELS = 300;
const LINE_HEIGHT = 1.2;
const TYPE_GAP = 2;
const ORGANIZATION_GAP = 3;
/** Kerning and rounding can set a line slightly wider than its glyph advances add up to. */
const WIDTH_SLACK = 0.96;
/** An identifier never breaks into hyphenated syllables: a hyphen it lacks would misread it. */
const keepWords = (word: string) => [word];

/** Each layout's spacing and font sizes; `identifier` is the largest the identifier is set at. */
const sizes = {
	sheet: { padding: 3 * MM, qr: 28 * MM, gap: 2.5 * MM, identifier: 10, detail: 7.5, small: 6.5 },
	single: { padding: 2 * MM, qr: 25 * MM, gap: 2 * MM, identifier: 9, detail: 7, small: 6 },
} as const;
const MIN_IDENTIFIER_SIZE = 2;

/** Break opportunities: after a space, hyphen, slash, underscore or full stop. */
const SEGMENTS = /[^\s\-/_.]*[\s\-/_.]?/gu;

/**
 * `text` in lines no wider than `width` at `fontSize`: broken after a space or
 * separator where one fits, else between characters. Every character is kept.
 */
function wrapLines(fonts: PdfTextFonts, text: string, width: number, fontSize: number): string[] {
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

type LabelText = {
	identifier: { lines: string[]; fontSize: number };
	typeLines: number;
	organizationLines: number;
};

/**
 * The identifier at the largest size, from the layout's maximum down, at which
 * all of it fits beside the QR code above the type and organization (each at
 * most two lines). It is always printed in full, never cut with an ellipsis.
 */
function fitLabelText(
	fonts: PdfTextFonts,
	layout: EquipmentLabelLayout,
	content: EquipmentLabelContent,
	organizationName: string,
): LabelText {
	const size = sizes[layout];
	const box = layout === "sheet" ? SHEET_LABEL : SINGLE_LABEL;
	const width = (box.width - 2 * size.padding - size.qr - size.gap) * WIDTH_SLACK;
	const typeLines = Math.min(2, wrapLines(fonts, content.typeName, width, size.detail).length);
	const organizationLines = Math.min(
		2,
		wrapLines(fonts, organizationName, width, size.small).length,
	);
	const budget =
		box.height -
		2 * size.padding -
		typeLines * size.detail * LINE_HEIGHT -
		organizationLines * size.small * LINE_HEIGHT -
		TYPE_GAP -
		ORGANIZATION_GAP;
	let fontSize: number = size.identifier;
	let lines = wrapLines(fonts, content.identifier, width, fontSize);
	// react-pdf silently drops lines that overflow their box, so keep shrinking
	// rather than stop at a pleasant size.
	while (fontSize > MIN_IDENTIFIER_SIZE && lines.length * fontSize * LINE_HEIGHT > budget) {
		fontSize -= 0.25;
		lines = wrapLines(fonts, content.identifier, width, fontSize);
	}
	return { identifier: { lines, fontSize }, typeLines, organizationLines };
}

function labelStyles(layout: EquipmentLabelLayout, families: string[]) {
	const size = sizes[layout];
	const box = layout === "sheet" ? SHEET_LABEL : SINGLE_LABEL;
	return StyleSheet.create({
		label: {
			width: box.width,
			height: box.height,
			padding: size.padding,
			flexDirection: "row",
			alignItems: "center",
			fontFamily: families,
			color: "#172033",
		},
		qr: { width: size.qr, height: size.qr },
		details: { flex: 1, marginLeft: size.gap, justifyContent: "center" },
		identifier: { color: "#0b1220", marginBottom: TYPE_GAP },
		type: {
			...textSize(size.detail),
			marginBottom: ORGANIZATION_GAP,
			maxLines: 2,
			textOverflow: "ellipsis",
		},
		organization: {
			...textSize(size.small),
			color: "#475569",
			maxLines: 2,
			textOverflow: "ellipsis",
		},
	});
}

/**
 * A font size with its line height. react-pdf resolves a unitless line height
 * against the font size of the same style (18 pt when it has none), so the two
 * always go together.
 */
const textSize = (fontSize: number) => ({ fontSize, lineHeight: LINE_HEIGHT });

function qrPng(url: string): Promise<Buffer> {
	return QRCode.toBuffer(url, {
		type: "png",
		errorCorrectionLevel: "M",
		margin: 2,
		width: QR_PIXELS,
		color: { dark: "#000000ff", light: "#ffffffff" },
	});
}

function Label({
	content,
	text,
	qr,
	organizationName,
	styles,
}: {
	content: EquipmentLabelContent;
	text: LabelText;
	qr: Buffer;
	organizationName: string;
	styles: ReturnType<typeof labelStyles>;
}) {
	return (
		<View style={styles.label} wrap={false}>
			<Image style={styles.qr} src={{ data: qr, format: "png" }} />
			<View style={styles.details}>
				<Text
					style={[styles.identifier, textSize(text.identifier.fontSize)]}
					hyphenationCallback={keepWords}
				>
					{text.identifier.lines.join("\n")}
				</Text>
				<Text style={styles.type} hyphenationCallback={keepWords}>
					{content.typeName}
				</Text>
				<Text style={styles.organization} hyphenationCallback={keepWords}>
					{organizationName}
				</Text>
			</View>
		</View>
	);
}

/** Sheet slots in print order: the skipped positions of a partly used first sheet, then the labels. */
function sheetPages<T>(labels: T[], startPosition: number): (T | null)[][] {
	const slots: (T | null)[] = [...Array<null>(startPosition - 1).fill(null), ...labels];
	const pages: (T | null)[][] = [];
	for (let index = 0; index < slots.length; index += EQUIPMENT_LABEL_SHEET_POSITIONS)
		pages.push(slots.slice(index, index + EQUIPMENT_LABEL_SHEET_POSITIONS));
	return pages;
}

/**
 * Equipment labels as a printable PDF (#2105, Q35/Q40): per individually
 * identified item, a QR code of its permanent item URL beside its identifier,
 * type and the organization's name. On A4 sheets the labels fill positions left
 * to right, top to bottom from `startPosition`, continuing on further sheets.
 *
 * Text is set in the embedded Noto Sans (with Droid Sans Fallback), so any
 * script they cover prints; a character neither covers rejects the whole print
 * with `PdfFontCoverageError`. The identifier is never cut: it shrinks and
 * wraps until it fits its label.
 */
export async function renderEquipmentLabelPdf(input: EquipmentLabelPdfInput): Promise<Buffer> {
	const fonts = await loadPdfTextFonts(Font, [
		input.organizationName,
		...input.labels.flatMap((content) => [content.identifier, content.typeName]),
	]);
	const styles = labelStyles(input.layout, fonts.families);
	const labels = await Promise.all(
		input.labels.map(async (content) => ({
			content,
			text: fitLabelText(fonts, input.layout, content, input.organizationName),
			qr: await qrPng(content.url),
		})),
	);
	const label = (entry: (typeof labels)[number]) => (
		<Label
			content={entry.content}
			text={entry.text}
			qr={entry.qr}
			organizationName={input.organizationName}
			styles={styles}
		/>
	);
	return renderToBuffer(
		<Document title={input.title} author="Z8">
			{input.layout === "single"
				? labels.map((entry) => (
						<Page key={entry.content.url} size={[SINGLE_LABEL.width, SINGLE_LABEL.height]}>
							{label(entry)}
						</Page>
					))
				: sheetPages(labels, input.startPosition).map((slots, page) => (
						<Page key={slots.find(Boolean)?.content.url ?? page} size="A4">
							{slots.map((entry, position) =>
								entry ? (
									<View
										key={entry.content.url}
										style={{
											position: "absolute",
											left: (position % EQUIPMENT_LABEL_SHEET.columns) * SHEET_LABEL.width,
											top:
												SHEET_TOP +
												Math.floor(position / EQUIPMENT_LABEL_SHEET.columns) * SHEET_LABEL.height,
										}}
									>
										{label(entry)}
									</View>
								) : null,
							)}
						</Page>
					))}
		</Document>,
	);
}
