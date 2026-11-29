/** The inclusive size limit of one uploaded private photo (vehicles, equipment). Client-safe. */
export const MAX_PRIVATE_PHOTO_BYTES = 10 * 1024 * 1024;

/** What the upload pickers accept; the server sniffs the real type. */
export const PRIVATE_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
