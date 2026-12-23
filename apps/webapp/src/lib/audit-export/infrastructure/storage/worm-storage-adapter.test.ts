import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
	clients: [] as Array<{ config: { credentials: unknown }; destroy: ReturnType<typeof vi.fn> }>,
	send: vi.fn(),
	getStorageConfig: vi.fn(),
	findFirst: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", () => {
	const command = (kind: string) =>
		vi.fn().mockImplementation(function Command(input) {
			return { kind, input };
		});
	return {
		S3Client: vi.fn().mockImplementation(function S3Client(config) {
			const client = { config, destroy: vi.fn(), send: mockState.send };
			mockState.clients.push(client);
			return client;
		}),
		GetObjectLockConfigurationCommand: command("lock-config"),
		GetObjectRetentionCommand: command("retention"),
		HeadObjectCommand: command("head"),
		PutObjectCommand: command("put"),
		PutObjectRetentionCommand: command("put-retention"),
	};
});

vi.mock("@/lib/storage/export-s3-client", () => ({
	getStorageConfig: mockState.getStorageConfig,
}));

vi.mock("@/db", () => ({
	auditExportConfig: { organizationId: "organization_id" },
	db: {
		query: { auditExportConfig: { findFirst: mockState.findFirst } },
		update: () => ({ set: () => ({ where: async () => undefined }) }),
	},
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const { S3WORMStorageAdapter } = await import("./worm-storage-adapter");

function tenantConfig(organizationId: string) {
	return {
		bucket: `${organizationId}-bucket`,
		accessKeyId: `${organizationId}-key`,
		secretAccessKey: `${organizationId}-secret`,
		region: "eu-central-1",
		endpoint: null,
		forcePathStyle: false,
	};
}

describe("S3WORMStorageAdapter", () => {
	const adapter = new S3WORMStorageAdapter();

	beforeEach(() => {
		mockState.clients.length = 0;
		mockState.send.mockReset();
		mockState.getStorageConfig.mockImplementation(async (organizationId: string) =>
			tenantConfig(organizationId),
		);
		mockState.findFirst.mockResolvedValue({ retentionMode: "governance" });
	});

	it("destroys every client it creates, on success and on failure", async () => {
		mockState.send.mockImplementation(async (command: { kind: string }) =>
			command.kind === "lock-config"
				? { ObjectLockConfiguration: { ObjectLockEnabled: "Enabled" } }
				: {},
		);
		await adapter.checkObjectLockSupport("org_a");
		await adapter.uploadWithRetention("org_a", "k", Buffer.from("zip"), 10);
		await adapter.verifyObjectLock("org_a", "k");
		await adapter.getObjectMetadata("org_a", "k");

		mockState.send.mockRejectedValue(new Error("AccessDenied"));
		await adapter.checkObjectLockSupport("org_a");
		await adapter.verifyObjectLock("org_a", "k");
		await adapter.getObjectMetadata("org_a", "k");
		await expect(adapter.uploadWithRetention("org_a", "k", Buffer.from("zip"), 10)).rejects.toThrow(
			"AccessDenied",
		);

		expect(mockState.clients.length).toBeGreaterThan(0);
		for (const client of mockState.clients) {
			expect(client.destroy).toHaveBeenCalledTimes(1);
		}
	});

	it("builds each call's client from that organization's own credentials", async () => {
		mockState.send.mockResolvedValue({});

		await adapter.getObjectMetadata("org_a", "k");
		await adapter.getObjectMetadata("org_b", "k");

		expect(mockState.getStorageConfig.mock.calls).toEqual([["org_a"], ["org_b"]]);
		expect(mockState.clients.map((client) => client.config.credentials)).toEqual([
			{ accessKeyId: "org_a-key", secretAccessKey: "org_a-secret" },
			{ accessKeyId: "org_b-key", secretAccessKey: "org_b-secret" },
		]);
	});
});
