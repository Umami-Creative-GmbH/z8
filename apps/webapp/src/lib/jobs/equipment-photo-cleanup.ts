import { and, asc, eq, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { equipmentPhoto as photo, equipmentPhotoUpload as upload } from "@/db/schema";
import { dateFromInstant } from "@/lib/datetime/temporal-core";
import { ledgerPatchValues, runPhotoLedgerCleanup } from "@/lib/storage/private-photo-cleanup";

/**
 * Delete equipment photo objects (#2104) of failed and abandoned uploads, of
 * removals whose immediate deletion failed, and of types and items whose
 * organization was deleted. It runs while equipment tracking is off: it only
 * deletes objects no photo row references.
 */
export async function runEquipmentPhotoCleanupJob() {
	return runPhotoLedgerCleanup(db, {
		claim: (tx, now) =>
			tx
				.select()
				.from(upload)
				.where(
					and(
						or(eq(upload.status, "pending"), eq(upload.status, "cleanup_required")),
						lte(upload.nextAttemptAt, dateFromInstant(now)),
					),
				)
				.orderBy(asc(upload.nextAttemptAt))
				.limit(100)
				.for("update", { skipLocked: true }),
		isAttached: async (tx, row) => {
			const [attached] = await tx
				.select({ id: photo.id })
				.from(photo)
				.where(
					and(eq(photo.organizationId, row.organizationId), eq(photo.storageKey, row.storageKey)),
				);
			return !!attached;
		},
		mark: async (tx, row, patch) => {
			await tx.update(upload).set(ledgerPatchValues(patch)).where(eq(upload.id, row.id));
		},
		countOutstanding: async () => {
			const [row] = await db
				.select({ count: sql<number>`count(*)::int` })
				.from(upload)
				.where(eq(upload.status, "cleanup_required"));
			return row.count;
		},
	});
}
