import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
	classifyDomainHost: vi.fn(),
	resolvePlatformOrganization: vi.fn(),
	coordinated: [] as Request[],
	handlers: {
		GET: vi.fn(() => Response.json({ method: "GET" })),
		POST: vi.fn(() => Response.json({ method: "POST" })),
		PUT: vi.fn(() => Response.json({ method: "PUT" })),
		PATCH: vi.fn(() => Response.json({ method: "PATCH" })),
		DELETE: vi.fn(() => Response.json({ method: "DELETE" })),
	},
}));

vi.mock("better-auth/next-js", () => ({
	toNextJsHandler: vi.fn(() => mockState.handlers),
}));

vi.mock("@/lib/auth", () => ({
	auth: {},
	handleAuthRequest: (
		request: Request,
		handle: (request: Request) => Promise<Response>,
	) => {
		mockState.coordinated.push(request);
		return handle(request);
	},
}));

vi.mock("@/lib/domain", () => ({
	classifyDomainHost: mockState.classifyDomainHost,
	resolvePlatformOrganization: mockState.resolvePlatformOrganization,
}));

const route = await import("./route");
const { rejectUnsupportedPlatformHost } = route;

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

describe("rejectUnsupportedPlatformHost", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.classifyDomainHost.mockImplementation((host: string | null) => {
			if (host === "missing.time.offdot.eu") {
				return {
					type: "platformOrganization",
					hostname: "missing.time.offdot.eu",
					label: "missing",
					rootDomain: "time.offdot.eu",
				};
			}

			if (host === "acme.time.offdot.eu") {
				return {
					type: "platformOrganization",
					hostname: "acme.time.offdot.eu",
					label: "acme",
					rootDomain: "time.offdot.eu",
				};
			}

			if (host === "time.offdot.eu") {
				return { type: "main", hostname: "time.offdot.eu" };
			}

			return null;
		});
	});

	it("rejects missing forwarded platform organizations before Better Auth", async () => {
		mockState.resolvePlatformOrganization.mockResolvedValue(null);

		const response = await rejectUnsupportedPlatformHost(
			new Request("https://time.offdot.eu/api/auth/session", {
				headers: {
					host: "time.offdot.eu",
					"x-forwarded-host": "missing.time.offdot.eu",
				},
			}),
		);

		expect(response?.status).toBe(404);
		await expect(response?.json()).resolves.toEqual({ error: "Not found" });
		expect(mockState.resolvePlatformOrganization).toHaveBeenCalledOnce();
		expect(mockState.resolvePlatformOrganization).toHaveBeenCalledWith(
			"missing",
		);
	});

	it("allows existing platform organizations", async () => {
		mockState.resolvePlatformOrganization.mockResolvedValue({ id: "org_123" });

		const response = await rejectUnsupportedPlatformHost(
			new Request("https://acme.time.offdot.eu/api/auth/session", {
				headers: { host: "acme.time.offdot.eu" },
			}),
		);

		expect(response).toBeNull();
		expect(mockState.resolvePlatformOrganization).toHaveBeenCalledOnce();
		expect(mockState.resolvePlatformOrganization).toHaveBeenCalledWith("acme");
	});

	it("does not duplicate organization lookups for matching forwarded and host headers", async () => {
		mockState.resolvePlatformOrganization.mockResolvedValue({ id: "org_123" });

		const response = await rejectUnsupportedPlatformHost(
			new Request("https://acme.time.offdot.eu/api/auth/session", {
				headers: {
					host: "acme.time.offdot.eu",
					"x-forwarded-host": "acme.time.offdot.eu",
				},
			}),
		);

		expect(response).toBeNull();
		expect(mockState.resolvePlatformOrganization).toHaveBeenCalledOnce();
	});

	it.each(methods)(
		"exports %s through the platform host check",
		async (method) => {
			const request = new Request("https://time.offdot.eu/api/auth/session", {
				method,
				headers: { host: "time.offdot.eu" },
			});

			const response = await route[method](request);

			expect(response.status).toBe(200);
			await expect(response.json()).resolves.toEqual({ method });
			expect(mockState.classifyDomainHost).toHaveBeenCalledWith(
				"time.offdot.eu",
			);
			expect(mockState.handlers[method]).toHaveBeenCalledOnce();
			expect(mockState.handlers[method]).toHaveBeenCalledWith(request);
			// Coordinated mutation paths are selected inside handleAuthRequest (#314).
			expect(mockState.coordinated.at(-1)).toBe(request);
		},
	);

	it.each(methods)(
		"rejects unsupported hosts for %s without invoking Better Auth",
		async (method) => {
			mockState.resolvePlatformOrganization.mockResolvedValue(null);
			const request = new Request(
				"https://missing.time.offdot.eu/api/auth/session",
				{
					method,
					headers: { host: "missing.time.offdot.eu" },
				},
			);

			const response = await route[method](request);

			expect(response.status).toBe(404);
			await expect(response.json()).resolves.toEqual({ error: "Not found" });
			expect(mockState.handlers[method]).not.toHaveBeenCalled();
		},
	);
});
