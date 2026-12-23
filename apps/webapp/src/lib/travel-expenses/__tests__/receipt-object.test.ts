import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	deleteTravelExpenseReceiptObject,
	RECEIPT_PREVIEW_MIME_TYPE,
	receiptPreviewKey,
} from "../receipt-object";

const storage = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]> }));

vi.mock("@/lib/storage/export-s3-client", () => ({
	async deletePrivateObject(input: unknown) {
		storage.calls.push(["deletePrivateObject", input]);
	},
	async deletePrivateObjectVersions(input: unknown) {
		storage.calls.push(["deletePrivateObjectVersions", input]);
	},
}));

describe("receipt objects", () => {
	beforeEach(() => {
		storage.calls.length = 0;
	});

	it("stores a receipt's preview as WebP beside its write-once original", () => {
		expect(receiptPreviewKey("travel-expenses/org-1/receipt.jpg")).toBe(
			"travel-expenses/org-1/receipt.jpg.preview-192.webp",
		);
		expect(RECEIPT_PREVIEW_MIME_TYPE).toBe("image/webp");
	});

	it("deletes the original first, then every version of its preview", async () => {
		const receipt = {
			organizationId: "org-1",
			key: "travel-expenses/org-1/receipt.jpg",
			bucket: "private",
			versionId: "v1",
		};

		await deleteTravelExpenseReceiptObject(receipt);

		expect(storage.calls).toEqual([
			["deletePrivateObject", receipt],
			[
				"deletePrivateObjectVersions",
				{
					organizationId: "org-1",
					key: "travel-expenses/org-1/receipt.jpg.preview-192.webp",
					bucket: "private",
				},
			],
		]);
	});
});
