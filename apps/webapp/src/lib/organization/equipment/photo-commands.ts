import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { equipmentPhoto, equipmentPhotoUpload as upload } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import type { EquipmentActor } from "./access";
import {
	audit,
	type Database,
	manageSubject,
	photoRefusal,
	photoTargetOf,
	refuseMissing,
	subjectFilter,
} from "./photo-subject";
import { purgeRemovedEquipmentPhotos } from "./photo-uploads";

/**
 * Remove one photo for good: the row, then its stored object. `removed: false` is
 * an already removed photo. Removing the cover makes the oldest remaining photo
 * the cover. There is no history and no restore; the audit log names the photo.
 */
export async function removeEquipmentPhoto(
	db: Database,
	actor: EquipmentActor,
	photoId: string,
): Promise<{ removed: boolean }> {
	const outcome = await db.transaction(async (tx) => {
		const [known] = await tx
			.select({ typeId: upload.typeId, itemId: upload.itemId, status: upload.status })
			.from(upload)
			.where(and(eq(upload.organizationId, actor.organizationId), eq(upload.id, photoId)));
		if (!known) return refuseMissing(tx, actor, "not_found");
		const target = photoTargetOf(known);
		const managed = await manageSubject(tx, actor, target);
		if (!managed) throw photoRefusal("not_found");
		const [photo] = await tx
			.select()
			.from(equipmentPhoto)
			.where(
				and(
					eq(equipmentPhoto.organizationId, actor.organizationId),
					eq(equipmentPhoto.id, photoId),
				),
			)
			.for("update");
		if (!photo) {
			if (known.status === "cleanup_required" || known.status === "cleaned")
				return { removed: false };
			throw photoRefusal("not_found");
		}
		if (managed.archived) throw photoRefusal("archived");
		// The DELETE trigger queues the object in the ledger.
		await tx.delete(equipmentPhoto).where(eq(equipmentPhoto.id, photoId));
		if (photo.isCover && target.subject.kind === "item")
			await tx.execute(
				sql`update equipment_photo set is_cover = true where id = (select id from equipment_photo where organization_id = ${actor.organizationId} and item_id = ${target.subject.itemId} order by upload_order, id limit 1)`,
			);
		await audit(tx, actor, target, AuditAction.EQUIPMENT_PHOTO_REMOVED, { photoId });
		return { removed: true };
	});
	if (outcome.removed) await purgeRemovedEquipmentPhotos(db, actor.organizationId, [photoId]);
	return outcome;
}

/** Choose which of an item's photos shows wherever the item appears. */
export async function chooseEquipmentPhotoCover(
	db: Database,
	actor: EquipmentActor,
	photoId: string,
): Promise<{ photoId: string }> {
	return db.transaction(async (tx) => {
		const [known] = await tx
			.select({ typeId: equipmentPhoto.typeId, itemId: equipmentPhoto.itemId })
			.from(equipmentPhoto)
			.where(
				and(
					eq(equipmentPhoto.organizationId, actor.organizationId),
					eq(equipmentPhoto.id, photoId),
				),
			);
		if (!known) return refuseMissing(tx, actor, "not_found");
		const target = photoTargetOf(known);
		const managed = await manageSubject(tx, actor, target);
		// A type's one photo has no cover to choose.
		if (!managed || !target.gallery) throw photoRefusal("not_found");
		if (managed.archived) throw photoRefusal("archived");
		const [photo] = await tx
			.select({ isCover: equipmentPhoto.isCover })
			.from(equipmentPhoto)
			.where(eq(equipmentPhoto.id, photoId));
		if (!photo) throw photoRefusal("not_found");
		if (photo.isCover) return { photoId };
		await tx
			.update(equipmentPhoto)
			.set({ isCover: false })
			.where(
				and(
					subjectFilter(equipmentPhoto, actor.organizationId, target),
					eq(equipmentPhoto.isCover, true),
				),
			);
		await tx.update(equipmentPhoto).set({ isCover: true }).where(eq(equipmentPhoto.id, photoId));
		await audit(tx, actor, target, AuditAction.EQUIPMENT_PHOTO_COVER_CHOSEN, { photoId });
		return { photoId };
	});
}
