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
