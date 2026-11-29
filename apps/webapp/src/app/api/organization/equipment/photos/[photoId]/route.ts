import { db } from "@/db";
import { compareInstants, instantFromDate, systemClock } from "@/lib/datetime/temporal-core";
import { AuthorizationError } from "@/lib/effect/errors";
import { runServerActionSafe } from "@/lib/effect/result";
import { equipmentActor } from "@/lib/organization/equipment/equipment-actor";
import {
	equipmentPhotoView,
	finalizeEquipmentPhotoUpload,
	findEquipmentPhoto,
	mayAttachEquipmentPhotoUpload,
	noteEquipmentPhotoUploadFailure,
	ownedEquipmentPhotoUpload,
	pinEquipmentPhotoStorage,
	readableEquipmentPhoto,
	rejectEquipmentPhotoUpload,
} from "@/lib/organization/equipment/photos";
import { checkRateLimit, createRateLimitResponse } from "@/lib/rate-limit";
import {
	getStorageConfig,
	readPrivateObject,
	uploadPrivateObject,
} from "@/lib/storage/export-s3-client";
import {
	PhotoInputError,
	processPhoto,
	readPhotoBody,
} from "@/lib/storage/private-photo-processing";

/**
 * Equipment photos (#2104) through an authenticated proxy: GET serves a photo
 * the reader may see, POST attaches the binary of the caller's own upload
 * intent. Nothing is ever public or cached.
 */
const privateHeaders = {
	"Cache-Control": "private, no-store",
	"X-Content-Type-Options": "nosniff",
	Vary: "Cookie",
};
type Context = { params: Promise<{ photoId: string }> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function failure(error: string, status: number, reason = error) {
	return Response.json({ ok: false, error, reason }, { status, headers: privateHeaders });
}
const resolveActor = () => runServerActionSafe(equipmentActor);
const denied = (code?: string) =>
	failure("Photo access denied", code === "AuthenticationError" ? 401 : 403);

export async function GET(_request: Request, context: Context) {
	const actor = await resolveActor();
	if (!actor.success) return denied(actor.code);
	const { photoId } = await context.params;
	if (!uuid.test(photoId)) return failure("Photo not found", 404);
	let row: Awaited<ReturnType<typeof readableEquipmentPhoto>>;
	try {
		row = await readableEquipmentPhoto(db, actor.data, photoId);
	} catch (error) {
		if (error instanceof AuthorizationError) return denied(error._tag);
		throw error;
	}
	if (!row) return failure("Photo not found", 404);
	try {
		const bytes = await readPrivateObject({
			organizationId: actor.data.organizationId,
			key: row.storageKey,
			bucket: row.storageBucket,
			versionId: row.storageVersionId,
		});
		return new Response(new Uint8Array(bytes), {
			headers: {
				...privateHeaders,
				"Content-Type": "image/webp",
				"Content-Disposition": 'inline; filename="equipment-photo.webp"',
			},
		});
	} catch {
		return failure("Photo is temporarily unavailable", 503);
	}
}

export async function POST(request: Request, context: Context) {
	if (request.headers.get("origin") !== new URL(request.url).origin)
		return failure("Upload origin denied", 403);
	const actor = await resolveActor();
	if (!actor.success) return denied(actor.code);
	const { photoId } = await context.params;
	if (!uuid.test(photoId)) return failure("Upload not found", 404);
	const intent = await ownedEquipmentPhotoUpload(db, actor.data, photoId);
	if (!intent) return failure("Upload not found", 404);
	// The feature and the caller's current authority come before any replay or body.
	if (!(await mayAttachEquipmentPhotoUpload(db, actor.data, intent))) return denied();
	try {
		const already = await findEquipmentPhoto(db, actor.data.organizationId, photoId);
		if (already)
			return Response.json(
				{ ok: true, photo: equipmentPhotoView(already) },
				{ headers: privateHeaders },
			);
		if (
			intent.status !== "pending" ||
			compareInstants(instantFromDate(intent.nextAttemptAt), systemClock.nowInstant()) <= 0
		)
			return failure("Upload expired", 409, "upload_expired");
		const rateLimit = await checkRateLimit(
			JSON.stringify([actor.data.organizationId, actor.data.userId]),
			"equipmentPhotoUpload",
		);
		if (!rateLimit.allowed) {
			const response = createRateLimitResponse(rateLimit);
			for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
			return response;
		}
		const image = await processPhoto(
			await readPhotoBody(request),
			request.headers.get("content-type")?.split(";")[0] ?? null,
		);
		const config = await getStorageConfig(actor.data.organizationId);
		if (!config) throw new Error("Private storage unavailable");
		if (!(await pinEquipmentPhotoStorage(db, actor.data, photoId, config.bucket))) {
			const existing = await findEquipmentPhoto(db, actor.data.organizationId, photoId);
			if (existing)
				return Response.json(
					{ ok: true, photo: equipmentPhotoView(existing) },
					{ headers: privateHeaders },
				);
			return failure("Upload expired", 409, "upload_expired");
		}
		// Authority is decided again inside the attachment transaction.
		const outcome = await finalizeEquipmentPhotoUpload(db, actor.data, photoId, image, (key) =>
			uploadPrivateObject(
				actor.data.organizationId,
				key,
				image.bytes,
				"image/webp",
				undefined,
				config.bucket,
			),
		);
		if (!outcome.ok) return failure(outcome.reason, outcome.reason === "forbidden" ? 403 : 409);
		return Response.json(outcome, { headers: privateHeaders });
	} catch (error) {
		if (error instanceof PhotoInputError)
			await rejectEquipmentPhotoUpload(db, actor.data, photoId, error.message);
		else await noteEquipmentPhotoUploadFailure(db, actor.data, photoId);
		return failure(
			error instanceof PhotoInputError ? error.message : "Photo upload failed. Please try again.",
			error instanceof PhotoInputError ? error.status : 503,
			error instanceof PhotoInputError ? error.reason : "upload_failed",
		);
	}
}
