import "server-only";
import { and, eq, type SQL } from "drizzle-orm";
import type { db as database } from "@/db";
import {
	auditLog,
	equipmentItem,
	equipmentPhoto,
	equipmentPhotoUpload,
	equipmentType,
} from "@/db/schema";
import type { AuditAction } from "@/lib/audit-logger";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { AuthorizationError, ValidationError } from "@/lib/effect/errors";
import { type EquipmentActor, equipmentAccess, equipmentCoversItem } from "./access";
import {
	type EquipmentPhotoRef,
	type EquipmentPhotoRefusal,
	type EquipmentPhotoSubject,
	type EquipmentPhotoView,
	equipmentPhotoUrl,
	MAX_EQUIPMENT_ITEM_PHOTOS,
	MAX_EQUIPMENT_TYPE_PHOTOS,
} from "./photo-types";
import type { EquipmentTransaction } from "./setup";

/**
 * Equipment photos (#2104): what every photo module shares. A photo belongs to
 * exactly one type or one item; `photoTarget` decides once everything that
 * differs between the two, and `manageSubject` decides who may change it.
 *
 * Lock order: the photographed type or item row, then its upload rows. No photo
 * write takes lifecycle guards or the organization's equipment lock, so the
 * object write that happens under the subject lock cannot invert command order.
 */
export type Database = typeof database;
export type PhotoRow = typeof equipmentPhoto.$inferSelect;
export type UploadRow = typeof equipmentPhotoUpload.$inferSelect;
/** The type and item columns of a photo or upload row: exactly one is set. */
export type SubjectColumns = { typeId: string | null; itemId: string | null };

/** A photographed type or item, with everything that differs between the two. */
export type PhotoTarget = {
	subject: EquipmentPhotoSubject;
	columns: SubjectColumns;
	/** The audit log's entity. */
	entityType: "equipment_type" | "equipment_item";
	entityId: string;
	/** The folder of its stored objects. */
	folder: string;
	/** An item keeps a gallery with one cover; a type's one photo is replaced on upload. */
	gallery: boolean;
	limit: number;
	/** Rows of this type or item in a photo or upload table. */
	of: (table: typeof equipmentPhoto | typeof equipmentPhotoUpload) => SQL | undefined;
};

export function photoTarget(subject: EquipmentPhotoSubject): PhotoTarget {
	switch (subject.kind) {
		case "type":
			return {
				subject,
				columns: { typeId: subject.typeId, itemId: null },
				entityType: "equipment_type",
				entityId: subject.typeId,
				folder: `types/${subject.typeId}`,
				gallery: false,
				limit: MAX_EQUIPMENT_TYPE_PHOTOS,
				of: (table) => eq(table.typeId, subject.typeId),
			};
		case "item":
			return {
				subject,
				columns: { typeId: null, itemId: subject.itemId },
				entityType: "equipment_item",
				entityId: subject.itemId,
				folder: `items/${subject.itemId}`,
				gallery: true,
				limit: MAX_EQUIPMENT_ITEM_PHOTOS,
				of: (table) => eq(table.itemId, subject.itemId),
			};
	}
}

/** The target of a stored photo or upload row. */
export function photoTargetOf(row: SubjectColumns): PhotoTarget {
	if (row.itemId) return photoTarget({ kind: "item", itemId: row.itemId });
	if (row.typeId) return photoTarget({ kind: "type", typeId: row.typeId });
	throw new Error("Equipment photo row has neither a type nor an item.");
}

/** Rows of one type or item in the actor's organization. */
export const subjectFilter = (
	table: typeof equipmentPhoto | typeof equipmentPhotoUpload,
	organizationId: string,
	target: PhotoTarget,
) => and(eq(table.organizationId, organizationId), target.of(table));

export const denied = () =>
	new AuthorizationError({
		message: "Equipment photos are not available.",
		resource: "equipment",
		action: "photo",
	});

const REFUSAL_MESSAGES = {
	not_found: "This photo or equipment is no longer available.",
	archived: "Archived equipment keeps its photos, but they can no longer be changed.",
	photo_limit: `The photo limit is reached: a type has one photo and an item at most ${MAX_EQUIPMENT_ITEM_PHOTOS}.`,
	upload_not_found: "This upload is no longer available.",
	upload_expired: "This upload expired.",
	request_conflict: "These photo uploads conflict with an earlier request.",
} satisfies Record<EquipmentPhotoRefusal, string>;

/**
 * A refused photo command (Organization actions → Refusals): the action returns
 * it with `refusal` set to the reason and, for `photo_limit`, the slots that
 * remain as `details.remaining`. Thrown inside a transaction, it rolls it back.
 */
export function photoRefusal(reason: EquipmentPhotoRefusal, remaining?: number) {
	return new ValidationError({
		message: REFUSAL_MESSAGES[reason],
		refusal: reason,
		...(remaining === undefined ? {} : { value: { remaining } }),
	});
}

export function equipmentPhotoView(row: PhotoRow): EquipmentPhotoView {
	return {
		id: row.id,
		url: equipmentPhotoUrl(row.id),
		width: row.width,
		height: row.height,
		cover: row.isCover,
		createdAt: instantFromDate(row.createdAt).toString(),
	};
}
export const photoRef = (row: Pick<PhotoRow, "id" | "width" | "height">): EquipmentPhotoRef => ({
	id: row.id,
	url: equipmentPhotoUrl(row.id),
	width: row.width,
	height: row.height,
});

export async function findEquipmentPhoto(
	db: Pick<Database, "select">,
	organizationId: string,
	id: string,
) {
	const [row] = await db
		.select()
		.from(equipmentPhoto)
		.where(and(eq(equipmentPhoto.organizationId, organizationId), eq(equipmentPhoto.id, id)));
	return row;
}

/**
 * Lock the photographed type or item and decide whether the actor may change its
 * photos: owners and admins for type photos (setup); for item photos whoever may
 * manage the item's availability. An item outside that authority, in another
 * organization or missing is unauthorized; a missing type is `null`.
 */
export async function manageSubject(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	target: PhotoTarget,
): Promise<{ archived: boolean } | null> {
	const access = await equipmentAccess(tx, actor);
	const { subject } = target;
	if (subject.kind === "type") {
		if (!access.canAdminister) throw denied();
		const [type] = await tx
			.select({ archivedAt: equipmentType.archivedAt })
			.from(equipmentType)
			.where(
				and(
					eq(equipmentType.organizationId, actor.organizationId),
					eq(equipmentType.id, subject.typeId),
				),
			)
			.for("update");
		return type ? { archived: !!type.archivedAt } : null;
	}
	if (!access.canManage) throw denied();
	const [item] = await tx
		.select({ archivedAt: equipmentItem.archivedAt })
		.from(equipmentItem)
		.where(
			and(
				eq(equipmentItem.organizationId, actor.organizationId),
				eq(equipmentItem.id, subject.itemId),
			),
		)
		.for("update");
	if (!item || !(await equipmentCoversItem(tx, actor, access, subject.itemId))) throw denied();
	return { archived: !!item.archivedAt };
}

/**
 * Refuse a command on a photo or upload that does not exist. Only staff who see
 * the whole organization learn that it is missing; for everyone else it reads
 * exactly like a photo outside their scope.
 */
export async function refuseMissing(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	reason: "not_found" | "upload_not_found",
): Promise<never> {
	const access = await equipmentAccess(tx, actor);
	if (!access.canManage || !access.all) throw denied();
	throw photoRefusal(reason);
}

export const audit = (
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	target: PhotoTarget,
	action: AuditAction,
	changes: Record<string, unknown>,
) =>
	tx.insert(auditLog).values({
		organizationId: actor.organizationId,
		entityType: target.entityType,
		entityId: target.entityId,
		performedBy: actor.userId,
		action,
		changes: JSON.stringify(changes),
	});
