import "server-only";
import { and, eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import {
	equipmentAccessoryException,
	equipmentAccessoryReceipt,
	equipmentAssignment,
	equipmentAssignmentAccessory,
	equipmentCorrection,
	equipmentException,
	equipmentHandover,
} from "@/db/schema/equipment";
import { dateFromInstant, instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { EquipmentActor } from "./access";
import type { EquipmentChange, EquipmentOutcome } from "./contracts";
import { accessorySnapshotKey } from "./accessory-handovers";
import { earlier, effectiveException, effectiveHandover } from "./corrections";
import {
	accessorySettlementColumns,
	assignmentSettlement,
	outstandingQuantity,
	type StoredSettlement,
	settle,
} from "./settlement";
import type { EquipmentTransaction } from "./setup";

/**
 * Whether an assignment's item is back for its accessories (#2192): no longer an outstanding
 * return, because it was received or closed as lost or return waived. `since` is the
 * earliest day a standalone accessory receipt or recovery may carry: the day the item stopped
 * being outstanding, the latest of its receipt dates and the organization days of its closure
 * decisions. A recovery of a lost or waived item doesn't count: the closure already ended the
 * outstanding return, so entering the recovery first doesn't move the bound.
 */
export async function itemReturnForAccessories(
	tx: EquipmentTransaction,
	organizationId: string,
	assignment: StoredSettlement & { id: string },
	timezone: string,
): Promise<{ outstanding: true } | { outstanding: false; since: Temporal.PlainDate | null }> {
	if (outstandingQuantity(assignmentSettlement(assignment)) > 0) return { outstanding: true };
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
			.map((e) => instantFromDate(e.recordedAt).toZonedDateTimeISO(timezone).toPlainDate()),
	];
	const since = days.reduce<Temporal.PlainDate | null>(
		(latest, day) => (!latest || Temporal.PlainDate.compare(day, latest) > 0 ? day : latest),
		null,
	);
	return { outstanding: false, since };
}

/**
 * Corrects accessories received on their own (#2171): after their item, or against their
 * loss or return waiver. The receipt is rewritten in place (deleted at zero) and the
 * correction keeps its previous count, date, condition and notes. The line's settlement
 * replays through `settle`, so a recovery stays within its decision and nothing exceeds
 * what was handed out. Same refusals as an item receipt correction: no self-receipt,
 * current revision, no future date, nothing before the issue or the decision. A moved date
 * may not fall before the item's receipt or closure day once the item is back (#2192).
 * Accessories received with the item are corrected through `correct_receipt`.
 */
export async function correctAccessoryReceipt(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	change: Extract<EquipmentChange, { kind: "correct_accessory_receipt" }>,
	today: Temporal.PlainDate,
	now: Temporal.Instant,
	timezone: string,
): Promise<EquipmentOutcome> {
	const [assignment] = await tx
		.select()
		.from(equipmentAssignment)
		.where(
			and(
				eq(equipmentAssignment.organizationId, actor.organizationId),
				eq(equipmentAssignment.id, change.assignmentId),
			),
		);
	if (!assignment?.employeeId) return { ok: false, reason: "not_found" };
	// Quantity equipment has no accessories (ADR 0016).
	if (!assignment.itemId) return { ok: false, reason: "invalid_input" };
	const [holder] = await tx
		.select({ userId: employee.userId })
		.from(employee)
		.where(
			and(
				eq(employee.organizationId, actor.organizationId),
				eq(employee.id, assignment.employeeId),
			),
		);
	if (holder?.userId === actor.userId) return { ok: false, reason: "self_receipt" };
	if (assignment.revision !== change.expectedRevision)
		return { ok: false, reason: "stale_revision" };
	const [receipt] = await tx
		.select({
			record: equipmentAccessoryReceipt,
			line: equipmentAssignmentAccessory,
			recordedBy: user.name,
		})
		.from(equipmentAccessoryReceipt)
		.leftJoin(user, eq(user.id, equipmentAccessoryReceipt.actorId))
		.innerJoin(
			equipmentAssignmentAccessory,
			and(
				eq(equipmentAssignmentAccessory.organizationId, equipmentAccessoryReceipt.organizationId),
				eq(equipmentAssignmentAccessory.id, equipmentAccessoryReceipt.accessoryId),
			),
		)
		.where(
			and(
				eq(equipmentAccessoryReceipt.organizationId, actor.organizationId),
				eq(equipmentAccessoryReceipt.assignmentId, assignment.id),
				eq(equipmentAccessoryReceipt.id, change.accessoryReceiptId),
			),
		);
	if (!receipt || receipt.record.handoverId !== null) return { ok: false, reason: "not_found" };
	const { record, line, recordedBy } = receipt;
	if (earlier(today.toString(), change.actualDate)) return { ok: false, reason: "future_date" };
	const [originalIssue] = await tx
		.select()
		.from(equipmentHandover)
		.where(
			and(
				eq(equipmentHandover.organizationId, actor.organizationId),
				eq(equipmentHandover.assignmentId, assignment.id),
				eq(equipmentHandover.kind, "issue"),
			),
		);
	const issue = originalIssue && effectiveHandover(originalIssue);
	if (!issue || (issue.actualDate && earlier(change.actualDate, issue.actualDate)))
		return { ok: false, reason: "conflicting_history" };
	// The date follows the item (#2192), forward-only: a receipt recorded while the item was
	// held is not re-validated, and only a moved date is held to the item's day.
	if (change.actualDate !== record.actualDate) {
		const item = await itemReturnForAccessories(tx, actor.organizationId, assignment, timezone);
		if (!item.outstanding && item.since && earlier(change.actualDate, item.since.toString()))
			return { ok: false, reason: "conflicting_history" };
	}
	const decisions = await tx
		.select()
		.from(equipmentAccessoryException)
		.where(
			and(
				eq(equipmentAccessoryException.organizationId, actor.organizationId),
				eq(equipmentAccessoryException.accessoryId, line.id),
			),
		);
	const decision = decisions.find((d) => d.id === record.exceptionId);
	if (
		decision &&
		earlier(
			change.actualDate,
			instantFromDate(decision.recordedAt).toZonedDateTimeISO(timezone).toPlainDate().toString(),
		)
	)
		return { ok: false, reason: "conflicting_history" };
	const receipts = await tx
		.select()
		.from(equipmentAccessoryReceipt)
		.where(
			and(
				eq(equipmentAccessoryReceipt.organizationId, actor.organizationId),
				eq(equipmentAccessoryReceipt.accessoryId, line.id),
			),
		);
	const settled = settle(
		{ quantity: line.quantity, returnRequired: assignment.returnRequired },
		receipts.map((r) => (r.id === record.id ? { ...r, quantity: change.quantity } : r)),
		decisions,
	);
	if (!settled.ok) return settled;

	// All validation precedes writes; refusals leave no trace.
	const where = and(
		eq(equipmentAccessoryReceipt.organizationId, actor.organizationId),
		eq(equipmentAccessoryReceipt.id, record.id),
	);
	const notes = change.notes || null;
	if (change.quantity === 0) await tx.delete(equipmentAccessoryReceipt).where(where);
	else
		await tx
			.update(equipmentAccessoryReceipt)
			.set({
				quantity: change.quantity,
				actualDate: change.actualDate,
				condition: change.condition,
				notes,
			})
			.where(where);
	await tx
		.update(equipmentAssignmentAccessory)
		.set(accessorySettlementColumns(settled.settlement))
		.where(
			and(
				eq(equipmentAssignmentAccessory.organizationId, actor.organizationId),
				eq(equipmentAssignmentAccessory.id, line.id),
			),
		);
	for (const d of decisions)
		await tx
			.update(equipmentAccessoryException)
			.set({ receivedQuantity: settled.recoveredByException.get(d.id) ?? 0 })
			.where(
				and(
					eq(equipmentAccessoryException.organizationId, actor.organizationId),
					eq(equipmentAccessoryException.id, d.id),
				),
			);
	const revision = assignment.revision + 1;
	await tx
		.update(equipmentAssignment)
		.set({ revision })
		.where(
			and(
				eq(equipmentAssignment.organizationId, actor.organizationId),
				eq(equipmentAssignment.id, assignment.id),
			),
		);
	// Keyed by line id: accessory names are free text (#2171 re-review).
	const recovery = record.exceptionId ? { exceptionId: record.exceptionId } : {};
	const key = accessorySnapshotKey(line.id, record.exceptionId);
	// Who received it and when it was entered, in its entry as for every other writer:
	// the receipt itself is gone at zero.
	const removed =
		change.quantity === 0
			? { recordedBy, recordedAt: instantFromDate(record.recordedAt).toString() }
			: {};
	await tx.insert(equipmentCorrection).values({
		organizationId: actor.organizationId,
		assignmentId: assignment.id,
		accessoryReceiptId: record.id,
		expectedRevision: change.expectedRevision,
		reason: change.reason,
		before: {
			accessories: {
				[key]: { name: line.name, quantity: record.quantity, ...recovery, ...removed },
			},
			actualDate: record.actualDate,
			condition: record.condition,
			notes: record.notes,
		},
		after: {
			accessories: { [key]: { name: line.name, quantity: change.quantity, ...recovery } },
			actualDate: change.actualDate,
			condition: change.condition,
			notes,
		},
		actorId: actor.userId,
		recordedAt: dateFromInstant(now),
	});
	return { ok: true, id: assignment.id, revision };
}
