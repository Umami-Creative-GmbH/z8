import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	loadFinanceActor: vi.fn(),
	loadFile: vi.fn(),
	readObject: vi.fn(),
	insertAudit: vi.fn(async (_row: Record<string, unknown>) => {}),
}));

vi.mock("next/server", async (original) => ({
	...(await original<typeof import("next/server")>()),
	connection: async () => {},
}));
vi.mock("@/db", () => {
	const tx = { insert: () => ({ values: mocks.insertAudit }) };
	return { db: { transaction: (run: (inner: typeof tx) => Promise<void>) => run(tx) } };
});
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/storage/export-s3-client", () => ({ readPrivateObject: mocks.readObject }));
vi.mock("@/lib/travel-expenses/export-store", () => ({
	loadCompletedTravelExpenseExportFile: mocks.loadFile,
}));
vi.mock("@/lib/travel-expenses/finance-access", () => ({
	loadFinanceActor: mocks.loadFinanceActor,
}));

import { GET } from "./route";

const batchId = "6f9a3c1e-2b4d-4e8f-9a1b-3c5d7e9f1a2b";
const zip = Buffer.from("PK zip bytes");

function download() {
	return GET(
		new Request(
			`http://localhost/api/travel-expenses/exports/${batchId}`,
		) as unknown as NextRequest,
		{ params: Promise.resolve({ batchId }) },
	);
}

const ALL = { kind: "all" } as const;
const BERLIN = { kind: "specific", teamIds: ["team-berlin"], employeeIds: [] } as const;

function actor(access: { canRead: boolean; canExport: boolean }, scope: object = ALL) {
	return {
		organizationId: "org-1",
		employeeId: "employee-1",
		userId: "user-1",
		canSettle: false,
		...access,
		scopes: {
			read: access.canRead ? scope : null,
			settle: null,
			export: access.canExport ? scope : null,
		},
	};
}

describe("travel expense export download route (#613)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.loadFile.mockResolvedValue({
			fileName: "export.zip",
			bucket: "bucket",
			key: "travel-expense-exports/org-1/batch/attempt-1/export.zip",
			versionId: null,
			sizeBytes: zip.byteLength,
			checksumSha256: createHash("sha256").update(zip).digest("hex"),
			revisionCount: 1,
		});
		mocks.readObject.mockResolvedValue(zip);
	});

	it("refuses the export permission without finance read: the ZIP holds org-wide receipts", async () => {
		mocks.loadFinanceActor.mockResolvedValue(actor({ canRead: false, canExport: true }));
		expect((await download()).status).toBe(404);
		expect(mocks.loadFile).not.toHaveBeenCalled();
		expect(mocks.readObject).not.toHaveBeenCalled();
	});

	it("refuses finance read without the export permission", async () => {
		mocks.loadFinanceActor.mockResolvedValue(actor({ canRead: true, canExport: false }));
		expect((await download()).status).toBe(404);
		expect(mocks.loadFile).not.toHaveBeenCalled();
	});

	it("streams the verified file with export and finance read, scoped to the active organization", async () => {
		mocks.loadFinanceActor.mockResolvedValue(actor({ canRead: true, canExport: true }));
		const response = await download();
		expect(response.status).toBe(200);
		expect(Buffer.from(await response.arrayBuffer()).equals(zip)).toBe(true);
		expect(mocks.loadFile).toHaveBeenCalledWith(expect.anything(), {
			organizationId: "org-1",
			batchId,
			viewer: { employeeId: "employee-1", scope: ALL },
		});
		expect(mocks.insertAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				action: "travel_expense.export_downloaded",
				organizationId: "org-1",
				entityType: "travel_expense_export",
				entityId: batchId,
				performedBy: "user-1",
				employeeId: null,
			}),
		);
	});

	it("loads only a batch an expense officer sees, with their export scope (#747)", async () => {
		mocks.loadFinanceActor.mockResolvedValue(actor({ canRead: true, canExport: true }, BERLIN));
		mocks.loadFile.mockResolvedValue(null);
		expect((await download()).status).toBe(404);
		expect(mocks.loadFile).toHaveBeenCalledWith(expect.anything(), {
			organizationId: "org-1",
			batchId,
			viewer: { employeeId: "employee-1", scope: BERLIN },
		});
		expect(mocks.readObject).not.toHaveBeenCalled();
	});

	it("answers 401 without a signed-in employee", async () => {
		mocks.loadFinanceActor.mockResolvedValue(null);
		expect((await download()).status).toBe(401);
	});
});
