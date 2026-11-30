import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { equipmentPhoto, equipmentPhotoUpload as upload } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import {
	compareInstants,
	dateFromInstant,
	instantFromDate,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { AuthorizationError } from "@/lib/effect/errors";
import { deletePrivateObjectVersions } from "@/lib/storage/export-s3-client";
import type { EquipmentActor } from "./access";
import {
	audit,
	type Database,
	equipmentPhotoView,
	findEquipmentPhoto,
	manageSubject,
	photoRefusal,
	photoTarget,
	photoTargetOf,
	refuseMissing,
	type SubjectColumns,
	subjectFilter,
	type UploadRow,
} from "./photo-subject";
import type {
	EquipmentPhotoRefusal,
	EquipmentPhotoSubject,
	EquipmentPhotoView,
} from "./photo-types";

/**
 * Equipment photo uploads (#2104). They reuse the vehicle photo pipeline: an
 * upload intent reserves a write-once private object key, the binary route
 * normalizes the image and attaches it, and the ledger keeps every object
 * identity until cleanup has deleted it. A photo is never personal history:
 * retention cleanup and personal data exports do not touch these tables.
 */

/** Whether an upload intent can no longer be sent: settled, or past its hour. */
export const expired = (intent: UploadRow) =>
	intent.status !== "pending" ||
	compareInstants(instantFromDate(intent.nextAttemptAt), systemClock.nowInstant()) <= 0;

/**
 * Reserve one ordered selection of uploads for a type or item. Replaying the same
 * client-known identities is read-only. A full item gallery refuses with
 * `photo_limit` and the slots that remain; a type photo is replaced on upload.
 */
export async function initiateEquipmentPhotoUploads(
	db: Database,
	actor: EquipmentActor,
	subject: EquipmentPhotoSubject,
	uploadIds: string[],
): Promise<{ uploadIds: string[] }> {
	const target = photoTarget(subject);
	return db.transaction(async (tx) => {
		const managed = await manageSubject(tx, actor, target);
		if (!managed) throw photoRefusal("not_found");
		const existing = await tx
			.select()
			.from(upload)
			.where(and(eq(upload.organizationId, actor.organizationId), inArray(upload.id, uploadIds)));
		if (existing.length) {
			if (
				existing.length !== uploadIds.length ||
				existing.some(
					(intent) =>
						intent.uploadedBy !== actor.userId ||
						intent.typeId !== target.columns.typeId ||
						intent.itemId !== target.columns.itemId,
				)
			)
				throw photoRefusal("request_conflict");
			return { uploadIds };
		}
		if (managed.archived) throw photoRefusal("archived");
		const [{ count }] = target.gallery
			? await tx
					.select({ count: sql<number>`count(*)::int` })
					.from(equipmentPhoto)
					.where(subjectFilter(equipmentPhoto, actor.organizationId, target))
			: [{ count: 0 }];
		if (count + uploadIds.length > target.limit)
			throw photoRefusal("photo_limit", Math.max(0, target.limit - count));
		const [{ last }] = await tx
			.select({ last: sql<number>`coalesce(max(${upload.uploadOrder}),0)::int` })
			.from(upload)
			.where(subjectFilter(upload, actor.organizationId, target));
		const now = systemClock.nowInstant();
		const inserted = await tx
			.insert(upload)
			.values(
				uploadIds.map((id, index) => ({
					id,
					organizationId: actor.organizationId,
					...target.columns,
					uploadedBy: actor.userId,
					uploadOrder: last + index + 1,
					storageKey: `equipment-photos/${actor.organizationId}/${target.folder}/${id}.webp`,
					createdAt: dateFromInstant(now),
					nextAttemptAt: dateFromInstant(now.add({ hours: 1 })),
				})),
			)
			.onConflictDoNothing({ target: upload.id })
			.returning({ id: upload.id });
		// A collision outside this scope rolls back every identity in the selection.
		if (inserted.length !== uploadIds.length) throw photoRefusal("request_conflict");
		return { uploadIds };
	});
}

/** The caller's own upload identity in the active organization. */
export async function ownedEquipmentPhotoUpload(
	db: Pick<Database, "select">,
	actor: Pick<EquipmentActor, "organizationId" | "userId">,
	id: string,
) {
	const [row] = await db
		.select()
		.from(upload)
		.where(
			and(
				eq(upload.organizationId, actor.organizationId),
				eq(upload.id, id),
				eq(upload.uploadedBy, actor.userId),
			),
		);
	return row;
}

/** Mark an unattached upload for cleanup, recording why it was refused. */
export async function rejectEquipmentPhotoUpload(
	db: Database,
	actor: EquipmentActor,
	id: string,
	reason: string,
) {
	await db
		.update(upload)
		.set({
			status: "cleanup_required",
			nextAttemptAt: dateFromInstant(systemClock.nowInstant()),
			lastError: reason.slice(0, 500),
		})
		.where(
			and(
				eq(upload.organizationId, actor.organizationId),
				eq(upload.id, id),
				eq(upload.uploadedBy, actor.userId),
				eq(upload.status, "pending"),
			),
		);
}
export async function noteEquipmentPhotoUploadFailure(
	db: Database,
	actor: EquipmentActor,
	id: string,
) {
	await db
		.update(upload)
		.set({ lastError: "Photo upload failed; retry or abandonment cleanup pending" })
		.where(
			and(
				eq(upload.organizationId, actor.organizationId),
				eq(upload.id, id),
				eq(upload.uploadedBy, actor.userId),
				eq(upload.status, "pending"),
			),
		);
}
/** Pin the destination bucket before any object write. */
export async function pinEquipmentPhotoStorage(
	db: Database,
	actor: EquipmentActor,
	id: string,
	bucket: string,
) {
	const rows = await db
		.update(upload)
		.set({ storageBucket: bucket })
		.where(
			and(
				eq(upload.organizationId, actor.organizationId),
				eq(upload.id, id),
				eq(upload.uploadedBy, actor.userId),
				eq(upload.status, "pending"),
				sql`(${upload.storageBucket} is null or ${upload.storageBucket}=${bucket})`,
			),
		)
		.returning({ id: upload.id });
	return rows.length === 1;
}

/**
 * Whether the caller may still attach their own upload: the feature is on and
 * they may change the photographed type or item. The binary route asks this
 * before it answers a replay or reads the body; finalize decides it again.
 */
export async function mayAttachEquipmentPhotoUpload(
	db: Database,
	actor: EquipmentActor,
	intent: SubjectColumns,
) {
	try {
		await db.transaction((tx) => manageSubject(tx, actor, photoTargetOf(intent)));
		return true;
	} catch (error) {
		if (error instanceof AuthorizationError) return false;
		throw error;
	}
}

/**
 * The binary route's outcome. A refusal returns rather than throws, so the
 * transaction commits the intent's `cleanup_required` mark; `forbidden` is a 403.
 */
export type FinalizeEquipmentPhotoResult =
	| { ok: true; photo: EquipmentPhotoView }
	| { ok: false; reason: EquipmentPhotoRefusal | "forbidden" };

/**
 * Attach one normalized image under the subject then upload locks, which are kept
 * through the object write. Cleanup takes the upload lock too, so it can never
 * delete an in-flight or attached object. The first item photo becomes the
 * cover; a new type photo replaces the old one, whose object is then deleted.
 */
export async function finalizeEquipmentPhotoUpload(
	db: Database,
	actor: EquipmentActor,
	id: string,
	image: { bytes: Uint8Array; width: number; height: number },
	store: (key: string) => Promise<{ bucket: string; versionId: string | null }>,
): Promise<FinalizeEquipmentPhotoResult> {
	let replaced: string | null = null;
	const outcome = await db.transaction(async (tx): Promise<FinalizeEquipmentPhotoResult> => {
		const [known] = await tx
			.select({ typeId: upload.typeId, itemId: upload.itemId })
			.from(upload)
			.where(
				and(
					eq(upload.organizationId, actor.organizationId),
					eq(upload.id, id),
					eq(upload.uploadedBy, actor.userId),
				),
			);
		if (!known) return { ok: false, reason: "upload_not_found" };
		const target = photoTargetOf(known);
		let managed: { archived: boolean } | null | "forbidden";
		try {
			managed = await manageSubject(tx, actor, target);
		} catch (error) {
			if (!(error instanceof AuthorizationError)) throw error;
			managed = "forbidden";
		}
		const [intent] = await tx
			.select()
			.from(upload)
			.where(and(eq(upload.organizationId, actor.organizationId), eq(upload.id, id)))
			.for("update");
		const refuse = async (
			reason: EquipmentPhotoRefusal | "forbidden",
		): Promise<FinalizeEquipmentPhotoResult> => {
			if (intent.status !== "attached")
				await tx
					.update(upload)
					.set({
						status: "cleanup_required",
						nextAttemptAt: dateFromInstant(systemClock.nowInstant()),
						lastError: reason,
					})
					.where(eq(upload.id, id));
			return { ok: false, reason };
		};
		if (managed === "forbidden") return refuse("forbidden");
		if (!managed) return refuse("not_found");
		const existing = await findEquipmentPhoto(tx, actor.organizationId, id);
		if (existing) return { ok: true, photo: equipmentPhotoView(existing) };
		if (expired(intent)) return refuse("upload_expired");
		if (managed.archived) return refuse("archived");
		const photos = await tx
			.select({ id: equipmentPhoto.id, isCover: equipmentPhoto.isCover })
			.from(equipmentPhoto)
			.where(subjectFilter(equipmentPhoto, actor.organizationId, target));
		if (target.gallery && photos.length >= target.limit) return refuse("photo_limit");
		if (!target.gallery)
			for (const previous of photos) {
				await tx.delete(equipmentPhoto).where(eq(equipmentPhoto.id, previous.id));
				await audit(tx, actor, target, AuditAction.EQUIPMENT_PHOTO_REMOVED, {
					photoId: previous.id,
					replacedBy: id,
				});
				replaced = previous.id;
			}
		const stored = await store(intent.storageKey);
		const [row] = await tx
			.insert(equipmentPhoto)
			.values({
				id,
				organizationId: actor.organizationId,
				...target.columns,
				isCover: target.gallery && !photos.some((photo) => photo.isCover),
				uploadedBy: actor.userId,
				uploadOrder: intent.uploadOrder,
				storageKey: intent.storageKey,
				storageBucket: stored.bucket,
				storageVersionId: stored.versionId,
				width: image.width,
				height: image.height,
				sizeBytes: image.bytes.byteLength,
			})
			.returning();
		await tx
			.update(upload)
			.set({
				status: "attached",
				storageBucket: stored.bucket,
				storageVersionId: stored.versionId,
			})
			.where(eq(upload.id, id));
		await audit(tx, actor, target, AuditAction.EQUIPMENT_PHOTO_ADDED, {
			photoId: id,
			width: row.width,
			height: row.height,
		});
		return { ok: true, photo: equipmentPhotoView(row) };
	});
	if (replaced) await purgeRemovedEquipmentPhotos(db, actor.organizationId, [replaced]);
	return outcome;
}

/**
 * Delete the objects of removed photos right away. A storage failure leaves the
 * ledger's `cleanup_required` mark for the cleanup job, which retries forever.
 */
export async function purgeRemovedEquipmentPhotos(
	db: Database,
	organizationId: string,
	ids: string[],
) {
	for (const id of ids)
		await db
			.transaction(async (tx) => {
				const [row] = await tx
					.select()
					.from(upload)
					.where(
						and(
							eq(upload.organizationId, organizationId),
							eq(upload.id, id),
							eq(upload.status, "cleanup_required"),
						),
					)
					.for("update", { skipLocked: true });
				if (!row) return;
				await deletePrivateObjectVersions({
					organizationId,
					key: row.storageKey,
					bucket: row.storageBucket,
				});
				await tx
					.update(upload)
					.set({ status: "cleaned", lastError: null })
					.where(eq(upload.id, id));
			})
			.catch(() => undefined);
}

/**
 * Check a stable identity before retrying a possibly completed binary request:
 * the saved photo, or null when the upload may still be sent.
 */
export async function reconcileEquipmentPhotoUpload(
	db: Database,
	actor: EquipmentActor,
	uploadId: string,
): Promise<{ photo: EquipmentPhotoView | null }> {
	return db.transaction(async (tx) => {
		const intent = await ownedEquipmentPhotoUpload(tx, actor, uploadId);
		if (!intent) return refuseMissing(tx, actor, "upload_not_found");
		const managed = await manageSubject(tx, actor, photoTargetOf(intent));
		if (!managed) throw photoRefusal("not_found");
		const saved = await findEquipmentPhoto(tx, actor.organizationId, uploadId);
		if (saved) return { photo: equipmentPhotoView(saved) };
		if (expired(intent)) throw photoRefusal("upload_expired");
		if (managed.archived) throw photoRefusal("archived");
		return { photo: null };
	});
}
