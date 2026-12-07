import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { equipmentAccessoryReceipt, equipmentAssignmentAccessory } from "@/db/schema/equipment";
import type { IssuedAccessoryLine } from "./accessory-handovers";
import type { EquipmentAccessory } from "./contracts";
import type { EquipmentTransaction } from "./setup";

/**
 * Equipment accessories on transfers (#2173, ADR 0016). The receipt leg records what the
 * first employee handed back; the issue leg passes on at most that, line by line.
 */

/** The accessories handed back with one receipt handover, in the source's list order. */
export async function handedBackAccessories(
	tx: EquipmentTransaction,
	organizationId: string,
	receiptId: string,
): Promise<IssuedAccessoryLine[]> {
	return tx
		.select({
			position: equipmentAssignmentAccessory.position,
			name: equipmentAssignmentAccessory.name,
			quantity: equipmentAccessoryReceipt.quantity,
		})
		.from(equipmentAccessoryReceipt)
		.innerJoin(
			equipmentAssignmentAccessory,
			and(
				eq(equipmentAssignmentAccessory.organizationId, equipmentAccessoryReceipt.organizationId),
				eq(equipmentAssignmentAccessory.id, equipmentAccessoryReceipt.accessoryId),
			),
		)
		.where(
			and(
				eq(equipmentAccessoryReceipt.organizationId, organizationId),
				eq(equipmentAccessoryReceipt.handoverId, receiptId),
			),
		)
		.orderBy(asc(equipmentAssignmentAccessory.position));
}

/**
 * The accessories the new holder receives: all that were handed back, or the requested
 * names (ignoring case), each at most its handed-back count. Anything else is a mismatch.
 */
export function passedOnAccessories(
	handedBack: readonly IssuedAccessoryLine[],
	requested?: readonly EquipmentAccessory[],
): { ok: true; lines: IssuedAccessoryLine[] } | { ok: false; reason: "accessory_mismatch" } {
	if (!requested) return { ok: true, lines: [...handedBack] };
	const available = new Map(handedBack.map((line) => [line.name.toLowerCase(), line]));
	const lines: IssuedAccessoryLine[] = [];
	for (const { name, quantity } of requested) {
		const line = available.get(name.toLowerCase());
		if (!line || quantity > line.quantity) return { ok: false, reason: "accessory_mismatch" };
		lines.push({ ...line, quantity });
	}
	return { ok: true, lines: lines.sort((a, b) => a.position - b.position) };
}

/**
 * Whether a corrected transfer's new holder has more of an accessory than came back with
 * its receipt (#2249), read from both legs as written: the same rule as `passedOnAccessories`.
 */
export async function transferAccessoryMismatch(
	tx: EquipmentTransaction,
	organizationId: string,
	transfer: { receiptId: string; destinationId: string },
): Promise<boolean> {
	const passedOn = await tx
		.select({
			name: equipmentAssignmentAccessory.name,
			quantity: equipmentAssignmentAccessory.quantity,
		})
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				eq(equipmentAssignmentAccessory.assignmentId, transfer.destinationId),
			),
		);
	// A line corrected to zero holds nothing, whether or not anything came back for it.
	const held = passedOn.filter((line) => line.quantity > 0);
	if (held.length === 0) return false;
	const handedBack = await handedBackAccessories(tx, organizationId, transfer.receiptId);
	return !passedOnAccessories(handedBack, held).ok;
}
