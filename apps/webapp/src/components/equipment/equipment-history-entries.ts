import {
	comparePlainDates,
	parseInstant,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import type {
	EquipmentAccessoryExceptionView,
	EquipmentAccessoryReceiptView,
	EquipmentAssignmentView,
	EquipmentExceptionView,
	EquipmentHandoverView,
} from "@/lib/organization/equipment/contracts";

type Transfer = NonNullable<EquipmentAssignmentView["transfers"]>[number];

export type HistoryEntry =
	| {
			kind: "issue" | "receipt";
			key: string;
			/** The actual handover date; `null` only for an unknown historical issue date. */
			date: string | null;
			recordedAt: string;
			handover: EquipmentHandoverView;
			exception?: EquipmentExceptionView;
			transfer?: Transfer;
			/** Accessories received with this item receipt (#2171), at their effective counts. */
			accessories: EquipmentAccessoryReceiptView[];
			amended: boolean;
	  }
	| {
			kind: "exception";
			key: string;
			date: string;
			recordedAt: string;
			exception: EquipmentExceptionView;
			/** Set when the decision closed an owed accessory rather than the item (#2171, #2194). */
			accessory?: { id: string; name: string };
			amended: boolean;
	  }
	/** Accessories received on their own, after their item or against their decision (#2171). */
	| {
			kind: "accessory_receipt";
			key: string;
			date: string;
			recordedAt: string;
			receipt: EquipmentAccessoryReceiptView;
			exception?: EquipmentAccessoryExceptionView;
			amended: boolean;
	  }
	| { kind: "departure_deadline"; key: string; date: string }
	| { kind: "deadline_passed"; key: string; date: string };

export type HistoryAssignment = Pick<
	EquipmentAssignmentView,
	| "issue"
	| "receipts"
	| "exceptions"
	| "corrections"
	| "transfers"
	| "departureDeadline"
	| "effectiveDeadline"
	| "overdue"
> &
	Partial<Pick<EquipmentAssignmentView, "accessoryReceipts" | "accessoryExceptions">>;

/**
 * The assignment's history, newest first: handovers by their actual date,
 * exception decisions by the organization date they were recorded, accessories
 * received or closed on their own (accessories received with the item stay on its
 * receipt), and the
 * calendar milestones the record itself states (the departure deadline, and the
 * effective deadline once a return is overdue). Nothing gets a time it lacks; an
 * unknown historical issue date sorts as the oldest entry.
 */
export function historyEntries(
	assignment: HistoryAssignment,
	timezone: string,
): HistoryEntry[] {
	const corrections = assignment.corrections ?? [];
	const amendedHandover = (id: string) =>
		corrections.some((c) => c.handoverId === id);
	const transferOf = (id: string) =>
		assignment.transfers?.find((transfer) => transfer.handoverId === id);
	const accessoryReceipts = assignment.accessoryReceipts ?? [];
	const accessoryExceptions = assignment.accessoryExceptions ?? [];
	const organizationDate = (recordedAt: string) =>
		plainDateAt(parseInstant(recordedAt), timezone).toString();
	const entries: HistoryEntry[] = [
		{
			kind: "issue",
			key: `issue:${assignment.issue.id}`,
			date: assignment.issue.actualDate,
			recordedAt: assignment.issue.recordedAt,
			handover: assignment.issue,
			transfer: transferOf(assignment.issue.id),
			accessories: [],
			amended: amendedHandover(assignment.issue.id),
		},
		...accessoryReceipts
			.filter((receipt) => receipt.handoverId === null)
			.map(
				(receipt): HistoryEntry => ({
					kind: "accessory_receipt",
					key: `accessory_receipt:${receipt.id}`,
					date: receipt.actualDate,
					recordedAt: receipt.recordedAt,
					receipt,
					exception: accessoryExceptions.find((e) => e.id === receipt.exceptionId),
					amended: corrections.some((c) => c.accessoryReceiptId === receipt.id),
				}),
			),
		...accessoryExceptions.map(
			({ accessoryId, name, ...exception }): HistoryEntry => ({
				kind: "exception",
				key: `accessory_exception:${exception.id}`,
				date: organizationDate(exception.recordedAt),
				recordedAt: exception.recordedAt,
				exception,
				accessory: { id: accessoryId, name },
				// Accessory decisions cannot be corrected.
				amended: false,
			}),
		),
		...assignment.receipts.map(
			(receipt): HistoryEntry => ({
				kind: "receipt",
				key: `receipt:${receipt.id}`,
				date: receipt.actualDate,
				recordedAt: receipt.recordedAt,
				handover: receipt,
				exception: assignment.exceptions?.find(
					(e) => e.id === receipt.exceptionId,
				),
				transfer: transferOf(receipt.id),
				accessories: accessoryReceipts.filter(
					(accessory) => accessory.handoverId === receipt.id && accessory.quantity > 0,
				),
				amended: amendedHandover(receipt.id),
			}),
		),
		...(assignment.exceptions ?? []).map(
			(exception): HistoryEntry => ({
				kind: "exception",
				key: `exception:${exception.id}`,
				date: organizationDate(exception.recordedAt),
				recordedAt: exception.recordedAt,
				exception,
				amended: corrections.some((c) => c.exceptionId === exception.id),
			}),
		),
	];
	if (assignment.departureDeadline)
		entries.push({
			kind: "departure_deadline",
			key: "departure_deadline",
			date: assignment.departureDeadline,
		});
	if (assignment.overdue && assignment.effectiveDeadline)
		entries.push({
			kind: "deadline_passed",
			key: "deadline_passed",
			date: assignment.effectiveDeadline,
		});
	// A milestone closes its day, so it follows that day's recorded events; the
	// deadline passes after the departure that set it.
	const rank = (entry: HistoryEntry) =>
		entry.kind === "deadline_passed"
			? 2
			: entry.kind === "departure_deadline"
				? 1
				: 0;
	return entries.sort((left, right) => {
		if (left.date === null || right.date === null)
			return left.date === right.date ? 0 : left.date === null ? 1 : -1;
		return (
			comparePlainDates(
				parsePlainDate(right.date),
				parsePlainDate(left.date),
			) ||
			rank(right) - rank(left) ||
			("recordedAt" in right && "recordedAt" in left
				? parseInstant(right.recordedAt).epochMilliseconds -
					parseInstant(left.recordedAt).epochMilliseconds
				: 0)
		);
	});
}
