import { z } from "zod";

/**
 * Equipment photos (#2104, Q30–Q34). Client-safe contracts: a type has at most
 * one photo, an item up to ten with one cover. Wherever an item appears it shows
 * its cover, otherwise its type's photo, otherwise an icon.
 */
export const MAX_EQUIPMENT_ITEM_PHOTOS = 10;
export const MAX_EQUIPMENT_TYPE_PHOTOS = 1;

/** One photo as the views show it; the URL is the authenticated proxy route. */
export interface EquipmentPhotoRef {
	id: string;
	url: string;
	width: number;
	height: number;
}
export interface EquipmentPhotoView extends EquipmentPhotoRef {
	cover: boolean;
	createdAt: string;
}
/** The item page's photos: the item's own, its type's fallback and whether the reader may change them. */
export interface EquipmentItemPhotos {
	photos: EquipmentPhotoView[];
	typePhoto: EquipmentPhotoRef | null;
	canManage: boolean;
}

export const equipmentPhotoUrl = (photoId: string) =>
	`/api/organization/equipment/photos/${photoId}`;

export const equipmentPhotoSubjectSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("type"), typeId: z.uuid() }),
	z.strictObject({ kind: z.literal("item"), itemId: z.uuid() }),
]);
export type EquipmentPhotoSubject = z.infer<typeof equipmentPhotoSubjectSchema>;

export const initiateEquipmentPhotoSchema = z.strictObject({
	subject: equipmentPhotoSubjectSchema,
	uploadIds: z
		.array(z.uuid())
		.min(1)
		.max(MAX_EQUIPMENT_ITEM_PHOTOS)
		.refine((ids) => new Set(ids).size === ids.length),
});
export const equipmentPhotoReferenceSchema = z.strictObject({ photoId: z.uuid() });
export const equipmentPhotoUploadReferenceSchema = z.strictObject({ uploadId: z.uuid() });

/**
 * Why a photo change was refused. Missing authority is an `AuthorizationError`
 * instead, so an item outside the reader's scope is indistinguishable from none.
 */
export type EquipmentPhotoRefusal =
	| "not_found"
	| "archived"
	| "photo_limit"
	| "upload_not_found"
	| "upload_expired"
	| "request_conflict";

export type EquipmentPhotoOutcome<T extends object = object> =
	| ({ ok: true } & T)
	| { ok: false; reason: EquipmentPhotoRefusal; remaining?: number };
