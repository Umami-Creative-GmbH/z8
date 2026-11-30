import "server-only";
import type { db } from "@/db";
import { dateFromInstant, type Instant, systemClock } from "@/lib/datetime/temporal-core";
import { deletePrivateObjectVersions } from "./export-s3-client";

type Transaction = Parameters<Parameters<(typeof db)["transaction"]>[0]>[0];

/** One durable object identity in a photo upload ledger. */
export interface PhotoLedgerRow {
	id: string;
	organizationId: string;
	storageKey: string;
	storageBucket: string | null;
	attempts: number;
}

/**
 * Where one photo upload ledger lives (vehicle photos, equipment photos). `claim`
 * locks due pending or `cleanup_required` rows FOR UPDATE SKIP LOCKED.
 */
export interface PhotoLedger<Row extends PhotoLedgerRow> {
	claim(tx: Transaction, now: Instant): Promise<Row[]>;
	isAttached(tx: Transaction, row: Row): Promise<boolean>;
	mark(
		tx: Transaction,
		row: Row,
		patch:
			| { status: "attached" }
			| { status: "cleaned" }
			| { status: "cleanup_required"; attempts: number; nextAttemptAt: Instant },
	): Promise<void>;
	countOutstanding(): Promise<number>;
}

type LedgerPatch = Parameters<PhotoLedger<PhotoLedgerRow>["mark"]>[2];

/** The column values a ledger `mark` writes, identical in every photo ledger. */
export function ledgerPatchValues(patch: LedgerPatch) {
	if (patch.status === "cleanup_required")
		return {
			status: patch.status,
			attempts: patch.attempts,
			lastError: "Private photo storage cleanup failed",
			nextAttemptAt: dateFromInstant(patch.nextAttemptAt),
		};
	if (patch.status === "cleaned") return { status: patch.status, lastError: null };
	return { status: patch.status };
}

/**
 * Holding each intent's row lock through object deletion serializes cleanup with
 * attachment. No expiring worker lease can race a slow storage write. Failures
 * back off forever; tombstones keep upload identities permanently consumed.
 */
export async function runPhotoLedgerCleanup<Row extends PhotoLedgerRow>(
	database: typeof db,
	ledger: PhotoLedger<Row>,
) {
	const now = systemClock.nowInstant();
	const result = {
		success: true as const,
		claimed: 0,
		deleted: 0,
		released: 0,
		failed: 0,
		outstanding: 0,
	};
	await database.transaction(async (tx) => {
		const due = await ledger.claim(tx, now);
		result.claimed = due.length;
		for (const row of due) {
			if (await ledger.isAttached(tx, row)) {
				await ledger.mark(tx, row, { status: "attached" });
				result.released++;
				continue;
			}
			try {
				await deletePrivateObjectVersions({
					organizationId: row.organizationId,
					key: row.storageKey,
					bucket: row.storageBucket,
				});
				await ledger.mark(tx, row, { status: "cleaned" });
				result.deleted++;
			} catch {
				await ledger.mark(tx, row, {
					status: "cleanup_required",
					attempts: row.attempts + 1,
					nextAttemptAt: now.add({
						seconds: Math.min(43200, 60 * 2 ** Math.min(row.attempts, 10)),
					}),
				});
				result.failed++;
			}
		}
	});
	result.outstanding = await ledger.countOutstanding();
	return result;
}
