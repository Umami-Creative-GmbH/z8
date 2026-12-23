import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
	getSession: vi.fn(),
	updateOrganization: vi.fn(),
	memberFindFirst: vi.fn(),
	s3Send: vi.fn(),
	getCommand: vi.fn(),
	putCommand: vi.fn(),
	deleteCommand: vi.fn(),
	ssoAllowed: vi.fn(async () => true),
}));
vi.mock("@/lib/organization-mfa/organization-access", () => ({
	canAccessOrganization: mockState.ssoAllowed,
}));

vi.mock("next/headers", () => ({
	headers: vi.fn(() => Promise.resolve(new Headers())),
}));

vi.mock("next/server", () => ({
	connection: vi.fn(),
	NextResponse: {
		json: (body: unknown, init?: ResponseInit) => Response.json(body, init),
	},
}));

vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: mockState.getSession,
			updateOrganization: mockState.updateOrganization,
		},
	},
}));

vi.mock("@/env", () => ({
	env: {
		IMAGE_MAX_UPLOAD_SIZE_BYTES: "1024",
	},
}));

vi.mock("@/db/auth-schema", () => ({
	member: {
		userId: "member.userId",
		organizationId: "member.organizationId",
	},
	organization: {
		id: "organization.id",
		logo: "organization.logo",
	},
}));

vi.mock("@/db", () => ({
	db: {
		query: {
			member: { findFirst: mockState.memberFindFirst },
		},
	},
}));

vi.mock("drizzle-orm", () => ({
	and: (...conditions: unknown[]) => ({ type: "and", conditions }),
	eq: (left: unknown, right: unknown) => ({ type: "eq", left, right }),
}));

vi.mock("@aws-sdk/client-s3", () => ({
	GetObjectCommand: vi.fn().mockImplementation(
		class {
			readonly input: unknown;
			readonly type = "get";

			constructor(input: unknown) {
				this.input = input;
				mockState.getCommand(input);
			}
		},
	),
	PutObjectCommand: vi.fn().mockImplementation(
		class {
			readonly input: unknown;
			readonly type = "put";

			constructor(input: unknown) {
				this.input = input;
				mockState.putCommand(input);
			}
		},
	),
	DeleteObjectCommand: vi.fn().mockImplementation(
		class {
			readonly input: unknown;
			readonly type = "delete";

			constructor(input: unknown) {
				this.input = input;
				mockState.deleteCommand(input);
			}
		},
	),
}));

vi.mock("@/lib/storage/s3-client", () => ({
	S3_PUBLIC_BUCKET: "public-bucket",
	getPublicUrl: (key: string) => `https://cdn.example.com/${key}`,
	s3Client: { send: mockState.s3Send },
}));

vi.mock("@/lib/upload/tus-ownership", () => ({
	sanitizeTusFileKey: vi.fn(() => ".tmp/tus/dXNlcl8x-upload"),
}));

vi.mock("@/lib/storage/avatar-storage", () => ({
	createAvatarStorageKey: vi.fn(() => "avatars/user_1/avatar.webp"),
	createOrganizationLogoStorageKey: vi.fn(() => "org-logos/org_1/logo-id.webp"),
}));

vi.mock("file-type", () => ({
	fileTypeFromBuffer: vi.fn(() =>
		Promise.resolve({ ext: "png", mime: "image/png" }),
	),
}));

vi.mock("sharp", () => ({
	default: vi.fn(() => ({
		resize: vi.fn().mockReturnThis(),
		webp: vi.fn().mockReturnThis(),
		toBuffer: vi.fn(() => Promise.resolve(Buffer.from([1, 2, 3]))),
	})),
}));

const { POST } = await import("./route");
const { isUploadedBrandingImageUrl } = await import("@/lib/storage/branding-image");

describe("image upload processing", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.getSession.mockResolvedValue({ user: { id: "user_1" } });
		mockState.memberFindFirst.mockResolvedValue({ role: "owner" });
		mockState.s3Send.mockImplementation((command) => {
			if (command.type === "get") {
				return Promise.resolve({
					ContentLength: 4,
					Body: {
						transformToByteArray: () =>
							Promise.resolve(new Uint8Array([1, 2, 3, 4])),
					},
				});
			}

			return Promise.resolve({});
		});
		mockState.updateOrganization.mockResolvedValue({});
	});

	it("authorizes organization logo processing from the scoped member record", async () => {
		const response = await POST({
			json: () =>
				Promise.resolve({
					tusFileKey: ".tmp/tus/dXNlcl8x-upload",
					uploadType: "org-logo",
					organizationId: "org_1",
				}),
		} as never);

		expect(response.status).toBe(200);
		expect(mockState.memberFindFirst).toHaveBeenCalled();
		expect(mockState.updateOrganization).toHaveBeenCalledWith({
			headers: expect.any(Headers),
			body: {
				organizationId: "org_1",
				data: {
					logo: expect.stringMatching(
						/^https:\/\/cdn\.example\.com\/org-logos\/org_1\/[A-Za-z0-9_-]+\.webp$/,
					),
				},
			},
		});
	});

	it.each(["branding-logo", "branding-background"] as const)(
		"returns an address for a %s that the branding settings accept",
		async (uploadType) => {
			const response = await POST({
				json: async () => ({ tusFileKey: "upload", uploadType, organizationId: "org_1" }),
			} as never);

			expect(response.status).toBe(200);
			const { url } = await response.json();
			expect(isUploadedBrandingImageUrl(url, uploadType, "org_1")).toBe(true);
		},
	);

	it("blocks branding uploads for a nonactive SSO org before S3 or organization writes", async () => {
		mockState.ssoAllowed.mockResolvedValueOnce(false);
		const response = await POST({
			json: async () => ({
				tusFileKey: "upload",
				uploadType: "branding-logo",
				organizationId: "locked",
			}),
		} as never);
		expect(response.status).toBe(403);
		expect(mockState.s3Send).not.toHaveBeenCalled();
		expect(mockState.updateOrganization).not.toHaveBeenCalled();
	});

	it("keeps the completed TUS object available for duplicate processing callbacks", async () => {
		const response = await POST({
			json: () =>
				Promise.resolve({
					tusFileKey: ".tmp/tus/dXNlcl8x-upload",
					uploadType: "org-logo",
					organizationId: "org_1",
				}),
		} as never);

		expect(response.status).toBe(200);
		expect(mockState.deleteCommand).not.toHaveBeenCalled();
	});

	it("rejects image uploads whose metadata exceeds the configured limit", async () => {
		mockState.s3Send.mockResolvedValueOnce({ ContentLength: 1025 });

		const response = await POST({
			json: () =>
				Promise.resolve({
					tusFileKey: ".tmp/tus/dXNlcl8x-upload",
					uploadType: "avatar",
				}),
		} as never);

		expect(response.status).toBe(413);
		await expect(response.json()).resolves.toEqual({
			error: "File too large. Maximum size is 1KB",
		});
	});

	it("rejects image uploads whose downloaded buffer exceeds the configured limit", async () => {
		mockState.s3Send.mockResolvedValueOnce({
			ContentLength: 1024,
			Body: {
				transformToByteArray: () => Promise.resolve(new Uint8Array(1025)),
			},
		});

		const response = await POST({
			json: () =>
				Promise.resolve({
					tusFileKey: ".tmp/tus/dXNlcl8x-upload",
					uploadType: "avatar",
				}),
		} as never);

		expect(response.status).toBe(413);
		await expect(response.json()).resolves.toEqual({
			error: "File too large. Maximum size is 1KB",
		});
	});

	it("processes an image whose downloaded buffer equals the configured limit", async () => {
		mockState.s3Send.mockResolvedValueOnce({
			ContentLength: 1024,
			Body: {
				transformToByteArray: () => Promise.resolve(new Uint8Array(1024)),
			},
		});

		const response = await POST({
			json: () =>
				Promise.resolve({
					tusFileKey: ".tmp/tus/dXNlcl8x-upload",
					uploadType: "avatar",
				}),
		} as never);

		expect(response.status).toBe(200);
		expect(mockState.putCommand).toHaveBeenCalled();
	});

	it("returns a generic error without leaking internal storage details", async () => {
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		mockState.s3Send.mockRejectedValueOnce(
			new Error("S3 provider failed with secret access-key internal-bucket"),
		);

		const response = await POST({
			json: () =>
				Promise.resolve({
					tusFileKey: ".tmp/tus/dXNlcl8x-upload",
					uploadType: "avatar",
				}),
		} as never);

		expect(response.status).toBe(500);
		await expect(response.json()).resolves.toEqual({
			error: "Processing failed",
		});
		expect(consoleError).toHaveBeenCalledWith(
			"Process upload error:",
			expect.objectContaining({
				message: "S3 provider failed with secret access-key internal-bucket",
			}),
		);

		consoleError.mockRestore();
	});
});
