import "server-only";
import { and, asc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import type { db as database } from "@/db";
import {
	auditLog,
	equipmentItem,
	equipmentPhoto,
	equipmentPhotoUpload as upload,
	equipmentType,
} from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import {
	compareInstants,
	dateFromInstant,
	instantFromDate,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { AuthorizationError } from "@/lib/effect/errors";
import { deletePrivateObjectVersions } from "@/lib/storage/export-s3-client";
import {
	type EquipmentActor,
	equipmentAccess,
	equipmentAssignmentScope,
	equipmentCoversItem,
	equipmentItemScope,
} from "./access";
import type { EquipmentSetupView, EquipmentTypeView, EquipmentView } from "./contracts";
import {
	type EquipmentItemPhotos,
	type EquipmentPhotoOutcome,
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
 * Equipment photos (#2104). They reuse the vehicle photo pipeline: an upload
 * intent reserves a write-once private object key, the binary route normalizes
 * the image and attaches it, and the ledger keeps every object identity until
 * cleanup has deleted it. A photo is never personal history: retention cleanup
 * and personal data exports do not touch these tables.
 *
 * Lock order: the photographed type or item row, then its upload rows. No photo
 * write takes lifecycle guards or the organization's equipment lock, so the
 * object write that happens under the subject lock cannot invert command order.
 */
type Database = typeof database;
type PhotoRow = typeof equipmentPhoto.$inferSelect;
type SubjectColumns = { typeId: string | null; itemId: string | null };

const denied = () =>
	new AuthorizationError({
		message: "Equipment photos are not available.",
		resource: "equipment",
		action: "photo",
	});

/** A refusal that must roll its transaction back. */
class Refused extends Error {
	constructor(
		readonly reason: EquipmentPhotoRefusal,
		readonly remaining?: number,
	) {
		super(`Equipment photo refused: ${reason}`);
	}
}
const refusal = (error: unknown) => {
	if (!(error instanceof Refused)) throw error;
	return {
		ok: false as const,
		reason: error.reason,
		...(error.remaining === undefined ? {} : { remaining: error.remaining }),
	};
};

const columns = (subject: EquipmentPhotoSubject): SubjectColumns =>
	subject.kind === "type"
		? { typeId: subject.typeId, itemId: null }
		: { typeId: null, itemId: subject.itemId };

const subjectFilter = <T extends typeof equipmentPhoto | typeof upload>(
	table: T,
	organizationId: string,
	subject: SubjectColumns,
) =>
	and(
		eq(table.organizationId, organizationId),
		subject.itemId ? eq(table.itemId, subject.itemId) : eq(table.typeId, subject.typeId ?? ""),
	);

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
const photoRef = (row: Pick<PhotoRow, "id" | "width" | "height">): EquipmentPhotoRef => ({
	id: row.id,
	url: equipmentPhotoUrl(row.id),
	width: row.width,
	height: row.height,
});

/**
 * Lock the photographed type or item and decide whether the actor may change its
 * photos: owners and admins for type photos (setup); for item photos whoever may
 * manage the item's availability. An item outside that authority, in another
 * organization or missing is unauthorized; a missing type is `null`.
 */
async function manageSubject(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	subject: SubjectColumns,
): Promise<{ archived: boolean } | null> {
	const access = await equipmentAccess(tx, actor);
	if (subject.typeId) {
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
	if (!access.canManage || !subject.itemId) throw denied();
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
async function refuseMissing(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	reason: "not_found" | "upload_not_found",
): Promise<never> {
	const access = await equipmentAccess(tx, actor);
	if (!access.canManage || !access.all) throw denied();
	throw new Refused(reason);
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
		await db.transaction((tx) => manageSubject(tx, actor, intent));
		return true;
	} catch (error) {
		if (error instanceof AuthorizationError) return false;
		throw error;
	}
}

const audit = (
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	subject: SubjectColumns,
	action: AuditAction,
	changes: Record<string, unknown>,
) =>
	tx.insert(auditLog).values({
		organizationId: actor.organizationId,
		entityType: subject.itemId ? "equipment_item" : "equipment_type",
		entityId: subject.itemId ?? subject.typeId ?? "",
		performedBy: actor.userId,
		action,
		changes: JSON.stringify(changes),
	});

const expired = (intent: typeof upload.$inferSelect) =>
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
): Promise<EquipmentPhotoOutcome<{ uploadIds: string[] }>> {
	const target = columns(subject);
	return db
		.transaction(async (tx) => {
			const managed = await manageSubject(tx, actor, target);
			if (!managed) throw new Refused("not_found");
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
							intent.typeId !== target.typeId ||
							intent.itemId !== target.itemId,
					)
				)
					throw new Refused("request_conflict");
				return { ok: true as const, uploadIds };
			}
			if (managed.archived) throw new Refused("archived");
			const [{ count }] = target.itemId
				? await tx
						.select({ count: sql<number>`count(*)::int` })
						.from(equipmentPhoto)
						.where(subjectFilter(equipmentPhoto, actor.organizationId, target))
				: [{ count: 0 }];
			const limit = target.itemId ? MAX_EQUIPMENT_ITEM_PHOTOS : MAX_EQUIPMENT_TYPE_PHOTOS;
			if (count + uploadIds.length > limit)
				throw new Refused("photo_limit", Math.max(0, limit - count));
			const [{ last }] = await tx
				.select({ last: sql<number>`coalesce(max(${upload.uploadOrder}),0)::int` })
				.from(upload)
				.where(subjectFilter(upload, actor.organizationId, target));
			const now = systemClock.nowInstant();
			const folder = target.itemId ? `items/${target.itemId}` : `types/${target.typeId}`;
			const inserted = await tx
				.insert(upload)
				.values(
					uploadIds.map((id, index) => ({
						id,
						organizationId: actor.organizationId,
						...target,
						uploadedBy: actor.userId,
						uploadOrder: last + index + 1,
						storageKey: `equipment-photos/${actor.organizationId}/${folder}/${id}.webp`,
						createdAt: dateFromInstant(now),
						nextAttemptAt: dateFromInstant(now.add({ hours: 1 })),
					})),
				)
				.onConflictDoNothing({ target: upload.id })
				.returning({ id: upload.id });
			// A collision outside this scope rolls back every identity in the selection.
			if (inserted.length !== uploadIds.length) throw new Refused("request_conflict");
			return { ok: true as const, uploadIds };
		})
		.catch(refusal);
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
		let managed: { archived: boolean } | null | "forbidden";
		try {
			managed = await manageSubject(tx, actor, known);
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
			.where(subjectFilter(equipmentPhoto, actor.organizationId, known));
		if (known.itemId && photos.length >= MAX_EQUIPMENT_ITEM_PHOTOS) return refuse("photo_limit");
		if (known.typeId)
			for (const previous of photos) {
				await tx.delete(equipmentPhoto).where(eq(equipmentPhoto.id, previous.id));
				await audit(tx, actor, known, AuditAction.EQUIPMENT_PHOTO_REMOVED, {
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
				...known,
				isCover: !!known.itemId && !photos.some((photo) => photo.isCover),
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
		await audit(tx, actor, known, AuditAction.EQUIPMENT_PHOTO_ADDED, {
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
async function purgeRemovedEquipmentPhotos(db: Database, organizationId: string, ids: string[]) {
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
 * Remove one photo for good: the row, then its stored object. `removed: false` is
 * an already removed photo. Removing the cover makes the oldest remaining photo
 * the cover. There is no history and no restore; the audit log names the photo.
 */
export async function removeEquipmentPhoto(
	db: Database,
	actor: EquipmentActor,
	photoId: string,
): Promise<EquipmentPhotoOutcome<{ removed: boolean }>> {
	const outcome = await db
		.transaction(async (tx) => {
			const [known] = await tx
				.select({ typeId: upload.typeId, itemId: upload.itemId, status: upload.status })
				.from(upload)
				.where(and(eq(upload.organizationId, actor.organizationId), eq(upload.id, photoId)));
			if (!known) return refuseMissing(tx, actor, "not_found");
			const managed = await manageSubject(tx, actor, known);
			if (!managed) throw new Refused("not_found");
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
					return { ok: true as const, removed: false };
				throw new Refused("not_found");
			}
			if (managed.archived) throw new Refused("archived");
			// The DELETE trigger queues the object in the ledger.
			await tx.delete(equipmentPhoto).where(eq(equipmentPhoto.id, photoId));
			if (photo.isCover && photo.itemId)
				await tx.execute(
					sql`update equipment_photo set is_cover = true where id = (select id from equipment_photo where organization_id = ${actor.organizationId} and item_id = ${photo.itemId} order by upload_order, id limit 1)`,
				);
			await audit(tx, actor, known, AuditAction.EQUIPMENT_PHOTO_REMOVED, { photoId });
			return { ok: true as const, removed: true };
		})
		.catch(refusal);
	if (outcome.ok && outcome.removed)
		await purgeRemovedEquipmentPhotos(db, actor.organizationId, [photoId]);
	return outcome;
}

/** Choose which of an item's photos shows wherever the item appears. */
export async function chooseEquipmentPhotoCover(
	db: Database,
	actor: EquipmentActor,
	photoId: string,
): Promise<EquipmentPhotoOutcome> {
	return db
		.transaction(async (tx) => {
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
			if (!known.itemId) {
				await manageSubject(tx, actor, known);
				throw new Refused("not_found");
			}
			const managed = await manageSubject(tx, actor, known);
			if (!managed) throw new Refused("not_found");
			if (managed.archived) throw new Refused("archived");
			const [photo] = await tx
				.select({ isCover: equipmentPhoto.isCover })
				.from(equipmentPhoto)
				.where(eq(equipmentPhoto.id, photoId));
			if (!photo) throw new Refused("not_found");
			if (photo.isCover) return { ok: true as const };
			await tx
				.update(equipmentPhoto)
				.set({ isCover: false })
				.where(
					and(
						subjectFilter(equipmentPhoto, actor.organizationId, known),
						eq(equipmentPhoto.isCover, true),
					),
				);
			await tx.update(equipmentPhoto).set({ isCover: true }).where(eq(equipmentPhoto.id, photoId));
			await audit(tx, actor, known, AuditAction.EQUIPMENT_PHOTO_COVER_CHOSEN, { photoId });
			return { ok: true as const };
		})
		.catch(refusal);
}

/**
 * Check a stable identity before retrying a possibly completed binary request:
 * the saved photo, or null when the upload may still be sent.
 */
export async function reconcileEquipmentPhotoUpload(
	db: Database,
	actor: EquipmentActor,
	uploadId: string,
): Promise<EquipmentPhotoOutcome<{ photo: EquipmentPhotoView | null }>> {
	return db
		.transaction(async (tx) => {
			const intent = await ownedEquipmentPhotoUpload(tx, actor, uploadId);
			if (!intent) return refuseMissing(tx, actor, "upload_not_found");
			const managed = await manageSubject(tx, actor, intent);
			if (!managed) throw new Refused("not_found");
			const saved = await findEquipmentPhoto(tx, actor.organizationId, uploadId);
			if (saved) return { ok: true as const, photo: equipmentPhotoView(saved) };
			if (expired(intent)) throw new Refused("upload_expired");
			if (managed.archived) throw new Refused("archived");
			return { ok: true as const, photo: null };
		})
		.catch(refusal);
}

type EquipmentReadAccess = Awaited<ReturnType<typeof equipmentAccess>>;

/**
 * The one read rule for an `equipment_photo` row, shared by the image route and
 * every thumbnail or gallery a read returns, so a view never offers a photo the
 * route then refuses. Staff see photos within their scope: every type photo, an
 * item's photos when they cover the item, and its cover when they cover one of
 * its retained assignments. An employee sees the type photo and the item cover
 * of their own retained assignments. Everyone else sees nothing.
 */
function equipmentPhotoReadable(access: EquipmentReadAccess): SQL<boolean> {
	const photo = equipmentPhoto;
	const ofPhoto = sql`(ea.item_id = ${photo.itemId} or ea.type_id = ${photo.typeId})`;
	const own = access.employeeId
		? sql`((${photo.typeId} is not null or ${photo.isCover}) and exists(select 1 from equipment_assignment ea where ea.organization_id = ${photo.organizationId} and ea.employee_id = ${access.employeeId} and ${ofPhoto}))`
		: sql`false`;
	if (!access.canManage) return sql<boolean>`${own}`;
	// A covered past assignment shows only what the assignment itself shows: the cover.
	return sql<boolean>`(${own} or ${photo.typeId} is not null
 or exists(select 1 from equipment_item where equipment_item.organization_id = ${photo.organizationId} and equipment_item.id = ${photo.itemId} and ${equipmentItemScope(access)})
 or (${photo.isCover} and exists(select 1 from equipment_assignment ea where ea.organization_id = ${photo.organizationId} and ea.item_id = ${photo.itemId} and ${equipmentAssignmentScope(access, sql`ea`)})))`;
}

/**
 * The photo behind an image request, when the reader may see it
 * (`equipmentPhotoReadable`). Another organization and equipment switched off
 * see nothing.
 */
export async function readableEquipmentPhoto(
	db: Database,
	actor: EquipmentActor,
	photoId: string,
): Promise<PhotoRow | null> {
	return db.transaction(async (tx) => {
		const access = await equipmentAccess(tx, actor);
		const [photo] = await tx
			.select()
			.from(equipmentPhoto)
			.where(
				and(
					eq(equipmentPhoto.organizationId, actor.organizationId),
					eq(equipmentPhoto.id, photoId),
					equipmentPhotoReadable(access),
				),
			);
		return photo ?? null;
	});
}

/**
 * The photo each item and type shows to this reader: an item's cover, otherwise
 * its type's photo, otherwise none (the views draw an icon). A photo the reader
 * may not open is skipped, so the next fallback shows instead.
 */
export async function readEquipmentDisplayPhotos(
	tx: Pick<EquipmentTransaction, "select">,
	organizationId: string,
	access: EquipmentReadAccess,
	itemIds: Iterable<string | null | undefined>,
	typeIds: Iterable<string | null | undefined>,
) {
	const items = [...new Set([...itemIds].filter((id): id is string => !!id))];
	const types = [...new Set([...typeIds].filter((id): id is string => !!id))];
	const rows =
		items.length || types.length
			? await tx
					.select({
						id: equipmentPhoto.id,
						itemId: equipmentPhoto.itemId,
						typeId: equipmentPhoto.typeId,
						width: equipmentPhoto.width,
						height: equipmentPhoto.height,
					})
					.from(equipmentPhoto)
					.where(
						and(
							eq(equipmentPhoto.organizationId, organizationId),
							or(
								items.length
									? and(inArray(equipmentPhoto.itemId, items), eq(equipmentPhoto.isCover, true))
									: undefined,
								types.length ? inArray(equipmentPhoto.typeId, types) : undefined,
							),
							equipmentPhotoReadable(access),
						),
					)
			: [];
	const covers = new Map(rows.filter((r) => r.itemId).map((r) => [r.itemId, photoRef(r)]));
	const typePhotos = new Map(rows.filter((r) => r.typeId).map((r) => [r.typeId, photoRef(r)]));
	const type = (typeId: string) => typePhotos.get(typeId) ?? null;
	return {
		type,
		item: (itemId: string | null, typeId: string) =>
			(itemId ? covers.get(itemId) : undefined) ?? type(typeId),
	};
}

/** Give the setup page's types their photo and its items their display photo. */
export async function withSetupPhotos(
	tx: Pick<EquipmentTransaction, "select">,
	organizationId: string,
	access: EquipmentReadAccess,
	view: EquipmentSetupView,
): Promise<EquipmentSetupView> {
	const photos = await readEquipmentDisplayPhotos(
		tx,
		organizationId,
		access,
		view.items.map((item) => item.id),
		view.types.map((type) => type.id),
	);
	const typed = (type: EquipmentTypeView) => ({ ...type, photo: photos.type(type.id) });
	return {
		...view,
		types: view.types.map(typed),
		selectableTypes: view.selectableTypes.map(typed),
		items: view.items.map((item) => ({ ...item, photo: photos.item(item.id, item.typeId) })),
	};
}

/** Every photo of one item the reader may open, in upload order, with its type's fallback. */
async function readItemPhotos(
	tx: Pick<EquipmentTransaction, "select">,
	organizationId: string,
	access: EquipmentReadAccess,
	item: { id: string; typeId: string; archived: boolean },
	typePhoto: EquipmentPhotoRef | null,
): Promise<EquipmentItemPhotos> {
	const rows = await tx
		.select()
		.from(equipmentPhoto)
		.where(
			and(
				eq(equipmentPhoto.organizationId, organizationId),
				eq(equipmentPhoto.itemId, item.id),
				equipmentPhotoReadable(access),
			),
		)
		.orderBy(asc(equipmentPhoto.uploadOrder), asc(equipmentPhoto.id));
	return { photos: rows.map(equipmentPhotoView), typePhoto, canManage: !item.archived };
}

/**
 * Give an equipment view the display photos its reader may open. One item's
 * page also gets that item's gallery.
 */
export async function withEquipmentPhotos(
	tx: Pick<EquipmentTransaction, "select">,
	organizationId: string,
	access: EquipmentReadAccess,
	view: EquipmentView,
	itemId?: string,
): Promise<EquipmentView> {
	const photos = await readEquipmentDisplayPhotos(
		tx,
		organizationId,
		access,
		[
			...view.assignments.map((a) => a.itemId),
			...view.readinessItems.map((i) => i.id),
			...view.availableItems.map((i) => i.id),
		],
		[
			...view.assignments.map((a) => a.typeId),
			...view.readinessItems.map((i) => i.typeId),
			...view.availableItems.map((i) => i.typeId),
			...view.availableQuantityTypes.map((t) => t.id),
			...view.registrationTypes.map((t) => t.id),
		],
	);
	const item = itemId ? view.readinessItems.find((i) => i.id === itemId) : undefined;
	return {
		...view,
		assignments: view.assignments.map((a) => ({ ...a, photo: photos.item(a.itemId, a.typeId) })),
		readinessItems: view.readinessItems.map((i) => ({ ...i, photo: photos.item(i.id, i.typeId) })),
		availableItems: view.availableItems.map((i) => ({ ...i, photo: photos.item(i.id, i.typeId) })),
		availableQuantityTypes: view.availableQuantityTypes.map((t) => ({
			...t,
			photo: photos.type(t.id),
		})),
		registrationTypes: view.registrationTypes.map((t) => ({ ...t, photo: photos.type(t.id) })),
		...(item
			? {
					itemPhotos: await readItemPhotos(
						tx,
						organizationId,
						access,
						item,
						photos.type(item.typeId),
					),
				}
			: {}),
	};
}
