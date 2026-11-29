import { z } from "zod";

/**
 * Equipment label printing (#2105, Q40): an A4 sheet of 3 × 8 labels
 * (70 × 37 mm), started at any position so a partly used sheet can be reused,
 * or one 62 × 29 mm label per page for label printers.
 */
export const EQUIPMENT_LABEL_LAYOUTS = ["sheet", "single"] as const;
export type EquipmentLabelLayout = (typeof EQUIPMENT_LABEL_LAYOUTS)[number];

export const EQUIPMENT_LABEL_SHEET = { columns: 3, rows: 8 } as const;
/** Positions on one sheet, numbered left to right, top to bottom from 1. */
export const EQUIPMENT_LABEL_SHEET_POSITIONS =
	EQUIPMENT_LABEL_SHEET.columns * EQUIPMENT_LABEL_SHEET.rows;
/** One print job's upper bound: ten full sheets. */
export const EQUIPMENT_LABEL_MAX_ITEMS = 240;

export const equipmentLabelPrintSchema = z.strictObject({
	itemIds: z.array(z.uuid()).min(1).max(EQUIPMENT_LABEL_MAX_ITEMS),
	layout: z.enum(EQUIPMENT_LABEL_LAYOUTS),
	startPosition: z.int().min(1).max(EQUIPMENT_LABEL_SHEET_POSITIONS),
});
export type EquipmentLabelPrint = z.infer<typeof equipmentLabelPrintSchema>;

/**
 * Why a well-formed print is refused, as `ValidationError.refusal`:
 * - `too_many_labels`: more than `EQUIPMENT_LABEL_MAX_ITEMS` items; details `{ max }`.
 * - `unprintable_characters`: a text the label fonts cannot draw; details
 *   `{ characters }`, the code points as `U+XXXX`.
 */
export type EquipmentLabelRefusal = "too_many_labels" | "unprintable_characters";

/** A printable label PDF, base64, as the print action returns it. */
export type EquipmentLabelPdf = { filename: string; pdf: string };
