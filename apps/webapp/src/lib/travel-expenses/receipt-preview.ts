import "server-only";
import { createLogger } from "@/lib/logger";
import {
	deletePrivateObjectVersions,
	privateObjectExists,
	readPrivateObject,
	uploadPrivateObject,
} from "@/lib/storage/export-s3-client";
import { isMissingObjectError } from "@/lib/storage/missing-object";
import { isTravelExpenseImageMime } from "./attachment-validation";
import {
	RECEIPT_PREVIEW_MIME_TYPE,
	RECEIPT_PREVIEW_SIZE,
	type ReceiptObject,
	receiptPreviewKey,
} from "./receipt-object";

/**
 * Small previews of receipt images (#690). An expense tile shows a 64 px
 * thumbnail, so it loads this preview instead of the full original. Previews
 * are rendered on first use and kept in private storage next to their
 * write-once original; access is decided by whoever serves them. Deleting a
 * receipt object deletes its preview too (`receipt-object`, which stays free of
 * `sharp` so the worker's cleanup job never loads it).
 */

const logger = createLogger("TravelExpenseReceiptPreview");

/**
 * Renders the square, upright WebP preview of a receipt image, cropped like
 * the tile shows it. Null for a PDF or an image that cannot be read.
 */
export async function renderReceiptPreview(
	bytes: Uint8Array,
	mimeType: string,
): Promise<Uint8Array | null> {
	if (!isTravelExpenseImageMime(mimeType)) return null;
	try {
		const sharp = (await import("sharp")).default;
		const preview = await sharp(bytes)
			.autoOrient()
			.resize(RECEIPT_PREVIEW_SIZE, RECEIPT_PREVIEW_SIZE, { fit: "cover" })
			.webp({ quality: 70 })
			.toBuffer();
		return new Uint8Array(preview);
	} catch {
		return null;
	}
}

/** The stored preview, or null when none is stored yet (or it cannot be read). */
async function readStoredPreview(organizationId: string, key: string) {
	try {
		return await readPrivateObject({ organizationId, key, bucket: null, versionId: null });
	} catch (error) {
		if (!isMissingObjectError(error)) {
			logger.warn({ error, key }, "Failed to read receipt preview; rendering it again");
		}
		return null;
	}
}

/**
 * Stores a preview beside its original. Receipt deletion removes the original
 * before the preview, so a preview stored after that deletion finds the
 * original gone and removes itself instead of outliving the receipt.
 */
async function storePreview(original: ReceiptObject, key: string, bytes: Uint8Array) {
	try {
		await uploadPrivateObject(original.organizationId, key, bytes, RECEIPT_PREVIEW_MIME_TYPE);
		if (!(await privateObjectExists(original))) {
			await deletePrivateObjectVersions({
				organizationId: original.organizationId,
				key,
				bucket: original.bucket,
			});
		}
	} catch (error) {
		// Still served; the next request renders it again.
		logger.warn({ error, key }, "Failed to store receipt preview");
	}
}

/**
 * The stored preview of a receipt, rendered from the original on first use.
 * `readOriginal` must return the verified original. Null when the receipt has
 * no preview: a PDF, or an image that cannot be read (tried only once).
 */
export async function loadReceiptPreview(
	input: ReceiptObject & { mimeType: string; readOriginal: () => Promise<Uint8Array> },
): Promise<Uint8Array | null> {
	if (!isTravelExpenseImageMime(input.mimeType)) return null;
	const key = receiptPreviewKey(input.key);
	const stored = await readStoredPreview(input.organizationId, key);
	if (stored) return stored.byteLength > 0 ? stored : null;
	const preview = await renderReceiptPreview(await input.readOriginal(), input.mimeType);
	// An empty object records an image without a preview, so it is not rendered again.
	await storePreview(input, key, preview ?? new Uint8Array());
	return preview;
}
