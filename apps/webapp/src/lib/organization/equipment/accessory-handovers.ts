import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import { equipmentAccessoryReceipt, equipmentAssignmentAccessory } from "@/db/schema/equipment";
import { dateFromInstant, instantFromDate } from "@/lib/datetime/temporal-core";
import type {
	EquipmentAccessory,
	EquipmentAccessoryReceiptView,
	EquipmentAssignmentAccessoryView,
	EquipmentCondition,
} from "./contracts";
import {
	accessorySettlement,
	accessorySettlementColumns,
	applyReceipt,
	outstandingQuantity,
	type ReturnSettlement,
	receivableQuantity,
} from "./settlement";
import type { EquipmentTransaction } from "./setup";

/**
 * Equipment accessories on assignments (#2170, ADR 0016). An accessory line is fixed
 * at issue and settles with the shared return arithmetic under its assignment's return
 * terms; it never holds the item, so an item can be received while accessories stay owed.
 */

export type IssuedAccessoryLine = { position: number; name: string; quantity: number };

/**
 * Matches the accessories ticked at handout against the item's list: each name must be
 * on the list (ignoring case) and its count at most the listed quantity. The result keeps
 * the list's order and spelling.
 */
export function resolveIssuedAccessories(
	list: readonly EquipmentAccessory[],
	requested: readonly EquipmentAccessory[] = [],
): { ok: true; lines: IssuedAccessoryLine[] } | { ok: false; reason: "accessory_mismatch" } {
	const counts = new Map(requested.map((line) => [line.name.toLowerCase(), line.quantity]));
	const lines: IssuedAccessoryLine[] = [];
	list.forEach((accessory, position) => {
		const quantity = counts.get(accessory.name.toLowerCase());
		if (quantity === undefined || quantity > accessory.quantity) return;
		counts.delete(accessory.name.toLowerCase());
		lines.push({ position, name: accessory.name, quantity });
	});
	return counts.size ? { ok: false, reason: "accessory_mismatch" } : { ok: true, lines };
}

export async function recordIssuedAccessories(
	tx: EquipmentTransaction,
	organizationId: string,
	assignmentId: string,
	lines: readonly IssuedAccessoryLine[],
) {
	if (!lines.length) return;
	await tx.insert(equipmentAssignmentAccessory).values(
		lines.map((line) => ({
			organizationId,
			assignmentId,
			position: line.position,
			name: line.name,
			issuedQuantity: line.quantity,
			quantity: line.quantity,
		})),
	);
}

type AccessoryRow = typeof equipmentAssignmentAccessory.$inferSelect;

export type PreparedAccessoryReceipt =
	| { ok: true; settled: { line: AccessoryRow; quantity: number; settlement: ReturnSettlement }[] }
	| { ok: false; reason: "not_found" | "excess_quantity" };

/**
 * Settles accessories physically received against the assignment's lines without
 * writing anything, so a refusal leaves no trace. Each count is a normal receipt:
 * at most what the line can still receive.
 */
export async function prepareAccessoryReceipt(
	tx: EquipmentTransaction,
	organizationId: string,
	assignment: { id: string; returnRequired: boolean },
	requested: readonly { accessoryId: string; quantity: number }[],
): Promise<PreparedAccessoryReceipt> {
	if (!requested.length) return { ok: true, settled: [] };
	const rows = await tx
		.select()
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				eq(equipmentAssignmentAccessory.assignmentId, assignment.id),
				inArray(
					equipmentAssignmentAccessory.id,
					requested.map((line) => line.accessoryId),
				),
			),
		);
	const byId = new Map(rows.map((row) => [row.id, row]));
	const settled: Extract<PreparedAccessoryReceipt, { ok: true }>["settled"] = [];
	for (const { accessoryId, quantity } of requested) {
		const line = byId.get(accessoryId);
		if (!line) return { ok: false, reason: "not_found" };
		const outcome = applyReceipt(accessorySettlement(line, assignment), quantity);
		if (!outcome.ok) return outcome;
		settled.push({ line, quantity, settlement: outcome.settlement });
	}
	return { ok: true, settled };
}

/** Writes a prepared accessory receipt: the received rows and each line's new counters. */
export async function recordAccessoryReceipt(
	tx: EquipmentTransaction,
	organizationId: string,
	assignmentId: string,
	prepared: Extract<PreparedAccessoryReceipt, { ok: true }>,
	evidence: {
		handoverId: string | null;
		actualDate: string;
		condition: EquipmentCondition;
		notes: string | null;
		actorId: string;
		recordedAt: Temporal.Instant;
	},
) {
	for (const { line, quantity, settlement } of prepared.settled) {
		await tx.insert(equipmentAccessoryReceipt).values({
			organizationId,
			assignmentId,
			accessoryId: line.id,
			quantity,
			...evidence,
			recordedAt: dateFromInstant(evidence.recordedAt),
		});
		await tx
			.update(equipmentAssignmentAccessory)
			.set(accessorySettlementColumns(settlement))
			.where(
				and(
					eq(equipmentAssignmentAccessory.organizationId, organizationId),
					eq(equipmentAssignmentAccessory.id, line.id),
				),
			);
	}
}

export type OwedAccessory = { name: string; outstandingQuantity: number };

/**
 * The accessories each assignment still owes, in list order (ADR 0016): what reminders,
 * departure previews and retention see beside the item's own outstanding return.
 */
export async function readOwedAccessories(
	tx: Pick<EquipmentTransaction, "select">,
	organizationId: string,
	assignments: readonly { id: string; returnRequired: boolean }[],
) {
	const owed = new Map<string, OwedAccessory[]>();
	for (const [assignmentId, lines] of await readAccessorySettlements(
		tx,
		organizationId,
		assignments,
	)) {
		const outstanding = lines
			.map(({ name, settlement }) => ({
				name,
				outstandingQuantity: outstandingQuantity(settlement),
			}))
			.filter((line) => line.outstandingQuantity > 0);
		if (outstanding.length) owed.set(assignmentId, outstanding);
	}
	return owed;
}

/** Each assignment's accessory lines with their settlement under its return terms, in list order. */
export async function readAccessorySettlements(
	tx: Pick<EquipmentTransaction, "select">,
	organizationId: string,
	assignments: readonly { id: string; returnRequired: boolean }[],
) {
	const lines = new Map<string, { name: string; settlement: ReturnSettlement }[]>();
	const terms = new Map(assignments.map((a) => [a.id, a]));
	if (!terms.size) return lines;
	const rows = await tx
		.select()
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				inArray(equipmentAssignmentAccessory.assignmentId, [...terms.keys()]),
			),
		)
		.orderBy(
			asc(equipmentAssignmentAccessory.assignmentId),
			asc(equipmentAssignmentAccessory.position),
		);
	for (const row of rows) {
		const assignment = terms.get(row.assignmentId);
		if (!assignment) continue;
		lines.set(row.assignmentId, [
			...(lines.get(row.assignmentId) ?? []),
			{ name: row.name, settlement: accessorySettlement(row, assignment) },
		]);
	}
	return lines;
}

/** Owed accessories as one plain list for notification text: "Charger × 1, Mouse × 2". */
export function owedAccessoryText(owed: readonly OwedAccessory[]) {
	return owed.map((line) => `${line.name} × ${line.outstandingQuantity}`).join(", ");
}

/** Each assignment's accessory lines with their settlement, and the accessories received back. */
export async function readAssignmentAccessories(
	tx: EquipmentTransaction,
	organizationId: string,
	assignments: readonly { id: string; returnRequired: boolean }[],
) {
	const lines = new Map<
		string,
		{ view: EquipmentAssignmentAccessoryView; settlement: ReturnSettlement }[]
	>();
	const receipts = new Map<string, EquipmentAccessoryReceiptView[]>();
	if (!assignments.length) return { lines, receipts };
	const terms = new Map(assignments.map((a) => [a.id, a]));
	const ids = [...terms.keys()];
	const rows = await tx
		.select()
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				inArray(equipmentAssignmentAccessory.assignmentId, ids),
			),
		)
		.orderBy(asc(equipmentAssignmentAccessory.position));
	const names = new Map<string, string>();
	for (const row of rows) {
		const assignment = terms.get(row.assignmentId);
		if (!assignment) continue;
		const settlement = accessorySettlement(row, assignment);
		names.set(row.id, row.name);
		const list = lines.get(row.assignmentId) ?? [];
		list.push({
			settlement,
			view: {
				id: row.id,
				name: row.name,
				// Effective count: a correction may have amended it; the original stays in its before values.
				issuedQuantity: row.quantity,
				receivedQuantity: settlement.received,
				lostQuantity: settlement.lost,
				waivedQuantity: settlement.waived,
				outstandingQuantity: outstandingQuantity(settlement),
				receivableQuantity: receivableQuantity(settlement),
			},
		});
		lines.set(row.assignmentId, list);
	}
	if (!rows.length) return { lines, receipts };
	const received = await tx
		.select({ record: equipmentAccessoryReceipt, actorName: user.name })
		.from(equipmentAccessoryReceipt)
		.leftJoin(user, eq(user.id, equipmentAccessoryReceipt.actorId))
		.where(
			and(
				eq(equipmentAccessoryReceipt.organizationId, organizationId),
				inArray(equipmentAccessoryReceipt.assignmentId, ids),
			),
		)
		.orderBy(
			asc(equipmentAccessoryReceipt.actualDate),
			asc(equipmentAccessoryReceipt.recordedAt),
			asc(equipmentAccessoryReceipt.id),
		);
	for (const { record, actorName } of received) {
		const list = receipts.get(record.assignmentId) ?? [];
		list.push({
			id: record.id,
			accessoryId: record.accessoryId,
			name: names.get(record.accessoryId) ?? "",
			quantity: record.quantity,
			handoverId: record.handoverId,
			actualDate: record.actualDate,
			condition: record.condition,
			notes: record.notes,
			actorId: record.actorId,
			actorName,
			recordedAt: instantFromDate(record.recordedAt).toString(),
		});
		receipts.set(record.assignmentId, list);
	}
	return { lines, receipts };
}
