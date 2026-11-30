"use server";

import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { ValidationError } from "@/lib/effect/errors";
import { runServerActionSafe } from "@/lib/effect/result";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { storeStep } from "@/lib/organization-action/store-step";
import type { EquipmentActor } from "./access";
import { equipmentActor } from "./equipment-actor";
import { chooseEquipmentPhotoCover, removeEquipmentPhoto } from "./photo-commands";
import {
	equipmentPhotoReferenceSchema,
	equipmentPhotoUploadReferenceSchema,
	initiateEquipmentPhotoSchema,
} from "./photo-types";
import { initiateEquipmentPhotoUploads, reconcileEquipmentPhotoUpload } from "./photo-uploads";

/**
 * Equipment photo actions (#2104). Each resolves the caller and active
 * organization, then decides type or item authority inside its transaction:
 * missing authority, another organization and equipment switched off are an
 * `AuthorizationError`; any other refusal is a `ValidationError` whose `refusal`
 * is an `EquipmentPhotoRefusal` (and, for `photo_limit`, `details.remaining`).
 * The binary itself goes to `/api/organization/equipment/photos/[photoId]`.
 */
function photoAction<S extends z.ZodType, T>(
	name: string,
	schema: S,
	run: (db: DatabaseClient, actor: EquipmentActor, input: z.infer<S>) => Promise<T>,
) {
	return (input: unknown) =>
		runServerActionSafe(
			Effect.gen(function* () {
				const actor = yield* equipmentActor;
				const parsed = schema.safeParse(input);
				if (!parsed.success)
					return yield* Effect.fail(new ValidationError({ message: "Invalid equipment photo." }));
				// The store's tagged refusals and authorization errors surface as themselves.
				const outcome = yield* storeStep(name, (db) => run(db, actor, parsed.data));
				revalidatePath("/equipment", "layout");
				revalidatePath("/my-equipment");
				revalidatePath("/settings/equipment");
				return outcome;
			}),
		);
}

const initiate = photoAction(
	"equipment.photos.initiate",
	initiateEquipmentPhotoSchema,
	(db, actor, input) => initiateEquipmentPhotoUploads(db, actor, input.subject, input.uploadIds),
);
/** Reserve one ordered selection of photo uploads for a type or an item. */
export async function initiateEquipmentPhotoUpload(input: unknown) {
	return initiate(input);
}

const remove = photoAction(
	"equipment.photos.remove",
	equipmentPhotoReferenceSchema,
	(db, actor, input) => removeEquipmentPhoto(db, actor, input.photoId),
);
/** Delete one photo and its stored object for good. */
export async function deleteEquipmentPhoto(input: unknown) {
	return remove(input);
}

const cover = photoAction(
	"equipment.photos.cover",
	equipmentPhotoReferenceSchema,
	(db, actor, input) => chooseEquipmentPhotoCover(db, actor, input.photoId),
);
/** Make one of an item's photos its cover. */
export async function setEquipmentPhotoCover(input: unknown) {
	return cover(input);
}

const reconcile = photoAction(
	"equipment.photos.reconcile",
	equipmentPhotoUploadReferenceSchema,
	(db, actor, input) => reconcileEquipmentPhotoUpload(db, actor, input.uploadId),
);
/** Before retrying an upload: its saved photo, or `null` when it may still be sent. */
export async function reconcileEquipmentPhoto(input: unknown) {
	return reconcile(input);
}
