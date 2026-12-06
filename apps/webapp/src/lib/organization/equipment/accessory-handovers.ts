import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import {
	equipmentAccessoryException,
	equipmentAccessoryReceipt,
	equipmentAssignmentAccessory,
} from "@/db/schema/equipment";
import { dateFromInstant, instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	accessorySnapshots,
	type EquipmentAccessory,
	type EquipmentAccessoryExceptionView,
	type EquipmentAccessoryReceiptView,
	type EquipmentAssignmentAccessoryView,
	type EquipmentCondition,
	type EquipmentCorrectionAccessory,
	type EquipmentCorrectionValues,
} from "./contracts";
import { organizationDay } from "./organization-day";
import {
	accessorySettlement,
	accessorySettlementColumns,
	applyClosure,
	applyReceipt,
	exceptionRecovery,
	outstandingQuantity,
	type ReturnSettlement,
	receivableQuantity,
	recoverableQuantity,
	settle,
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
	| {
			ok: true;
			settled: {
				line: AccessoryRow;
				quantity: number;
				settlement: ReturnSettlement;
				/** The loss or return waiver received against (#2171), and its recovery after. */
				recovery?: { exceptionId: string; recovered: number };
			}[];
	  }
	| { ok: false; reason: "not_found" | "excess_quantity" | "conflicting_history" };

/**
 * Settles accessories received against their loss or return waiver (#2171) without
 * writing anything. A recovery counts once: it is a physical receipt that also lifts
 * the decision, so the outstanding return does not drop a second time. It cannot
 * predate the decision's organization day.
 */
export async function prepareAccessoryRecovery(
	tx: EquipmentTransaction,
	organizationId: string,
	assignment: { id: string; returnRequired: boolean },
	requested: readonly { exceptionId: string; quantity: number }[],
	actualDate: Temporal.PlainDate,
	timezone: string,
): Promise<PreparedAccessoryReceipt> {
	if (!requested.length) return { ok: true, settled: [] };
	const decisions = await tx
		.select()
		.from(equipmentAccessoryException)
		.where(
			and(
				eq(equipmentAccessoryException.organizationId, organizationId),
				eq(equipmentAccessoryException.assignmentId, assignment.id),
				inArray(
					equipmentAccessoryException.id,
					requested.map((line) => line.exceptionId),
				),
			),
		);
	const byId = new Map(decisions.map((decision) => [decision.id, decision]));
	const rows = await accessoryLines(
		tx,
		organizationId,
		assignment.id,
		decisions.map((decision) => decision.accessoryId),
	);
	const lines = new Map(rows.map((row) => [row.id, row]));
	// Two decisions on one line settle in turn.
	const current = new Map<string, ReturnSettlement>();
	const settled: Extract<PreparedAccessoryReceipt, { ok: true }>["settled"] = [];
	for (const { exceptionId, quantity } of requested) {
		const decision = byId.get(exceptionId);
		const line = decision && lines.get(decision.accessoryId);
		if (!decision || !line) return { ok: false, reason: "not_found" };
		const decidedOn = organizationDay(decision.recordedAt, timezone);
		if (Temporal.PlainDate.compare(actualDate, decidedOn) < 0)
			return { ok: false, reason: "conflicting_history" };
		const outcome = applyReceipt(
			current.get(line.id) ?? accessorySettlement(line, assignment),
			quantity,
			exceptionRecovery(decision),
		);
		if (!outcome.ok || !outcome.recovery) return { ok: false, reason: "excess_quantity" };
		current.set(line.id, outcome.settlement);
		settled.push({
			line,
			quantity,
			settlement: outcome.settlement,
			recovery: { exceptionId, recovered: outcome.recovery.recovered },
		});
	}
	return { ok: true, settled };
}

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
	for (const { line, quantity, settlement, recovery } of prepared.settled) {
		await tx.insert(equipmentAccessoryReceipt).values({
			organizationId,
			assignmentId,
			accessoryId: line.id,
			exceptionId: recovery?.exceptionId ?? null,
			quantity,
			...evidence,
			recordedAt: dateFromInstant(evidence.recordedAt),
		});
		await writeLineSettlement(tx, organizationId, line.id, settlement);
		if (recovery)
			await tx
				.update(equipmentAccessoryException)
				.set({ receivedQuantity: recovery.recovered })
				.where(
					and(
						eq(equipmentAccessoryException.organizationId, organizationId),
						eq(equipmentAccessoryException.id, recovery.exceptionId),
					),
				);
	}
}

export type PreparedAccessoryClosure =
	| { ok: true; settled: { line: AccessoryRow; quantity: number; settlement: ReturnSettlement }[] }
	| { ok: false; reason: "not_found" | "excess_quantity" | "return_not_required" };

/**
 * Closes owed accessories as lost or return waived (#2171) without writing anything:
 * each count at most what the line still owes.
 */
export async function prepareAccessoryClosure(
	tx: EquipmentTransaction,
	organizationId: string,
	assignment: { id: string; returnRequired: boolean },
	outcome: "lost" | "waived",
	requested: readonly { accessoryId: string; quantity: number }[],
): Promise<PreparedAccessoryClosure> {
	const rows = await accessoryLines(
		tx,
		organizationId,
		assignment.id,
		requested.map((line) => line.accessoryId),
	);
	const byId = new Map(rows.map((row) => [row.id, row]));
	const settled: Extract<PreparedAccessoryClosure, { ok: true }>["settled"] = [];
	for (const { accessoryId, quantity } of requested) {
		const line = byId.get(accessoryId);
		if (!line) return { ok: false, reason: "not_found" };
		const closed = applyClosure(accessorySettlement(line, assignment), outcome, quantity);
		if (!closed.ok) return closed;
		settled.push({ line, quantity, settlement: closed.settlement });
	}
	return { ok: true, settled };
}

/** Writes a prepared accessory closure: one decision per line and the line's new counters. */
export async function recordAccessoryClosure(
	tx: EquipmentTransaction,
	organizationId: string,
	assignmentId: string,
	prepared: Extract<PreparedAccessoryClosure, { ok: true }>,
	decision: {
		kind: "lost" | "waived";
		reason: string;
		actorId: string;
		recordedAt: Temporal.Instant;
	},
) {
	for (const { line, quantity, settlement } of prepared.settled) {
		await tx.insert(equipmentAccessoryException).values({
			organizationId,
			assignmentId,
			accessoryId: line.id,
			quantity,
			...decision,
			recordedAt: dateFromInstant(decision.recordedAt),
		});
		await writeLineSettlement(tx, organizationId, line.id, settlement);
	}
}

type AccessoryCounts = readonly { accessoryId: string; quantity: number }[];
type AccessorySnapshots = Record<string, EquipmentCorrectionAccessory>;

/**
 * The key of an accessory entry in a correction snapshot (#2171): the line id, or
 * `<line id>:<decision id>` for a recovery. Every correction writer uses it.
 */
export const accessorySnapshotKey = (lineId: string, exceptionId?: string | null) =>
	exceptionId ? `${lineId}:${exceptionId}` : lineId;

/**
 * Adds accessory entries to a correction's before or after values under `accessories`
 * (#2171, #2173). Entries are keyed by line id (or `<line id>:<decision id>`), never by
 * the free-text accessory name.
 */
export function withAccessorySnapshots(
	values: EquipmentCorrectionValues,
	entries: AccessorySnapshots,
): EquipmentCorrectionValues {
	if (!Object.keys(entries).length) return values;
	return { ...values, accessories: { ...accessorySnapshots(values), ...entries } };
}

/** Who entered an accessory receipt a correction removes, and when (#2171 review). */
async function removedReceiptEvidence(
	tx: Pick<EquipmentTransaction, "select">,
	row: { actorId: string | null; recordedAt: Date },
) {
	const [recorder] = row.actorId
		? await tx.select({ name: user.name }).from(user).where(eq(user.id, row.actorId))
		: [];
	return {
		recordedBy: recorder?.name ?? null,
		recordedAt: instantFromDate(row.recordedAt).toString(),
	};
}

export type PreparedAccessoryAmendment =
	| {
			ok: true;
			/** Whether an issue correction lowers what the holder owes. */
			lowered: boolean;
			/** Changed counts only, for the correction's `accessories` snapshots. */
			before: AccessorySnapshots;
			after: AccessorySnapshots;
			write: (actorId: string, recordedAt: Temporal.Instant) => Promise<void>;
	  }
	| {
			ok: false;
			reason: "not_found" | "excess_quantity" | "recovery_conflict" | "conflicting_history";
	  };

/**
 * An issue or receipt correction's accessory counts (#2171), replayed through the shared
 * settlement invariant for every line of the assignment. The immutable `issued_quantity`
 * stays as handed out: an issue correction amends the line's settlement `quantity`. A
 * receipt correction rewrites the accessory receipt rows of that item receipt in place
 * (inserting a row for a line it adds, deleting one it brings to zero), and they follow
 * the receipt's corrected date and condition. On an item recovery, each accessory row is
 * named by its decision and stays within it. The correction record keeps every previous
 * count in its before/after snapshots. Nothing is written until `write`, so a refusal
 * leaves no trace.
 */
export async function prepareAccessoryAmendment(
	tx: EquipmentTransaction,
	organizationId: string,
	assignment: { id: string; returnRequired: boolean },
	amendment: {
		/** The organization's zone, for the day an accessory decision was made. */
		timezone: string;
		/** The effective issue date the corrected record will have. */
		issueDate: string | null;
		issued?: AccessoryCounts;
		receipt?: {
			/** The item receipt with its corrected values. */
			handover: {
				id: string;
				exceptionId: string | null;
				actualDate: string | null;
				condition: EquipmentCondition;
			};
			lines: readonly { accessoryId: string; exceptionId?: string; quantity: number }[];
			/** Notes for the hand-back rows this amendment inserts; none when left out. */
			notes?: string | null;
		};
	},
): Promise<PreparedAccessoryAmendment> {
	const rows = await tx
		.select()
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				eq(equipmentAssignmentAccessory.assignmentId, assignment.id),
			),
		);
	const named = [...(amendment.issued ?? []), ...(amendment.receipt?.lines ?? [])];
	if (!rows.length && !named.length) return noAmendment;
	const lines = new Map(rows.map((row) => [row.id, { ...row }]));
	if (named.some((line) => !lines.has(line.accessoryId))) return { ok: false, reason: "not_found" };
	const receipts = (
		await tx
			.select()
			.from(equipmentAccessoryReceipt)
			.where(
				and(
					eq(equipmentAccessoryReceipt.organizationId, organizationId),
					eq(equipmentAccessoryReceipt.assignmentId, assignment.id),
				),
			)
	).map((row) => ({ ...row, changed: false }));
	const decisions = await tx
		.select()
		.from(equipmentAccessoryException)
		.where(
			and(
				eq(equipmentAccessoryException.organizationId, organizationId),
				eq(equipmentAccessoryException.assignmentId, assignment.id),
			),
		);
	const before: AccessorySnapshots = {};
	const after: AccessorySnapshots = {};
	const nameOf = (accessoryId: string) => lines.get(accessoryId)?.name ?? "";
	let lowered = false;
	for (const { accessoryId, quantity } of amendment.issued ?? []) {
		const line = lines.get(accessoryId);
		if (!line || line.quantity === quantity) continue;
		before[accessorySnapshotKey(accessoryId)] = { name: line.name, quantity: line.quantity };
		after[accessorySnapshotKey(accessoryId)] = { name: line.name, quantity };
		lowered ||= quantity < line.quantity;
		line.quantity = quantity;
	}
	const added: { accessoryId: string; quantity: number }[] = [];
	const receipt = amendment.receipt;
	const receivedOn = receipt?.handover.actualDate ?? null;
	if (receipt) {
		if (!receivedOn) return { ok: false, reason: "conflicting_history" };
		for (const { accessoryId, exceptionId, quantity } of receipt.lines) {
			// One row per line, or per line and decision on an item recovery.
			const row = receipts.find(
				(r) =>
					r.handoverId === receipt.handover.id &&
					r.accessoryId === accessoryId &&
					r.exceptionId === (exceptionId ?? null),
			);
			// A recovery is amended within its decision, never added or left unnamed.
			if (!row && (receipt.handover.exceptionId || exceptionId))
				return { ok: false, reason: "recovery_conflict" };
			const current = row?.quantity ?? 0;
			if (current === quantity) continue;
			const key = accessorySnapshotKey(accessoryId, exceptionId);
			const decision = exceptionId ? { exceptionId } : {};
			before[key] = { name: nameOf(accessoryId), quantity: current, ...decision };
			after[key] = { name: nameOf(accessoryId), quantity, ...decision };
			// The row goes; who recorded it and when stays in the correction (#2171 review).
			if (row && quantity === 0) Object.assign(before[key], await removedReceiptEvidence(tx, row));
			if (row) Object.assign(row, { quantity, changed: true });
			else added.push({ accessoryId, quantity });
		}
		// Accessories that came back with the item share its receipt's date and condition.
		for (const row of receipts)
			if (
				row.handoverId === receipt.handover.id &&
				(row.actualDate !== receivedOn || row.condition !== receipt.handover.condition)
			)
				Object.assign(row, {
					actualDate: receivedOn,
					condition: receipt.handover.condition,
					changed: true,
				});
		// A recovery cannot predate the organization day its decision was made.
		for (const row of receipts)
			if (row.handoverId === receipt.handover.id && row.exceptionId) {
				const decision = decisions.find((d) => d.id === row.exceptionId);
				const decidedOn = decision && organizationDay(decision.recordedAt, amendment.timezone);
				if (decidedOn && Temporal.PlainDate.compare(parsePlainDate(receivedOn), decidedOn) < 0)
					return { ok: false, reason: "conflicting_history" };
			}
	}
	// Accessories received on their own cannot predate the corrected issue.
	const { issueDate } = amendment;
	if (
		issueDate &&
		receipts.some(
			(r) =>
				r.handoverId === null &&
				Temporal.PlainDate.compare(parsePlainDate(r.actualDate), parsePlainDate(issueDate)) < 0,
		)
	)
		return { ok: false, reason: "conflicting_history" };
	const replayed: { id: string; quantity: number; settlement: ReturnSettlement }[] = [];
	const recovered = new Map<string, number>();
	for (const line of lines.values()) {
		const outcome = settle(
			{ quantity: line.quantity, returnRequired: assignment.returnRequired },
			[...receipts, ...added.map((r) => ({ ...r, exceptionId: null }))].filter(
				(r) => r.accessoryId === line.id,
			),
			decisions.filter((d) => d.accessoryId === line.id),
		);
		if (!outcome.ok) return outcome;
		replayed.push({ id: line.id, quantity: line.quantity, settlement: outcome.settlement });
		for (const [id, count] of outcome.recoveredByException) recovered.set(id, count);
	}
	return {
		ok: true,
		lowered,
		before,
		after,
		write: async (actorId, recordedAt) => {
			for (const { id, quantity, settlement } of replayed)
				await tx
					.update(equipmentAssignmentAccessory)
					.set({ quantity, ...accessorySettlementColumns(settlement) })
					.where(
						and(
							eq(equipmentAssignmentAccessory.organizationId, organizationId),
							eq(equipmentAssignmentAccessory.id, id),
						),
					);
			for (const row of receipts.filter((r) => r.changed)) {
				const where = and(
					eq(equipmentAccessoryReceipt.organizationId, organizationId),
					eq(equipmentAccessoryReceipt.id, row.id),
				);
				if (row.quantity === 0) await tx.delete(equipmentAccessoryReceipt).where(where);
				else
					await tx
						.update(equipmentAccessoryReceipt)
						.set({ quantity: row.quantity, actualDate: row.actualDate, condition: row.condition })
						.where(where);
			}
			const inserted = added.filter((r) => r.quantity > 0);
			if (receipt && receivedOn && inserted.length)
				await tx.insert(equipmentAccessoryReceipt).values(
					inserted.map((r) => ({
						organizationId,
						assignmentId: assignment.id,
						accessoryId: r.accessoryId,
						handoverId: receipt.handover.id,
						quantity: r.quantity,
						actualDate: receivedOn,
						condition: receipt.handover.condition,
						notes: receipt.notes ?? null,
						actorId,
						recordedAt: dateFromInstant(recordedAt),
					})),
				);
			for (const decision of decisions)
				await tx
					.update(equipmentAccessoryException)
					.set({ receivedQuantity: recovered.get(decision.id) ?? 0 })
					.where(
						and(
							eq(equipmentAccessoryException.organizationId, organizationId),
							eq(equipmentAccessoryException.id, decision.id),
						),
					);
		},
	};
}
const noAmendment: PreparedAccessoryAmendment = {
	ok: true,
	lowered: false,
	before: {},
	after: {},
	write: async () => {},
};

function accessoryLines(
	tx: EquipmentTransaction,
	organizationId: string,
	assignmentId: string,
	accessoryIds: readonly string[],
) {
	return tx
		.select()
		.from(equipmentAssignmentAccessory)
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				eq(equipmentAssignmentAccessory.assignmentId, assignmentId),
				inArray(equipmentAssignmentAccessory.id, [...accessoryIds]),
			),
		);
}

function writeLineSettlement(
	tx: EquipmentTransaction,
	organizationId: string,
	accessoryId: string,
	settlement: ReturnSettlement,
) {
	return tx
		.update(equipmentAssignmentAccessory)
		.set(accessorySettlementColumns(settlement))
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, organizationId),
				eq(equipmentAssignmentAccessory.id, accessoryId),
			),
		);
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
	const exceptions = new Map<string, Omit<EquipmentAccessoryExceptionView, "canReceive">[]>();
	if (!assignments.length) return { lines, receipts, exceptions };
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
				issuedQuantity: row.issuedQuantity,
				// Effective count: a correction may have amended it; the original stays in its before values.
				quantity: row.quantity,
				receivedQuantity: settlement.received,
				lostQuantity: settlement.lost,
				waivedQuantity: settlement.waived,
				outstandingQuantity: outstandingQuantity(settlement),
				receivableQuantity: receivableQuantity(settlement),
			},
		});
		lines.set(row.assignmentId, list);
	}
	if (!rows.length) return { lines, receipts, exceptions };
	const decisions = await tx
		.select({ record: equipmentAccessoryException, actorName: user.name })
		.from(equipmentAccessoryException)
		.innerJoin(
			equipmentAssignmentAccessory,
			and(
				eq(equipmentAssignmentAccessory.organizationId, equipmentAccessoryException.organizationId),
				eq(equipmentAssignmentAccessory.id, equipmentAccessoryException.accessoryId),
			),
		)
		.leftJoin(user, eq(user.id, equipmentAccessoryException.actorId))
		.where(
			and(
				eq(equipmentAccessoryException.organizationId, organizationId),
				inArray(equipmentAccessoryException.assignmentId, ids),
			),
		)
		// One closure decides several lines at once; they keep the list order.
		.orderBy(
			asc(equipmentAccessoryException.recordedAt),
			asc(equipmentAssignmentAccessory.position),
			asc(equipmentAccessoryException.id),
		);
	for (const { record, actorName } of decisions) {
		const list = exceptions.get(record.assignmentId) ?? [];
		list.push({
			id: record.id,
			accessoryId: record.accessoryId,
			name: names.get(record.accessoryId) ?? "",
			kind: record.kind,
			quantity: record.quantity,
			receivedQuantity: record.receivedQuantity,
			receivableQuantity: recoverableQuantity(exceptionRecovery(record)),
			reason: record.reason,
			actorId: record.actorId,
			actorName,
			recordedAt: instantFromDate(record.recordedAt).toString(),
		});
		exceptions.set(record.assignmentId, list);
	}
	const received = await tx
		.select({ record: equipmentAccessoryReceipt, actorName: user.name })
		.from(equipmentAccessoryReceipt)
		.innerJoin(
			equipmentAssignmentAccessory,
			and(
				eq(equipmentAssignmentAccessory.organizationId, equipmentAccessoryReceipt.organizationId),
				eq(equipmentAssignmentAccessory.id, equipmentAccessoryReceipt.accessoryId),
			),
		)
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
			// Accessories received together keep the list order.
			asc(equipmentAssignmentAccessory.position),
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
			exceptionId: record.exceptionId,
			actualDate: record.actualDate,
			condition: record.condition,
			notes: record.notes,
			actorId: record.actorId,
			actorName,
			recordedAt: instantFromDate(record.recordedAt).toString(),
		});
		receipts.set(record.assignmentId, list);
	}
	return { lines, receipts, exceptions };
}
