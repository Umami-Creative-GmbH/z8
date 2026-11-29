import "server-only";

import { Document, Image, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import QRCode from "qrcode";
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

const sizes = {
	sheet: { padding: 3 * MM, qr: 28 * MM, gap: 2.5 * MM, identifier: 10, detail: 7.5, small: 6.5 },
	single: { padding: 2 * MM, qr: 25 * MM, gap: 2 * MM, identifier: 9, detail: 7, small: 6 },
} as const;

function labelStyles(layout: EquipmentLabelLayout) {
	const size = sizes[layout];
	const box = layout === "sheet" ? SHEET_LABEL : SINGLE_LABEL;
	return StyleSheet.create({
		label: {
			width: box.width,
			height: box.height,
			padding: size.padding,
			flexDirection: "row",
			alignItems: "center",
			fontFamily: "Helvetica",
			color: "#172033",
		},
		qr: { width: size.qr, height: size.qr },
		details: { flex: 1, marginLeft: size.gap, justifyContent: "center" },
		identifier: {
			fontSize: size.identifier,
			fontFamily: "Helvetica-Bold",
			marginBottom: 2,
			maxLines: 3,
			textOverflow: "ellipsis",
		},
		type: { fontSize: size.detail, marginBottom: 3, maxLines: 2, textOverflow: "ellipsis" },
		organization: { fontSize: size.small, color: "#475569", maxLines: 2, textOverflow: "ellipsis" },
	});
}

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
	qr,
	organizationName,
	styles,
}: {
	content: EquipmentLabelContent;
	qr: Buffer;
	organizationName: string;
	styles: ReturnType<typeof labelStyles>;
}) {
	return (
		<View style={styles.label} wrap={false}>
			<Image style={styles.qr} src={{ data: qr, format: "png" }} />
			<View style={styles.details}>
				<Text style={styles.identifier}>{content.identifier}</Text>
				<Text style={styles.type}>{content.typeName}</Text>
				<Text style={styles.organization}>{organizationName}</Text>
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
 */
export async function renderEquipmentLabelPdf(input: EquipmentLabelPdfInput): Promise<Buffer> {
	const styles = labelStyles(input.layout);
	const labels = await Promise.all(
		input.labels.map(async (content) => ({ content, qr: await qrPng(content.url) })),
	);
	const label = (entry: (typeof labels)[number]) => (
		<Label
			content={entry.content}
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
