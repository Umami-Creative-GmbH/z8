import "server-only";
import { deletePrivateObject, deletePrivateObjectVersions } from "@/lib/storage/export-s3-client";

/**
 * A stored receipt object and the preview stored beside it (#690), without the
 * preview renderer: deleting a receipt never needs `sharp`, so the worker's
 * cleanup job runs without image processing. `receipt-preview` renders previews.
 */

/** Edge of the square preview: the 64 px tile at up to 3x pixel density. */
export const RECEIPT_PREVIEW_SIZE = 192;
export const RECEIPT_PREVIEW_MIME_TYPE = "image/webp";

/** A stored receipt object as recorded on the receipt. */
export interface ReceiptObject {
	organizationId: string;
	key: string;
	bucket: string | null;
	versionId: string | null;
}

/** The original's key is write-once, so the preview stored beside it always matches it. */
export function receiptPreviewKey(storageKey: string) {
	return `${storageKey}.preview-${RECEIPT_PREVIEW_SIZE}.webp`;
}

/**
 * Deletes a stored receipt object together with every version of its preview,
 * which is stored without a recorded version. The original goes first (see
 * `storePreview` in `receipt-preview`); a failure keeps the cleanup work, and its
 * retry deletes the already deleted original again harmlessly.
 */
export async function deleteTravelExpenseReceiptObject(input: ReceiptObject): Promise<void> {
	await deletePrivateObject(input);
	await deletePrivateObjectVersions({
		organizationId: input.organizationId,
		key: receiptPreviewKey(input.key),
		bucket: input.bucket,
	});
}
