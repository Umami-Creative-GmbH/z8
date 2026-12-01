import "server-only";
import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import {
	equipmentCustodyReceipt,
	equipmentItem,
	equipmentItemReadinessEvent,
	equipmentType,
} from "@/db/schema/equipment";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import type {
	EquipmentChange,
	EquipmentOutcome,
	EquipmentReadinessItemView,
} from "./contracts";
import { type EquipmentTransaction, equipmentItemTypeFixed } from "./setup";
import { isExpiringSoon, isPastUsableUntil } from "./usable-until";

type ReadinessChange = Extract<
	EquipmentChange,
	{ kind: "clear_item" | "mark_item_unavailable" | "retire_item" }
>;

/** Called only by the shared authorized, locked, replay-protected command transaction. */
export async function applyItemReadiness(
	tx: EquipmentTransaction,
	actor: { organizationId: string; userId: string },
	change: ReadinessChange,
	recordedAt: Date,
): Promise<EquipmentOutcome> {
	const scope = and(
		eq(equipmentItem.organizationId, actor.organizationId),
		eq(equipmentItem.id, change.itemId),
	);
	const [item] = await tx.select().from(equipmentItem).where(scope);
	if (!item) return { ok: false, reason: "not_found" };
	if (item.revision !== change.expectedRevision)
		return { ok: false, reason: "stale_revision" };
	if (item.status === "retired") return { ok: false, reason: "item_retired" };
	if (change.kind === "clear_item" && item.inCustody)
		return { ok: false, reason: "item_in_custody" };
	if (item.archivedAt) return { ok: false, reason: "archived" };
	const status =
		change.kind === "clear_item"
			? "available"
			: change.kind === "retire_item"
				? "retired"
				: "unavailable";
	if (item.status === status)
		return { ok: false, reason: "readiness_unchanged" };
	const revision = item.revision + 1;
	await tx
		.update(equipmentItem)
		.set({ status, revision, updatedAt: recordedAt, updatedBy: actor.userId })
		.where(scope);
	await tx.insert(equipmentItemReadinessEvent).values({
		organizationId: actor.organizationId,
		itemId: item.id,
		itemRevision: revision,
		kind:
			change.kind === "clear_item"
				? "clearance"
				: status === "retired"
					? "retired"
					: "unavailable",
		actorId: actor.userId,
		recordedAt,
	});
	return { ok: true, id: item.id, revision };
}

/** Nonpersonal item controls are exposed only inside the staff read boundary. */
export async function readItemReadiness(
	tx: EquipmentTransaction,
	organizationId: string,
	today: Temporal.PlainDate,
	itemScope?: SQL<boolean>,
	actorUserId?: string,
	wholeOrganization = false,
): Promise<EquipmentReadinessItemView[]> {
	const items = await tx
		.select({
			item: equipmentItem,
			typeName: equipmentType.name,
			typeArchivedAt: equipmentType.archivedAt,
			typeFixed: equipmentItemTypeFixed,
			anonymousHeld: sql<boolean>`not exists(select 1 from equipment_assignment a where a.organization_id=${equipmentItem.organizationId} and a.item_id=${equipmentItem.id} and not a.received)`,
			personalHistoryCleaned: sql<boolean>`exists (select 1 from equipment_item_custody_history h where h.organization_id=${equipmentItem.organizationId} and h.item_id=${equipmentItem.id})`,
		})
		.from(equipmentItem)
		.innerJoin(
			equipmentType,
			and(
				eq(equipmentType.id, equipmentItem.typeId),
				eq(equipmentType.organizationId, equipmentItem.organizationId),
			),
		)
		.where(and(eq(equipmentItem.organizationId, organizationId), itemScope))
		.orderBy(asc(equipmentItem.identifier));
	const events = items.length
		? await tx
				.select({ event: equipmentItemReadinessEvent, actorName: user.name })
				.from(equipmentItemReadinessEvent)
				.leftJoin(user, eq(user.id, equipmentItemReadinessEvent.actorId))
				.where(
					and(
						eq(equipmentItemReadinessEvent.organizationId, organizationId),
						inArray(
							equipmentItemReadinessEvent.itemId,
							items.map(({ item }) => item.id),
						),
					),
				)
				.orderBy(asc(equipmentItemReadinessEvent.itemRevision))
		: [];
	const history = new Map<string, EquipmentReadinessItemView["history"]>();
	for (const { event, actorName } of events) {
		const entries = history.get(event.itemId) ?? [];
		entries.push({
			id: event.id,
			kind: event.kind,
			actorId: event.actorId,
			actorName,
			recordedAt: instantFromDate(event.recordedAt).toString(),
		});
		history.set(event.itemId, entries);
	}
	const receipts =
		items.length && wholeOrganization
			? await tx
					.select()
					.from(equipmentCustodyReceipt)
					.where(
						and(
							eq(equipmentCustodyReceipt.organizationId, organizationId),
							inArray(
								equipmentCustodyReceipt.itemId,
								items.map(({ item }) => item.id),
							),
						),
					)
					.orderBy(desc(equipmentCustodyReceipt.itemRevision))
			: [];
	const receiptActorIds = [
		...new Set(
			receipts
				.flatMap((r) => [r.proposedBy, r.confirmedBy])
				.filter((id): id is string => !!id),
		),
	];
	const receiptActors = receiptActorIds.length
		? await tx
				.select({ id: user.id, name: user.name })
				.from(user)
				.where(inArray(user.id, receiptActorIds))
		: [];
	const actorNames = new Map(
		receiptActors.map((actor) => [actor.id, actor.name]),
	);
	return items.map(
		({
			item,
			typeName,
			typeArchivedAt,
			typeFixed,
			personalHistoryCleaned,
			anonymousHeld,
		}) => {
			const receipt = receipts.find(
				(r) =>
					r.itemId === item.id &&
					(r.confirmedAt || r.itemRevision === item.revision),
			);
			return {
				canProposeCustodyReceipt:
					wholeOrganization &&
					item.inCustody &&
					personalHistoryCleaned &&
					anonymousHeld,
				custodyReceipt: receipt
					? {
							id: receipt.id,
							actualDate: receipt.actualDate,
							condition: receipt.condition,
							proposedBy: receipt.proposedBy,
							proposedByName: receipt.proposedBy
								? (actorNames.get(receipt.proposedBy) ?? null)
								: null,
							confirmedByName: receipt.confirmedBy
								? (actorNames.get(receipt.confirmedBy) ?? null)
								: null,
							proposedAt: instantFromDate(receipt.proposedAt).toString(),
							confirmedBy: receipt.confirmedBy,
							confirmedAt: receipt.confirmedAt
								? instantFromDate(receipt.confirmedAt).toString()
								: null,
							canConfirm:
								!receipt.confirmedAt &&
								!!receipt.proposedBy &&
								receipt.proposedBy !== actorUserId &&
								item.inCustody,
						}
					: undefined,
				personalHistoryCleaned,
				id: item.id,
				typeId: item.typeId,
				typeName,
				typeArchived: typeArchivedAt !== null,
				identifier: item.identifier,
				serialNumber: item.serialNumber,
				usableUntilDate: item.usableUntilDate,
				pastUsableUntil: isPastUsableUntil(item.usableUntilDate, today),
				expiringSoon:
					!item.archivedAt &&
					item.status !== "retired" &&
					isExpiringSoon(item.usableUntilDate, today),
				accessories: item.accessories,
				status: item.status,
				inCustody: item.inCustody,
				archived: !!item.archivedAt,
				typeFixed,
				revision: item.revision,
				canClear:
					!item.archivedAt && !item.inCustody && item.status === "unavailable",
				canMarkUnavailable: !item.archivedAt && item.status === "available",
				canRetire: !item.archivedAt && item.status !== "retired",
				history: history.get(item.id) ?? [],
			};
		},
	);
}
