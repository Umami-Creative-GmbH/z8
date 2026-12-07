import { inspect } from "node:util";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ info: logged, warn: logged, error: logged }),
}));

const { AuditAction } = await import("@/lib/audit-logger");
const { httpAuditSink, recordingAuditSink, setExternalAuditSink } = await import("./external-sink");
const { recordStandalone, withAuditTrail } = await import("./trail");

const SECRET = "payload-secret";
const record = {
	organizationId: "org-1",
	action: AuditAction.KIOSK_REVOKED,
	actorUserId: "user-admin",
	targetType: "kiosk" as const,
	targetId: "kiosk-1",
	changes: { note: SECRET },
};
const client = (values: () => Promise<unknown>) => ({ insert: () => ({ values }) });
const stores = client(async () => undefined);
/**
 * The database pool logs a failed query with PostgreSQL's detail, except inside a transaction, so a
 * standalone insert may only run in one.
 */
const database = (tx: ReturnType<typeof client>) => ({
	transaction: (run: (inner: typeof tx) => Promise<void>) => run(tx),
});

describe("audit trail failures (#2209)", () => {
	beforeEach(() => logged.mockReset());

	it("reports a failed standalone insert with its action and organization only", async () => {
		const sink = recordingAuditSink();
		const restore = setExternalAuditSink(sink);
		const failing = client(async () => {
			throw new Error(`Failed query with params ${SECRET}`);
		});
		try {
			expect(await recordStandalone(database(failing), record, { onFailure: "report" })).toBeNull();
		} finally {
			restore();
		}
		expect(logged.mock.calls).toEqual([
			[{ action: "kiosk.revoked", organizationId: "org-1" }, "Could not store an audit entry"],
		]);
		expect(sink.entries).toEqual([]);
	});

	it("raises a failed insert without the entry, keeping what a retry reads (#2211)", async () => {
		const failing = client(async () => {
			throw new DrizzleQueryError(
				"insert into audit_log",
				[SECRET],
				Object.assign(new Error(`Failing row contains (${SECRET})`), {
					code: "40001",
					constraint: "audit_fk",
					detail: SECRET,
				}),
			);
		});
		for (const write of [
			() => withAuditTrail((audit) => audit.record(failing, record)),
			() => recordStandalone(database(failing), record, { onFailure: "throw" }),
		]) {
			const error: unknown = await write().catch((caught) => caught);
			expect(error).toMatchObject({
				message: "Could not store an audit entry",
				code: "40001",
				constraint: "audit_fk",
			});
			expect(inspect(error, { depth: null, showHidden: true })).not.toContain(SECRET);
		}
	});
	it("stores a standalone entry in a transaction of its own", async () => {
		const values = vi.fn(async () => undefined);
		const id = await recordStandalone(database(client(values)), record, { onFailure: "throw" });
		expect(values).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id }));
	});

	it("raises a forbidden standalone entry instead of reporting it", async () => {
		const forbidden = {
			...record,
			action: AuditAction.STATUTORY_PROTECTION_RECORD_CREATED,
			targetType: "statutory_context" as const,
			employeeId: "employee-1",
		};
		await expect(
			recordStandalone(database(stores), forbidden, { onFailure: "report" }),
		).rejects.toThrow("must not name the employee");
	});

	it.each([
		["rejects", () => Promise.reject(new Error(SECRET))],
		[
			"throws",
			() => {
				throw new Error(SECRET);
			},
		],
		["never answers", () => new Promise<void>(() => {})],
	])("completes the committed change when the sink %s", async (_case, send) => {
		const restore = setExternalAuditSink({ send });
		try {
			await expect(
				withAuditTrail(async (audit) => {
					await audit.record(stores, record);
					return "committed";
				}),
			).resolves.toBe("committed");
			await new Promise((resolve) => setImmediate(resolve));
		} finally {
			restore();
		}
		expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
	});
});

describe("HTTP audit sink (#2209)", () => {
	beforeEach(() => logged.mockReset());

	const entry = {
		action: AuditAction.KIOSK_REVOKED,
		actorId: "user-admin",
		organizationId: "org-1",
		targetType: "kiosk" as const,
		targetId: "kiosk-1",
		changes: { note: SECRET },
		timestamp: new Date("2026-12-07T00:00:00.000Z"),
	};
	const send = (
		service: "datadog" | "splunk" | "webhook" | "none",
		answer: () => Promise<Response>,
	) => {
		const request = vi.fn(answer);
		const sink = httpAuditSink(
			() => ({ service, endpoint: "https://audit.test", apiKey: "key" }),
			request as unknown as typeof fetch,
		);
		return sink.send(entry).then(() => request.mock.calls as unknown as [string, RequestInit][]);
	};
	const ok = async () => new Response(null, { status: 202 });

	it.each([
		["datadog", { "DD-API-KEY": "key" }],
		["splunk", { Authorization: "Splunk key" }],
		["webhook", {}],
	] as const)("posts the entry to %s", async (service, headers) => {
		const [[url, init] = ["", {}]] = await send(service, ok);
		expect(url).toBe("https://audit.test");
		expect(init.headers).toEqual({ "Content-Type": "application/json", ...headers });
		expect(JSON.parse(String(init.body))).toMatchObject({
			timestamp: "2026-12-07T00:00:00.000Z",
			action: "kiosk.revoked",
			actor: { userId: "user-admin" },
			target: { type: "kiosk", id: "kiosk-1" },
			organizationId: "org-1",
			changes: { note: SECRET },
		});
		expect(logged).not.toHaveBeenCalled();
	});

	it("sends nothing without a service", async () => {
		expect(await send("none", ok)).toEqual([]);
	});

	it("logs a refused entry with its status and action only", async () => {
		await send("webhook", async () => new Response(SECRET, { status: 503 }));
		expect(logged.mock.calls).toEqual([
			[{ action: "kiosk.revoked", status: 503 }, "Failed to send audit log to external service"],
		]);
	});

	it("logs an unreachable service without the error", async () => {
		await send("webhook", () => Promise.reject(new Error(SECRET)));
		expect(logged.mock.calls).toEqual([
			[{ action: "kiosk.revoked", status: null }, "Failed to send audit log to external service"],
		]);
	});
});
