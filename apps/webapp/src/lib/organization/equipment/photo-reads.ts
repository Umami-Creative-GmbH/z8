import "server-only";
import { and, asc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { equipmentPhoto } from "@/db/schema";
import { systemClock } from "@/lib/datetime/temporal-core";
import {
	type EquipmentActor,
	equipmentAccess,
	equipmentAssignmentScope,
	equipmentItemScope,
	equipmentWorkerAccess,
} from "./access";
import type { EquipmentSetupView, EquipmentTypeView, EquipmentView } from "./contracts";
import { type Database, equipmentPhotoView, type PhotoRow, photoRef } from "./photo-subject";
import type { EquipmentItemPhotos, EquipmentPhotoRef } from "./photo-types";
import type { EquipmentTransaction } from "./setup";

/**
 * Who sees which equipment photo (#2104), and the decorators that give every
 * equipment read the photos its reader may open.
 */
type EquipmentReadAccess = Awaited<ReturnType<typeof equipmentAccess>>;
type Reader = Pick<EquipmentTransaction, "select">;

/**
 * The one read rule for an `equipment_photo` row, shared by the image route and
 * every thumbnail or gallery a read returns, so a view never offers a photo the
 * route then refuses. Staff see photos within their scope: every type photo, an
 * item's photos when they cover the item, and its cover when they cover one of
 * its retained assignments. An employee sees the type photo and the item cover
 * of their own retained assignments. Everyone else sees nothing.
 */
export function equipmentPhotoReadable(access: EquipmentReadAccess): SQL<boolean> {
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

/** What each item and type shows: an item's cover, else its type's photo, else none. */
export type EquipmentDisplayPhotos = {
	type: (typeId: string) => EquipmentPhotoRef | null;
	item: (itemId: string | null, typeId: string) => EquipmentPhotoRef | null;
};
const NO_PHOTOS: EquipmentDisplayPhotos = { type: () => null, item: () => null };

/**
 * The photo each item and type shows to this reader: an item's cover, otherwise
 * its type's photo, otherwise none (the views draw an icon). A photo the reader
 * may not open is skipped, so the next fallback shows instead.
 */
export async function readEquipmentDisplayPhotos(
	tx: Reader,
	organizationId: string,
	access: EquipmentReadAccess,
	itemIds: Iterable<string | null | undefined>,
	typeIds: Iterable<string | null | undefined>,
): Promise<EquipmentDisplayPhotos> {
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
		item: (itemId, typeId) => (itemId ? covers.get(itemId) : undefined) ?? type(typeId),
	};
}

/**
 * Display photos for a read whose caller has already authorized its reader
 * without a browser session, such as the departure preview: the same rule,
 * through the reader's live equipment access. Equipment switched off shows none.
 */
export async function readReaderDisplayPhotos(
	tx: Reader,
	reader: { organizationId: string; userId: string },
	itemIds: Iterable<string | null | undefined>,
	typeIds: Iterable<string | null | undefined>,
): Promise<EquipmentDisplayPhotos> {
	const access = await equipmentWorkerAccess(tx, reader, systemClock.nowInstant());
	if (!access) return NO_PHOTOS;
	return readEquipmentDisplayPhotos(tx, reader.organizationId, access, itemIds, typeIds);
}

/** Give the setup page's types their photo and its items their display photo. */
export async function withSetupPhotos(
	tx: Reader,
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
	tx: Reader,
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
	tx: Reader,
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
			...(view.historicalItems ?? []).map((i) => i.id),
		],
		[
			...view.assignments.map((a) => a.typeId),
			...view.readinessItems.map((i) => i.typeId),
			...view.availableItems.map((i) => i.typeId),
			...(view.historicalItems ?? []).map((i) => i.typeId),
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
		...(view.historicalItems
			? {
					historicalItems: view.historicalItems.map((i) => ({
						...i,
						photo: photos.item(i.id, i.typeId),
					})),
				}
			: {}),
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
