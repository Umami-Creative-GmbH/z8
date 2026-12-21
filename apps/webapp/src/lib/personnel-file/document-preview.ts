import "server-only";
import { RECEIPT_PREVIEW_MIME_TYPE } from "@/lib/travel-expenses/receipt-object";
import { loadReceiptPreview } from "@/lib/travel-expenses/receipt-preview";

/**
 * Personnel document previews, rendered like receipt previews (with `sharp`).
 * Kept apart from `./storage`, which the worker loads to delete documents, so the
 * worker never loads the image renderer.
 */
export const loadPersonnelDocumentPreview = loadReceiptPreview;
export const PERSONNEL_DOCUMENT_PREVIEW_MIME_TYPE = RECEIPT_PREVIEW_MIME_TYPE;
