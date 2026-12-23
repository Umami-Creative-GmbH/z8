import { expect, it, vi } from "vitest";
import { createBrandingImageStorageKey, isUploadedBrandingImageUrl } from "./branding-image";
import { getPublicUrl } from "./s3-client";

vi.mock("./s3-client", () => ({
	getPublicUrl: (key: string) => `https://files.example.com/${key}`,
}));

it.each(["branding-logo", "branding-background"] as const)(
	"recognizes the address of an uploaded %s for its own organization only",
	(type) => {
		const url = getPublicUrl(createBrandingImageStorageKey(type, "org-1"));
		expect(isUploadedBrandingImageUrl(url, type, "org-1")).toBe(true);
		expect(isUploadedBrandingImageUrl(url, type, "org-2")).toBe(false);
	},
);

it("keeps the folders existing uploads use", () => {
	expect(createBrandingImageStorageKey("branding-logo", "org-1", 7)).toBe(
		"branding/logos/org-1-7.webp",
	);
	expect(createBrandingImageStorageKey("branding-background", "org-1", 7)).toBe(
		"branding/backgrounds/org-1-7.webp",
	);
});
