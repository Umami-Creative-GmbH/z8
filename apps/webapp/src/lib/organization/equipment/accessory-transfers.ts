import "server-only";
import { and, asc, eq } from "drizzle-orm";
import type { Temporal } from "temporal-polyfill";
import {
	equipmentAccessoryReceipt,
	equipmentAssignmentAccessory,
	equipmentCorrection,
} from "@/db/schema/equipment";
import { user } from "@/db/auth-schema";
import { dateFromInstant, instantFromDate } from "@/lib/datetime/temporal-core";
import { accessoryCorrectionField, type IssuedAccessoryLine } from "./accessory-handovers";
import type { EquipmentAccessory, EquipmentCondition } from "./contracts";
import { accessorySettlement, settlementViolation } from "./settlement";
import type { EquipmentTransaction } from "./setup";

type AccessoryRow = typeof equipmentAssignmentAccessory.$inferSelect;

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

// Accessories that came back with a corrected item receipt follow its date and condition
// in `prepareAccessoryAmendment`, which the transfer's receipt-leg correction runs.

type AmendedCount = { accessoryId: string; quantity: number };
type CorrectionValues = Record<string, string | number | boolean | null>;
const accessoryField = accessoryCorrectionField;

/**
 * Amends the accessory counts of a transfer's two legs (#2173) after both legs' own
 * corrections were written under `expectedRevision`s: the source's receipt counts and
 * the destination's handed-over counts. Each line stays within its settlement, the new
 * holder never holds more of an accessory than came back, and both correction records
 * gain the before and after counts. A refusal is returned before anything is written.
 */
export async function amendTransferAccessories(
	tx: EquipmentTransaction,
	organizationId: string,
	transfer: {
		receiptId: string;
		source: { id: string; returnRequired: boolean; correctionRevision: number };
		destination: {
			id: string;
			returnRequired: boolean;
			correctionRevision: number;
			/** The actor holds the destination: they may not lower what they owe. */
			own: boolean;
		};
		receipt: readonly AmendedCount[];
		issue: readonly AmendedCount[];
		evidence: {
			actualDate: string;
			condition: EquipmentCondition;
			notes: string | null;
			actorId: string;
			recordedAt: Temporal.Instant;
		};
	},
): Promise<
	| { ok: true }
	| {
			ok: false;
			reason: "not_found" | "excess_quantity" | "accessory_mismatch" | "self_exception";
	  }
> {
	const { source, destination } = transfer;
	const linesOf = (assignmentId: string) =>
		tx
			.select()
			.from(equipmentAssignmentAccessory)
			.where(
				and(
					eq(equipmentAssignmentAccessory.organizationId, organizationId),
					eq(equipmentAssignmentAccessory.assignmentId, assignmentId),
				),
			)
			.orderBy(asc(equipmentAssignmentAccessory.position));
	const sourceLines = await linesOf(source.id);
	const destinationLines = await linesOf(destination.id);
	const receipts = await tx
		.select()
		.from(equipmentAccessoryReceipt)
		.where(
			and(
				eq(equipmentAccessoryReceipt.organizationId, organizationId),
				eq(equipmentAccessoryReceipt.handoverId, transfer.receiptId),
			),
		);
	const handedBack = new Map(receipts.map((r) => [r.accessoryId, r]));

	const receiptChanges: { line: AccessoryRow; before: number; after: number }[] = [];
	for (const { accessoryId, quantity } of transfer.receipt) {
		const line = sourceLines.find((l) => l.id === accessoryId);
		if (!line) return { ok: false, reason: "not_found" };
		const before = handedBack.get(accessoryId)?.quantity ?? 0;
		if (before === quantity) continue;
		const settlement = accessorySettlement(
			{ ...line, receivedQuantity: line.receivedQuantity - before + quantity },
			source,
		);
		if (settlementViolation(settlement)) return { ok: false, reason: "excess_quantity" };
		receiptChanges.push({ line, before, after: quantity });
	}
	const issueChanges: { line: AccessoryRow; before: number; after: number }[] = [];
	for (const { accessoryId, quantity } of transfer.issue) {
		const line = destinationLines.find((l) => l.id === accessoryId);
		if (!line) return { ok: false, reason: "not_found" };
		if (line.quantity === quantity) continue;
		if (destination.own && quantity < line.quantity) return { ok: false, reason: "self_exception" };
		if (settlementViolation(accessorySettlement({ ...line, quantity }, destination)))
			return { ok: false, reason: "excess_quantity" };
		issueChanges.push({ line, before: line.quantity, after: quantity });
	}
	if (!receiptChanges.length && !issueChanges.length) return { ok: true };

	// The new holder never holds more of an accessory than came back with the receipt.
	const backByName = new Map<string, number>();
	for (const line of sourceLines) {
		const amended = receiptChanges.find((c) => c.line.id === line.id);
		backByName.set(
			line.name.toLowerCase(),
			amended ? amended.after : (handedBack.get(line.id)?.quantity ?? 0),
		);
	}
	for (const line of destinationLines) {
		const amended = issueChanges.find((c) => c.line.id === line.id);
		if ((amended ? amended.after : line.quantity) > (backByName.get(line.name.toLowerCase()) ?? 0))
			return { ok: false, reason: "accessory_mismatch" };
	}

	// Rows brought to zero are deleted: keep who recorded them and when for the snapshot.
	const removed = new Map<string, { recordedBy: string | null; recordedAt: string }>();
	for (const { line, after } of receiptChanges) {
		const row = handedBack.get(line.id);
		if (!row || after !== 0) continue;
		const [recorder] = row.actorId
			? await tx.select({ name: user.name }).from(user).where(eq(user.id, row.actorId))
			: [];
		removed.set(line.id, {
			recordedBy: recorder?.name ?? null,
			recordedAt: instantFromDate(row.recordedAt).toString(),
		});
	}

	for (const { line, before, after } of receiptChanges) {
		const row = handedBack.get(line.id);
		if (row && after === 0)
			await tx
				.delete(equipmentAccessoryReceipt)
				.where(
					and(
						eq(equipmentAccessoryReceipt.organizationId, organizationId),
						eq(equipmentAccessoryReceipt.id, row.id),
					),
				);
		else if (row)
			await tx
				.update(equipmentAccessoryReceipt)
				.set({ quantity: after })
				.where(
					and(
						eq(equipmentAccessoryReceipt.organizationId, organizationId),
						eq(equipmentAccessoryReceipt.id, row.id),
					),
				);
		else
			await tx.insert(equipmentAccessoryReceipt).values({
				organizationId,
				assignmentId: source.id,
				accessoryId: line.id,
				handoverId: transfer.receiptId,
				quantity: after,
				...transfer.evidence,
				recordedAt: dateFromInstant(transfer.evidence.recordedAt),
			});
		await tx
			.update(equipmentAssignmentAccessory)
			.set({ receivedQuantity: line.receivedQuantity - before + after })
			.where(
				and(
					eq(equipmentAssignmentAccessory.organizationId, organizationId),
					eq(equipmentAssignmentAccessory.id, line.id),
				),
			);
	}
	for (const { line, after } of issueChanges)
		await tx
			.update(equipmentAssignmentAccessory)
			.set({ quantity: after })
			.where(
				and(
					eq(equipmentAssignmentAccessory.organizationId, organizationId),
					eq(equipmentAssignmentAccessory.id, line.id),
				),
			);

	for (const [assignment, changes] of [
		[source, receiptChanges],
		[destination, issueChanges],
	] as const) {
		if (!changes.length) continue;
		const where = and(
			eq(equipmentCorrection.organizationId, organizationId),
			eq(equipmentCorrection.assignmentId, assignment.id),
			eq(equipmentCorrection.expectedRevision, assignment.correctionRevision),
		);
		const [correction] = await tx.select().from(equipmentCorrection).where(where);
		if (!correction) throw new Error("Missing transfer correction record");
		const before: CorrectionValues = { ...correction.before };
		const after: CorrectionValues = { ...correction.after };
		for (const change of changes) {
			before[accessoryField(change.line.name)] = change.before;
			after[accessoryField(change.line.name)] = change.after;
			// A removed hand-back keeps who recorded it and when, as for `correct_receipt` (#2171).
			const gone = removed.get(change.line.id);
			if (assignment === source && gone) {
				before[`${accessoryField(change.line.name)}:recordedBy`] = gone.recordedBy;
				before[`${accessoryField(change.line.name)}:recordedAt`] = gone.recordedAt;
			}
		}
		await tx.update(equipmentCorrection).set({ before, after }).where(where);
	}
	return { ok: true };
}
