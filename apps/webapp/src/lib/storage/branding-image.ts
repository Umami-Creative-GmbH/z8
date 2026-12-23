import { getPublicUrl } from "@/lib/storage/s3-client";

const BRANDING_IMAGE_FOLDERS = {
	"branding-logo": "branding/logos",
	"branding-background": "branding/backgrounds",
} as const;

export type BrandingImageType = keyof typeof BRANDING_IMAGE_FOLDERS;

export function isBrandingImageType(uploadType: string): uploadType is BrandingImageType {
	return Object.hasOwn(BRANDING_IMAGE_FOLDERS, uploadType);
}

export function createBrandingImageStorageKey(
	type: BrandingImageType,
	organizationId: string,
	uploadedAt: number = Date.now(),
): string {
	return `${BRANDING_IMAGE_FOLDERS[type]}/${organizationId}-${uploadedAt}.webp`;
}

/**
 * Whether the address names a file made by `createBrandingImageStorageKey` for this organization.
 * Visitors' browsers request branding images before sign-in, so no other address may be saved.
 */
export function isUploadedBrandingImageUrl(
	url: string,
	type: BrandingImageType,
	organizationId: string,
): boolean {
	const prefix = getPublicUrl(`${BRANDING_IMAGE_FOLDERS[type]}/${organizationId}-`);
	return url.startsWith(prefix) && /^\d+\.webp$/.test(url.slice(prefix.length));
}
