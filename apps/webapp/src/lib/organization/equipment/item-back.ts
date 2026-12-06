import "server-only";
import { and, eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { equipmentException, equipmentHandover } from "@/db/schema/equipment";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { effectiveException, effectiveHandover } from "./corrections";
import { organizationDay } from "./organization-day";
import {
	assignmentSettlement,
	outstandingQuantity,
	type ReturnSettlement,
	type StoredSettlement,
} from "./settlement";
import type { EquipmentTransaction } from "./setup";

/**
 * Accessories wait for their item (#2192). The item is back for its accessories once it is
 * no longer an outstanding return: received, or closed as lost or return waived. The receive
 * command's gate and the read side's `canReceive` flags both decide through `itemIsBack`, so
 * they cannot disagree.
 *
 * This is a module of its own rather than part of `accessory-handovers.ts` because the dated
 * bound reads effective revisions from `corrections.ts`, which itself imports
 * `accessory-handovers.ts`.
 */
export function itemIsBack(settlement: ReturnSettlement): boolean {
	return outstandingQuantity(settlement) === 0;
}

/**
 * Whether an assignment's item is back for its accessories and, if so, since which day.
 * `backSince` is the earliest day a standalone accessory receipt or recovery may carry: the
 * day the item stopped being outstanding, the latest of its receipt dates and the
 * organization days of its closure decisions. A recovery of a lost or waived item doesn't
 * count: the closure already ended the outstanding return, so entering the recovery first
 * doesn't move the bound.
 */
export async function itemBackForAccessories(
	tx: EquipmentTransaction,
	organizationId: string,
	assignment: StoredSettlement & { id: string },
	timezone: string,
): Promise<{ back: false } | { back: true; backSince: Temporal.PlainDate | null }> {
	if (!itemIsBack(assignmentSettlement(assignment))) return { back: false };
	const [handovers, exceptions] = await Promise.all([
		tx
			.select()
			.from(equipmentHandover)
			.where(
				and(
					eq(equipmentHandover.organizationId, organizationId),
					eq(equipmentHandover.assignmentId, assignment.id),
					eq(equipmentHandover.kind, "receipt"),
				),
			),
		tx
			.select()
			.from(equipmentException)
			.where(
				and(
					eq(equipmentException.organizationId, organizationId),
					eq(equipmentException.assignmentId, assignment.id),
				),
			),
	]);
	const days = [
		// A recovery of the item doesn't end its outstanding return; its closure already did.
		...handovers
			.filter((h) => h.exceptionId === null)
			.map(effectiveHandover)
			.flatMap((h) => (h.quantity > 0 && h.actualDate ? [parsePlainDate(h.actualDate)] : [])),
		...exceptions
			.map(effectiveException)
			.filter((e) => e.quantity > 0)
			.map((e) => organizationDay(e.recordedAt, timezone)),
	];
	const backSince = days.reduce<Temporal.PlainDate | null>(
		(latest, day) => (!latest || Temporal.PlainDate.compare(day, latest) > 0 ? day : latest),
		null,
	);
	return { back: true, backSince };
}
