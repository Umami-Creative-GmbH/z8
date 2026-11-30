import type { EquipmentPhotoRefusal } from "@/lib/organization/equipment/photo-types";
import type {
	ActionFailure,
	ActionMessage,
	RefusalMessages,
	RefusalOverrides,
} from "@/lib/organization-action/action-error-message";

/** Why the upload route refused a photo body, or the browser refused it before sending. */
export type EquipmentPhotoInputRefusal =
	| "heic_unsupported"
	| "unsupported_image"
	| "animated_image"
	| "invalid_image"
	| "photo_too_large"
	| "forbidden";

/** Every refusal a photo upload, removal or cover choice can carry. */
export type PhotoRefusal = EquipmentPhotoRefusal | EquipmentPhotoInputRefusal;

/** Whether a refusal is final: the person fixes it by choosing again, not by retrying. */
const FINAL = {
	invalid_image: true,
	unsupported_image: true,
	heic_unsupported: true,
	animated_image: true,
	photo_too_large: true,
	upload_expired: true,
	upload_not_found: true,
	archived: true,
	not_found: true,
	photo_limit: true,
	forbidden: true,
	request_conflict: false,
} satisfies Record<PhotoRefusal, boolean>;

function isPhotoRefusal(refusal: string | null | undefined): refusal is PhotoRefusal {
	return refusal != null && Object.hasOwn(FINAL, refusal);
}

/** A failed photo step as `actionErrorMessage` words it, with its refusal typed. */
export type PhotoFailure = Omit<ActionFailure, "refusal"> & {
	readonly refusal?: PhotoRefusal | null;
};

/** A failed action result or route answer as a photo failure; another refusal is none. */
export function photoFailure(failure: ActionFailure): PhotoFailure {
	return { ...failure, refusal: isPhotoRefusal(failure.refusal) ? failure.refusal : null };
}

/** Whether retrying can help: not for a refusal the person fixes by choosing again. */
export function isRetryablePhotoRefusal(refusal: PhotoRefusal | null | undefined) {
	return refusal == null || !FINAL[refusal];
}

const unsupported: ActionMessage = [
	"settings.equipment.photos.unsupported",
	"Choose a JPEG, PNG or WebP photo. HEIC and other formats are not supported.",
];
const accessChanged: ActionMessage = [
	"settings.equipment.photos.accessChanged",
	"You can no longer change these photos. Reload the page to check your access.",
];
const expired: ActionMessage = [
	"settings.equipment.photos.expired",
	"This upload expired. Choose the photo again to upload it.",
];
export const PHOTO_UPLOAD_FAILED: ActionMessage = [
	"settings.equipment.photos.uploadFailed",
	"The photo could not be uploaded. Try again.",
];
export const PHOTO_CHANGE_FAILED: ActionMessage = [
	"settings.equipment.photos.changeFailed",
	"The photo could not be changed. Try again.",
];

/** How uploads, removals and cover choices word a refusal (`actionErrorMessage`). */
export const EQUIPMENT_PHOTO_REFUSALS = {
	AuthenticationError: accessChanged,
	AuthorizationError: accessChanged,
	ValidationError: PHOTO_UPLOAD_FAILED,
	forbidden: accessChanged,
	heic_unsupported: unsupported,
	unsupported_image: unsupported,
	animated_image: unsupported,
	invalid_image: [
		"settings.equipment.photos.invalid",
		"This image could not be read. Choose another JPEG, PNG or WebP photo.",
	],
	photo_too_large: ["settings.equipment.photos.tooLarge", "Choose a photo no larger than 10 MB."],
	archived: [
		"settings.equipment.photos.archived",
		"Archived equipment keeps its photos, but they can no longer be changed.",
	],
	not_found: [
		"settings.equipment.photos.notFound",
		"This photo or equipment is no longer available.",
	],
	photo_limit: (t, failure) => {
		const remaining = failure.details?.remaining;
		return typeof remaining === "number"
			? t(
					"settings.equipment.photos.limit",
					"{count, plural, =0 {No photo slots remain. Remove a photo before adding another.} one {Only # photo slot remains. Choose fewer photos.} other {Only # photo slots remain. Choose fewer photos.}}",
					{ count: remaining },
				)
			: t(
					"settings.equipment.photos.full",
					"An item has at most 10 photos. Remove a photo before adding another.",
				);
	},
	upload_not_found: expired,
	upload_expired: expired,
	request_conflict: PHOTO_UPLOAD_FAILED,
} satisfies RefusalOverrides & RefusalMessages<EquipmentPhotoRefusal | EquipmentPhotoInputRefusal>;
