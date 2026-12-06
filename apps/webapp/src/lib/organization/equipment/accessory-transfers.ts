import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Temporal } from "temporal-polyfill";
import {
	equipmentAccessoryException,
	equipmentAccessoryReceipt,
	equipmentAssignmentAccessory,
	equipmentCorrection,
} from "@/db/schema/equipment";
import { dateFromInstant } from "@/lib/datetime/temporal-core";
import {
	accessorySnapshotKey,
	type IssuedAccessoryLine,
	removedReceiptEvidence,
	withAccessorySnapshots,
} from "./accessory-handovers";
import type {
	EquipmentAccessory,
	EquipmentCondition,
	EquipmentCorrectionAccessory,
} from "./contracts";
import {
	accessorySettlement,
	accessorySettlementColumns,
	type ReturnSettlement,
	settle,
	settlementViolation,
} from "./settlement";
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
type AccessoryChange = { line: AccessoryRow; before: number; after: number };
/** A source line's hand-back change, with the line's settlement replayed through `settle`. */
type ReceiptChange = AccessoryChange & { settled: ReturnSettlement };

/**
 * Amends the accessory counts of a transfer's two legs (#2173) after both legs' own
 * corrections were written under `expectedRevision`s: the source's receipt counts and
 * the destination's handed-over counts. A changed source line's counters replay through
 * `settle` from its receipts and decisions (#2193). Each line stays within its settlement, the new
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
	// A date- or condition-only correction amends no accessory: nothing to load or replay.
	if (!transfer.receipt.length && !transfer.issue.length) return { ok: true };
	const { source, destination } = transfer;
	const lines = await tx
		.select()
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				inArray(equipmentAssignmentAccessory.assignmentId, [source.id, destination.id]),
			),
		)
		.orderBy(asc(equipmentAssignmentAccessory.position));
	const linesByAssignment = (assignmentId: string) =>
		new Map(
			lines.filter((line) => line.assignmentId === assignmentId).map((line) => [line.id, line]),
		);
	const sourceLines = linesByAssignment(source.id);
	const destinationLines = linesByAssignment(destination.id);
	// Every receipt and decision of the source's lines: a changed line's settlement replays
	// from them, as for `correct_receipt` and `correct_accessory_receipt` (#2193).
	const sourceReceipts = await tx
		.select()
		.from(equipmentAccessoryReceipt)
		.where(
			and(
				eq(equipmentAccessoryReceipt.organizationId, organizationId),
				eq(equipmentAccessoryReceipt.assignmentId, source.id),
			),
		);
	const sourceDecisions = await tx
		.select()
		.from(equipmentAccessoryException)
		.where(
			and(
				eq(equipmentAccessoryException.organizationId, organizationId),
				eq(equipmentAccessoryException.assignmentId, source.id),
			),
		);
	const handedBack = new Map(
		sourceReceipts
			.filter((r) => r.handoverId === transfer.receiptId)
			.map((r) => [r.accessoryId, r]),
	);

	const receiptChanges = new Map<string, ReceiptChange>();
	for (const { accessoryId, quantity } of transfer.receipt) {
		const line = sourceLines.get(accessoryId);
		if (!line) return { ok: false, reason: "not_found" };
		const row = handedBack.get(accessoryId);
		const before = row?.quantity ?? 0;
		if (before === quantity) continue;
		// The line's other receipts as they are, this hand-back at its corrected count.
		const receipts = sourceReceipts.filter((r) => r.accessoryId === accessoryId && r !== row);
		const settled = settle(
			{ quantity: line.quantity, returnRequired: source.returnRequired },
			[...receipts, row ? { ...row, quantity } : { quantity, exceptionId: null }],
			sourceDecisions.filter((d) => d.accessoryId === accessoryId),
		);
		if (!settled.ok) return { ok: false, reason: "excess_quantity" };
		receiptChanges.set(accessoryId, { line, before, after: quantity, settled: settled.settlement });
	}
	const issueChanges = new Map<string, AccessoryChange>();
	for (const { accessoryId, quantity } of transfer.issue) {
		const line = destinationLines.get(accessoryId);
		if (!line) return { ok: false, reason: "not_found" };
		if (line.quantity === quantity) continue;
		if (destination.own && quantity < line.quantity) return { ok: false, reason: "self_exception" };
		if (settlementViolation(accessorySettlement({ ...line, quantity }, destination)))
			return { ok: false, reason: "excess_quantity" };
		issueChanges.set(accessoryId, { line, before: line.quantity, after: quantity });
	}
	if (!receiptChanges.size && !issueChanges.size) return { ok: true };

	// The new holder never holds more of an accessory than came back with the receipt.
	const backByName = new Map<string, number>();
	for (const line of sourceLines.values()) {
		backByName.set(
			line.name.toLowerCase(),
			receiptChanges.get(line.id)?.after ?? handedBack.get(line.id)?.quantity ?? 0,
		);
	}
	for (const line of destinationLines.values()) {
		const quantity = issueChanges.get(line.id)?.after ?? line.quantity;
		if (quantity > (backByName.get(line.name.toLowerCase()) ?? 0))
			return { ok: false, reason: "accessory_mismatch" };
	}

	// Rows brought to zero are deleted: keep who recorded them and when for the snapshot.
	const removed = new Map<string, { recordedBy: string | null; recordedAt: string }>();
	for (const { line, after } of receiptChanges.values()) {
		const row = handedBack.get(line.id);
		if (row && after === 0) removed.set(line.id, await removedReceiptEvidence(tx, row));
	}

	for (const { line, after, settled } of receiptChanges.values()) {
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
			.set(accessorySettlementColumns(settled))
			.where(
				and(
					eq(equipmentAssignmentAccessory.organizationId, organizationId),
					eq(equipmentAssignmentAccessory.id, line.id),
				),
			);
	}
	for (const { line, after } of issueChanges.values())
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
		if (!changes.size) continue;
		const where = and(
			eq(equipmentCorrection.organizationId, organizationId),
			eq(equipmentCorrection.assignmentId, assignment.id),
			eq(equipmentCorrection.expectedRevision, assignment.correctionRevision),
		);
		const [correction] = await tx.select().from(equipmentCorrection).where(where);
		if (!correction) throw new Error("Missing transfer correction record");
		// Keyed by line id under `accessories`, as for `correct_issue` and `correct_receipt` (#2171).
		const before: Record<string, EquipmentCorrectionAccessory> = {};
		const after: Record<string, EquipmentCorrectionAccessory> = {};
		for (const change of changes.values()) {
			const key = accessorySnapshotKey(change.line.id);
			before[key] = { name: change.line.name, quantity: change.before };
			after[key] = { name: change.line.name, quantity: change.after };
			// A removed hand-back keeps who recorded it and when.
			const gone = removed.get(change.line.id);
			if (assignment === source && gone) Object.assign(before[key], gone);
		}
		await tx
			.update(equipmentCorrection)
			.set({
				before: withAccessorySnapshots(correction.before, before),
				after: withAccessorySnapshots(correction.after, after),
			})
			.where(where);
	}
	return { ok: true };
}
