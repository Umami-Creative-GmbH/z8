import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
	env: {
		S3_PRIVATE_BUCKET: "private-export-bucket",
		S3_PRIVATE_ACCESS_KEY_ID: "private-access-key",
		S3_PRIVATE_SECRET_ACCESS_KEY: "private-secret-key",
		S3_PRIVATE_ENDPOINT: "https://private-s3.example.com",
		S3_PRIVATE_REGION: "eu-central-1",
		S3_PRIVATE_FORCE_PATH_STYLE: "false",
		S3_PRIVATE_PRESIGNED_URL_TTL_SECONDS: "600",
	},
	findFirst: vi.fn(),
	getOrgSecret: vi.fn(),
	getSignedUrl: vi.fn(),
	send: vi.fn(),
	destroy: vi.fn(),
	lastS3Config: undefined as unknown,
	lastGetObjectCommand: undefined as unknown,
	lastPutObjectCommand: undefined as unknown,
}));

vi.mock("@/env", () => ({
	env: mockState.env,
}));

vi.mock("@/db", () => ({
	exportStorageConfig: {
		organizationId: "organization_id",
	},
	db: {
		query: {
			exportStorageConfig: {
				findFirst: mockState.findFirst,
			},
		},
	},
}));

vi.mock("@/lib/vault", () => ({
	getOrgSecret: mockState.getOrgSecret,
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => ({
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("@aws-sdk/client-s3", () => ({
	S3Client: vi.fn().mockImplementation(function S3Client(config) {
		mockState.lastS3Config = config;
		return { send: mockState.send, destroy: mockState.destroy };
	}),
	GetObjectCommand: vi.fn().mockImplementation(function GetObjectCommand(input) {
		mockState.lastGetObjectCommand = input;
		return { input };
	}),
	PutObjectCommand: vi.fn().mockImplementation(function PutObjectCommand(input) {
		mockState.lastPutObjectCommand = input;
		return { input };
	}),
	DeleteObjectCommand: vi.fn().mockImplementation(function DeleteObjectCommand(input) {
		return { kind: "delete", input };
	}),
	ListObjectVersionsCommand: vi.fn().mockImplementation(function ListObjectVersionsCommand(input) {
		return { kind: "list", input };
	}),
	HeadObjectCommand: vi.fn().mockImplementation(function HeadObjectCommand(input) {
		return { kind: "head", input };
	}),
	ListBucketsCommand: vi.fn(),
	CopyObjectCommand: vi.fn().mockImplementation(function CopyObjectCommand(input) {
		return { kind: "copy", input };
	}),
	CreateMultipartUploadCommand: vi.fn(),
	UploadPartCommand: vi.fn(),
	CompleteMultipartUploadCommand: vi.fn(),
	AbortMultipartUploadCommand: vi.fn(),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
	getSignedUrl: mockState.getSignedUrl,
}));

const {
	copyPrivateObject,
	deleteExport,
	deletePrivateObject,
	deletePrivateObjectVersions,
	exportExists,
	getExportSize,
	getPresignedUrl,
	getPrivateObjectPresignedUrl,
	privateObjectExists,
	getStorageConfig,
	isExportS3Configured,
	isExportS3ConfiguredSync,
	readPrivateObject,
	testS3Connection,
	uploadExport,
	uploadPrivateObject,
	uploadPrivateObjectStream,
} = await import("./export-s3-client");

describe("export S3 client", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.env.S3_PRIVATE_BUCKET = "private-export-bucket";
		mockState.env.S3_PRIVATE_ACCESS_KEY_ID = "private-access-key";
		mockState.env.S3_PRIVATE_SECRET_ACCESS_KEY = "private-secret-key";
		mockState.env.S3_PRIVATE_ENDPOINT = "https://private-s3.example.com";
		mockState.env.S3_PRIVATE_REGION = "eu-central-1";
		mockState.env.S3_PRIVATE_FORCE_PATH_STYLE = "false";
		mockState.env.S3_PRIVATE_PRESIGNED_URL_TTL_SECONDS = "600";
		mockState.findFirst.mockResolvedValue(null);
		mockState.getOrgSecret.mockReset();
		mockState.getSignedUrl.mockResolvedValue("https://signed.example.com/export.zip");
		mockState.send.mockResolvedValue({});
		mockState.lastS3Config = undefined;
		mockState.lastGetObjectCommand = undefined;
		mockState.lastPutObjectCommand = undefined;
	});

	it("falls back to app-managed private S3 when an organization has no storage config", async () => {
		await expect(getStorageConfig("org_1")).resolves.toEqual({
			bucket: "private-export-bucket",
			accessKeyId: "private-access-key",
			secretAccessKey: "private-secret-key",
			region: "eu-central-1",
			endpoint: "https://private-s3.example.com",
			forcePathStyle: false,
		});

		await expect(isExportS3Configured("org_1")).resolves.toBe(true);
		expect(mockState.getOrgSecret).not.toHaveBeenCalled();
	});

	it("reports sync export S3 availability from private storage environment", () => {
		expect(isExportS3ConfiguredSync()).toBe(true);

		mockState.env.S3_PRIVATE_SECRET_ACCESS_KEY = "";

		expect(isExportS3ConfiguredSync()).toBe(false);
	});

	it("prefers organization-owned storage when it is configured", async () => {
		mockState.findFirst.mockResolvedValue({
			bucket: "org-bucket",
			region: "us-east-1",
			endpoint: "https://org-s3.example.com",
		});
		mockState.getOrgSecret
			.mockResolvedValueOnce("org-access-key")
			.mockResolvedValueOnce("org-secret-key");

		await expect(getStorageConfig("org_1")).resolves.toEqual({
			bucket: "org-bucket",
			accessKeyId: "org-access-key",
			secretAccessKey: "org-secret-key",
			region: "us-east-1",
			endpoint: "https://org-s3.example.com",
			forcePathStyle: true,
		});
	});

	it("uses short-lived private presigned URLs by default", async () => {
		await expect(getPresignedUrl("org_1", "audit-exports/org_1/export.zip")).resolves.toBe(
			"https://signed.example.com/export.zip",
		);

		expect(mockState.lastS3Config).toMatchObject({
			endpoint: "https://private-s3.example.com",
			region: "eu-central-1",
			forcePathStyle: false,
		});
		expect(mockState.lastGetObjectCommand).toEqual({
			Bucket: "private-export-bucket",
			Key: "audit-exports/org_1/export.zip",
		});
		expect(mockState.getSignedUrl).toHaveBeenCalledWith(expect.any(Object), expect.any(Object), {
			expiresIn: 600,
		});
	});

	it("uploads exports to the private fallback bucket", async () => {
		await uploadExport("org_1", "audit-exports/org_1/export.zip", "zip-data", "application/zip");

		expect(mockState.lastPutObjectCommand).toMatchObject({
			Bucket: "private-export-bucket",
			Key: "audit-exports/org_1/export.zip",
			Body: "zip-data",
			ContentType: "application/zip",
		});
		expect(mockState.send).toHaveBeenCalledTimes(1);
	});

	it("deletes every stored version of exactly one private object", async () => {
		const key = "travel-expenses/org_1/receipt.jpg.preview-192.webp";
		mockState.send.mockImplementation(async (command: { kind: string; input: object }) => {
			if (command.kind !== "list") return {};
			if (!("KeyMarker" in command.input)) {
				return {
					IsTruncated: true,
					NextKeyMarker: key,
					NextVersionIdMarker: "v2",
					Versions: [
						{ Key: key, VersionId: "v1" },
						{ Key: key, VersionId: "v2" },
					],
				};
			}
			return {
				IsTruncated: false,
				Versions: [{ Key: `${key}.other`, VersionId: "o1" }],
				DeleteMarkers: [{ Key: key, VersionId: "m1" }],
			};
		});

		await deletePrivateObjectVersions({ organizationId: "org_1", key, bucket: null });

		const deleted = mockState.send.mock.calls
			.map(([command]) => command)
			.filter((command) => command.kind === "delete")
			.map((command) => command.input);
		expect(deleted).toEqual([
			{ Bucket: "private-export-bucket", Key: key, VersionId: "v1" },
			{ Bucket: "private-export-bucket", Key: key, VersionId: "v2" },
			{ Bucket: "private-export-bucket", Key: key, VersionId: "m1" },
		]);
	});

	it("tells whether the recorded version of a private object still exists", async () => {
		const object = { organizationId: "org_1", key: "receipt.jpg", bucket: null, versionId: "v1" };
		mockState.send.mockResolvedValueOnce({});
		await expect(privateObjectExists(object)).resolves.toBe(true);
		expect(mockState.send.mock.calls[0]?.[0].input).toEqual({
			Bucket: "private-export-bucket",
			Key: "receipt.jpg",
			VersionId: "v1",
		});

		mockState.send.mockRejectedValueOnce(
			Object.assign(new Error("Not Found"), { name: "NotFound" }),
		);
		await expect(privateObjectExists(object)).resolves.toBe(false);

		// An unreachable store is not mistaken for a deleted object.
		mockState.send.mockRejectedValueOnce(new Error("connect ETIMEDOUT"));
		await expect(privateObjectExists(object)).rejects.toThrow("ETIMEDOUT");
	});

	it("destroys the per-tenant client after every storage call, even a failing one", async () => {
		const object = { organizationId: "org_1", key: "k", bucket: null, versionId: null };
		const calls: Array<[string, () => Promise<unknown>]> = [
			["uploadExport", () => uploadExport("org_1", "k", "data")],
			["uploadPrivateObject", () => uploadPrivateObject("org_1", "k", "data", "text/plain")],
			[
				"uploadPrivateObjectStream",
				() => uploadPrivateObjectStream("org_1", "k", new Blob(["data"]).stream(), "text/plain"),
			],
			[
				"copyPrivateObject",
				() =>
					copyPrivateObject({
						organizationId: "org_1",
						sourceKey: "a",
						sourceBucket: null,
						sourceVersionId: null,
						targetKey: "b",
					}),
			],
			["deletePrivateObject", () => deletePrivateObject(object)],
			["privateObjectExists", () => privateObjectExists(object)],
			["deletePrivateObjectVersions", () => deletePrivateObjectVersions(object)],
			["deleteExport", () => deleteExport("org_1", "k")],
			["exportExists", () => exportExists("org_1", "k")],
			["getExportSize", () => getExportSize("org_1", "k")],
			["getPresignedUrl", () => getPresignedUrl("org_1", "k")],
			[
				"getPrivateObjectPresignedUrl",
				() =>
					getPrivateObjectPresignedUrl({
						...object,
						fileName: "receipt.pdf",
						expiresInSeconds: 60,
					}),
			],
			["readPrivateObject", () => readPrivateObject(object)],
			[
				"testS3Connection",
				() =>
					testS3Connection({
						bucket: "b",
						accessKeyId: "a",
						secretAccessKey: "s",
						region: "eu-central-1",
					}),
			],
		];
		mockState.send.mockImplementation(async (command: { kind?: string }) =>
			command?.kind === "list"
				? { IsTruncated: false }
				: { Body: { transformToByteArray: async () => new Uint8Array([1]) }, VersionId: "v1" },
		);

		for (const [name, call] of calls) {
			mockState.destroy.mockClear();
			await call();
			expect(mockState.destroy, name).toHaveBeenCalledTimes(1);
		}

		mockState.send.mockRejectedValue(new Error("AccessDenied"));
		mockState.destroy.mockClear();
		await expect(uploadExport("org_1", "k", "data")).rejects.toThrow("AccessDenied");
		expect(mockState.destroy).toHaveBeenCalledTimes(1);
	});

	it("refuses to delete versions from a bucket other than the configured one", async () => {
		await expect(
			deletePrivateObjectVersions({ organizationId: "org_1", key: "k", bucket: "moved-bucket" }),
		).rejects.toThrow("Private storage bucket changed");
		expect(mockState.send).not.toHaveBeenCalled();
	});
});
