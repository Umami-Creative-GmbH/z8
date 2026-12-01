import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import type { db as database } from "@/db";
import { organization } from "@/db/auth-schema";
import { equipmentItem, equipmentType } from "@/db/schema/equipment";
import { AuthorizationError, ValidationError } from "@/lib/effect/errors";
import { PdfFontCoverageError } from "@/lib/pdf/pdf-fonts";
import {
	type EquipmentActor,
	equipmentAccess,
	equipmentItemScope,
	lockEquipmentContext,
} from "./access";
import {
	EQUIPMENT_LABEL_MAX_ITEMS,
	type EquipmentLabelPdf,
	type EquipmentLabelPrint,
	type EquipmentLabelRefusal,
} from "./label-contracts";

/** The permanent, locale-free URL an item's label opens (Q36, Organization ADR 0014). */
export function equipmentItemLabelUrl(origin: string, itemId: string) {
	return `${origin.replace(/\/+$/, "")}/equipment/items/${itemId}`;
}

/**
 * Why a label request is malformed. Over `EQUIPMENT_LABEL_MAX_ITEMS` items it
 * refuses as `too_many_labels` with the limit, so the form can say how many to
 * deselect; anything else is a generic invalid request.
 */
export function labelRequestRefusal(error: z.ZodError) {
	const tooMany = error.issues.some(
		(issue) => issue.code === "too_big" && issue.path.length === 1 && issue.path[0] === "itemIds",
	);
	if (!tooMany) return new ValidationError({ message: "Invalid label request." });
	return new ValidationError({
		message: `A print holds at most ${EQUIPMENT_LABEL_MAX_ITEMS} labels.`,
		refusal: "too_many_labels" satisfies EquipmentLabelRefusal,
		value: { max: EQUIPMENT_LABEL_MAX_ITEMS },
	});
}

const refused = () =>
	new AuthorizationError({
		message: "Equipment labels are not available for these items.",
		resource: "equipment",
		action: "print_labels",
	});

/**
 * What the labels of the selected items print (Q35): identifier, type and the
 * organization's name, never the holder. Only staff whose authority covers
 * every selected item get them: another organization's, a missing, an
 * out-of-scope or a quantity type's ID refuses the whole print, as does
 * equipment tracking switched off (#2105).
 */
export async function readEquipmentLabels(
	db: typeof database,
	actor: EquipmentActor,
	itemIds: string[],
) {
	// PostgreSQL reads a UUID in any case but returns it in lower case: normalize first, so
	// duplicates collapse and every authorized row is found again in request order.
	const requested = [...new Set(itemIds.map((id) => id.toLowerCase()))];
	return db.transaction(async (tx) => {
		await lockEquipmentContext(tx, actor);
		const access = await equipmentAccess(tx, actor);
		if (!access.canManage) throw refused();
		const rows = await tx
			.select({
				id: equipmentItem.id,
				identifier: equipmentItem.identifier,
				typeName: equipmentType.name,
			})
			.from(equipmentItem)
			.innerJoin(
				equipmentType,
				and(
					eq(equipmentType.id, equipmentItem.typeId),
					eq(equipmentType.organizationId, equipmentItem.organizationId),
				),
			)
			.where(
				and(
					eq(equipmentItem.organizationId, actor.organizationId),
					inArray(equipmentItem.id, requested),
					eq(equipmentType.trackingMode, "individual"),
					equipmentItemScope(access),
				),
			);
		if (rows.length !== requested.length) throw refused();
		const [owner] = await tx
			.select({ name: organization.name })
			.from(organization)
			.where(eq(organization.id, actor.organizationId));
		const byId = new Map(rows.map((row) => [row.id, row]));
		return {
			organizationName: owner?.name ?? "",
			items: requested.flatMap((id) => byId.get(id) ?? []),
		};
	});
}

/** The PDF's file name: one item's identifier in ASCII letters and digits, else a generic name. */
function labelFilename(items: { identifier: string }[]) {
	const [only] = items;
	if (items.length !== 1 || !only) return "equipment-labels.pdf";
	const slug = only.identifier
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/[^A-Za-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.toLowerCase()
		.slice(0, 60);
	return slug ? `equipment-label-${slug}.pdf` : "equipment-labels.pdf";
}

/**
 * Renders the authorized items' labels in the chosen layout, in the order they
 * were selected. A text the label fonts cannot draw refuses the whole print as
 * `unprintable_characters`, naming the characters, instead of printing gaps.
 */
export async function renderEquipmentLabels(
	labels: Awaited<ReturnType<typeof readEquipmentLabels>>,
	request: EquipmentLabelPrint,
	options: { origin: string; title: string },
): Promise<EquipmentLabelPdf | ValidationError> {
	try {
		const { renderEquipmentLabelPdf } = await import("./label-pdf");
		const pdf = await renderEquipmentLabelPdf({
			layout: request.layout,
			startPosition: request.startPosition,
			organizationName: labels.organizationName,
			title: options.title,
			labels: labels.items.map((item) => ({
				url: equipmentItemLabelUrl(options.origin, item.id),
				identifier: item.identifier,
				typeName: item.typeName,
			})),
		});
		return { filename: labelFilename(labels.items), pdf: pdf.toString("base64") };
	} catch (error) {
		if (!(error instanceof PdfFontCoverageError)) throw error;
		return new ValidationError({
			message: "The label fonts cannot draw some characters of these labels.",
			refusal: "unprintable_characters" satisfies EquipmentLabelRefusal,
			value: { characters: error.codePoints },
		});
	}
}
