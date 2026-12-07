/**
 * #2209: what an audit trail stores and what reaches the external audit service, against a
 * disposable PostgreSQL database.
 */

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditAction } from "@/lib/audit-logger";
import { captureAuthTransactions } from "@/lib/auth/auth-transaction";
import { integrationAdminPool } from "@/test/integration-database";
import { type FixtureEmployee, statutoryFixture } from "@/test/statutory-fixtures";
import { recordingAuditSink, setExternalAuditSink } from "./external-sink";

const { db } = await import("@/db");
const { recordStandalone, withAuditTrail } = await import("./trail");

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

describe("audit trail (#2209)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2209-audit");
	const sink = recordingAuditSink();
	let restoreSink: () => void;
	let actor: FixtureEmployee;

	beforeEach(async () => {
		await fx.cleanup();
		actor = await fx.employee(await fx.organization("a"), "actor");
		sink.entries.length = 0;
		restoreSink = setExternalAuditSink(sink);
	});
	afterEach(() => restoreSink());
	afterAll(fx.cleanup);

	const entry = (targetId: string) => ({
		organizationId: actor.organizationId,
		action: AuditAction.KIOSK_REVOKED,
		actorUserId: actor.userId,
		targetType: "kiosk" as const,
		targetId,
	});
	const rename = (tx: Transaction) =>
		tx.execute(sql`update organization set name = 'Changed' where id = ${actor.organizationId}`);
	const forwarded = () => sink.entries.map((sent) => sent.targetId);
	const stored = async () =>
		(
			await admin.query<{ id: string; entity_id: string; organization_id: string }>(
				"select id, entity_id, organization_id from audit_log where performed_by = $1 order by entity_id",
				[actor.userId],
			)
		).rows;
	const organizationName = async () =>
		(await admin.query("select name from organization where id = $1", [actor.organizationId]))
			.rows[0].name;

	it("returns the stored rows' ids, each row with the caller's organization, and forwards after the commit", async () => {
		const ids = await withAuditTrail((audit) =>
			db.transaction(async (tx) => {
				const first = await audit.record(tx, entry("a"));
				const rest = await audit.recordBatch(tx, [entry("b"), entry("c")]);
				expect(forwarded()).toEqual([]);
				return [first, ...rest];
			}),
		);
		const { organizationId } = actor;
		expect(await stored()).toEqual([
			{ id: ids[0], entity_id: "a", organization_id: organizationId },
			{ id: ids[1], entity_id: "b", organization_id: organizationId },
			{ id: ids[2], entity_id: "c", organization_id: organizationId },
		]);
		expect(forwarded()).toEqual(["a", "b", "c"]);
	});

	it("rolls back with its change, and the change with a failed entry", async () => {
		await expect(
			withAuditTrail((audit) =>
				db.transaction(async (tx) => {
					await rename(tx);
					await audit.record(tx, entry("a"));
					throw new Error("refused");
				}),
			),
		).rejects.toThrow("refused");
		await expect(
			withAuditTrail((audit) =>
				db.transaction(async (tx) => {
					await rename(tx);
					await audit.record(tx, { ...entry("b"), actorUserId: "nobody" });
				}),
			),
		).rejects.toThrow();
		expect(await organizationName()).not.toBe("Changed");
		expect(await stored()).toEqual([]);
		expect(forwarded()).toEqual([]);
	});

	it("stores and forwards only the attempt that committed, also after a failed commit", async () => {
		// Deferred, so the first attempt fails at its COMMIT, after its body returned.
		await admin.query("create table t2209_parent (id int primary key)");
		await admin.query(
			"create table t2209_child (id int references t2209_parent deferrable initially deferred)",
		);
		try {
			let attempts = 0;
			await withAuditTrail(async (audit) => {
				const body = audit.attempt(async (tx: Transaction) => {
					attempts += 1;
					if (attempts === 1) await tx.execute(sql`insert into t2209_child values (1)`);
					await audit.record(tx, entry(`attempt-${attempts}`));
				});
				await db.transaction(body).catch(() => db.transaction(body));
			});
			expect(attempts).toBe(2);
			expect((await stored()).map((row) => row.entity_id)).toEqual(["attempt-2"]);
			expect(forwarded()).toEqual(["attempt-2"]);
		} finally {
			await admin.query("drop table t2209_child, t2209_parent");
		}
	});

	it("drops the entries of a savepoint the transaction survives", async () => {
		await withAuditTrail((audit) =>
			db.transaction(async (tx) => {
				await audit.record(tx, entry("kept"));
				await tx
					.transaction(
						audit.attempt(async (savepoint: Transaction) => {
							await audit.record(savepoint, entry("dropped"));
							throw new Error("survived");
						}),
					)
					.catch(() => undefined);
			}),
		);
		expect((await stored()).map((row) => row.entity_id)).toEqual(["kept"]);
		expect(forwarded()).toEqual(["kept"]);
	});

	/** An owner whose transaction runs a module that has a trail and a transaction of its own. */
	const nested = (fail: boolean) =>
		withAuditTrail((audit) =>
			db.transaction(async (tx) => {
				await audit.record(tx, entry("outer"));
				await withAuditTrail((inner) =>
					tx.transaction((savepoint) => inner.record(savepoint, entry("inner"))),
				);
				expect(forwarded()).toEqual([]);
				if (fail) throw new Error("outer rollback");
			}),
		);

	it("forwards an inner success only with the outermost commit", async () => {
		await expect(nested(true)).rejects.toThrow("outer rollback");
		expect(await stored()).toEqual([]);
		expect(forwarded()).toEqual([]);

		await nested(false);
		expect(forwarded()).toEqual(["outer", "inner"]);
	});

	it("waits for Better Auth's transaction when that is the outermost", async () => {
		const authDatabase = captureAuthTransactions(db);
		const mutation = (fail: boolean) =>
			authDatabase.transaction(async (tx: Transaction) => {
				await withAuditTrail((audit) => audit.record(tx, entry("auth")));
				expect(forwarded()).toEqual([]);
				if (fail) throw new Error("auth rollback");
			});
		await expect(mutation(true)).rejects.toThrow("auth rollback");
		expect(await stored()).toEqual([]);
		expect(forwarded()).toEqual([]);

		await mutation(false);
		expect(forwarded()).toEqual(["auth"]);
	});

	it("drops the entries of a failed Better Auth commit that the trail around it survives", async () => {
		const authDatabase = captureAuthTransactions(db);
		await admin.query("create table t2209_parent (id int primary key)");
		await admin.query(
			"create table t2209_child (id int references t2209_parent deferrable initially deferred)",
		);
		/** A trail around an auth transaction that fails at its COMMIT, or not. */
		const mutation = (name: string, fail: boolean) =>
			authDatabase.transaction(async (tx: Transaction) => {
				await withAuditTrail((audit) => audit.record(tx, entry(name)));
				if (fail) await tx.execute(sql`insert into t2209_child values (1)`);
			});
		try {
			await withAuditTrail(async (audit) => {
				await audit.record(db, entry("outer"));
				await mutation("failed", true).catch(() => undefined);
				await mutation("committed", false);
				expect(forwarded()).toEqual([]);
			});
		} finally {
			await admin.query("drop table t2209_child, t2209_parent");
		}
		expect((await stored()).map((row) => row.entity_id)).toEqual(["committed", "outer"]);
		expect(forwarded()).toEqual(["outer", "committed"]);
	});

	it("drops the entries of a failed trail inside a Better Auth transaction that commits", async () => {
		await captureAuthTransactions(db).transaction(async (tx: Transaction) => {
			await withAuditTrail(() =>
				tx.transaction(async (savepoint) => {
					await withAuditTrail((inner) => inner.record(savepoint, entry("inner")));
					throw new Error("survived");
				}),
			).catch(() => undefined);
		});
		expect(await stored()).toEqual([]);
		expect(forwarded()).toEqual([]);
	});

	it("never forwards an action declared never, such as severe disability and statutory context", async () => {
		await withAuditTrail((audit) =>
			db.transaction(async (tx) => {
				await audit.record(tx, {
					...entry("severe-disability"),
					action: AuditAction.SEVERE_DISABILITY_PERIOD_RECORDED,
					targetType: "severe_disability_period",
				});
				await audit.record(tx, {
					...entry("statutory-context"),
					action: AuditAction.STATUTORY_PROTECTION_RECORD_CREATED,
					targetType: "statutory_context",
				});
				// The entity type decides, also for an action that may be forwarded.
				for (const targetType of ["severe_disability_period", "statutory_context"] as const) {
					await audit.record(tx, { ...entry(`any-${targetType}`), targetType });
				}
			}),
		);
		expect(await stored()).toHaveLength(4);
		expect(forwarded()).toEqual([]);
	});

	it("stores and forwards a standalone entry, and raises its insert failure", async () => {
		const id = await recordStandalone(db, entry("alone"), { onFailure: "throw" });
		expect(await stored()).toMatchObject([{ id, entity_id: "alone" }]);
		expect(forwarded()).toEqual(["alone"]);

		await expect(
			recordStandalone(db, { ...entry("lost"), actorUserId: "nobody" }, { onFailure: "throw" }),
		).rejects.toThrow();
		expect(forwarded()).toEqual(["alone"]);
	});

	it("returns null for a reported standalone failure and forwards nothing", async () => {
		expect(
			await recordStandalone(
				db,
				{ ...entry("lost"), actorUserId: "nobody" },
				{ onFailure: "report" },
			),
		).toBeNull();
		expect(await stored()).toEqual([]);
		expect(forwarded()).toEqual([]);
	});
});
