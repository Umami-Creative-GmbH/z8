import { beforeEach, describe, expect, it, vi } from "vitest";

const clients = vi.hoisted(
	() => [] as Array<{ config: unknown; destroy: ReturnType<typeof vi.fn> }>,
);

vi.mock("@aws-sdk/client-s3", () => ({
	S3Client: vi.fn().mockImplementation(function S3Client(config) {
		const client = { config, destroy: vi.fn() };
		clients.push(client);
		return client;
	}),
}));

const { withS3Client } = await import("./with-s3-client");

const tenantA = {
	accessKeyId: "a-key",
	secretAccessKey: "a-secret",
	region: "eu-central-1",
	endpoint: "https://a.example.com",
};
const tenantB = {
	accessKeyId: "b-key",
	secretAccessKey: "b-secret",
	region: "us-east-1",
	endpoint: null,
	forcePathStyle: false,
};

describe("withS3Client", () => {
	beforeEach(() => {
		clients.length = 0;
	});

	it("builds a client from the given credentials and destroys it once the work settles", async () => {
		let destroyedDuringWork: boolean | undefined;
		const result = await withS3Client(tenantA, async (client) => {
			await Promise.resolve();
			destroyedDuringWork =
				(client as unknown as (typeof clients)[number]).destroy.mock.calls.length > 0;
			return "done";
		});

		expect(result).toBe("done");
		expect(destroyedDuringWork).toBe(false);
		expect(clients).toHaveLength(1);
		expect(clients[0]?.config).toEqual({
			endpoint: "https://a.example.com",
			region: "eu-central-1",
			credentials: { accessKeyId: "a-key", secretAccessKey: "a-secret" },
			forcePathStyle: true,
		});
		expect(clients[0]?.destroy).toHaveBeenCalledTimes(1);
	});

	it("destroys the client when the work fails, and rethrows", async () => {
		await expect(
			withS3Client(tenantA, async () => {
				throw new Error("AccessDenied");
			}),
		).rejects.toThrow("AccessDenied");

		expect(clients[0]?.destroy).toHaveBeenCalledTimes(1);
	});

	it("never shares a client between calls or tenants", async () => {
		await withS3Client(tenantA, async () => undefined);
		await withS3Client(tenantB, async () => undefined);
		await withS3Client(tenantA, async () => undefined);

		expect(clients).toHaveLength(3);
		expect(clients[1]?.config).toEqual({
			endpoint: undefined,
			region: "us-east-1",
			credentials: { accessKeyId: "b-key", secretAccessKey: "b-secret" },
			forcePathStyle: false,
		});
		expect(clients.every((client) => client.destroy.mock.calls.length === 1)).toBe(true);
	});
});
