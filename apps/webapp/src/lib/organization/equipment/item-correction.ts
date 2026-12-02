import "server-only";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { db as database } from "@/db";
import { auditLog } from "@/db/schema";
import { equipmentCommand, equipmentItem, equipmentType } from "@/db/schema/equipment";
import { AuditAction } from "@/lib/audit-logger";
import { dateFromInstant, systemClock } from "@/lib/datetime/temporal-core";
import { AuthorizationError } from "@/lib/effect/errors";
import {
	type EquipmentActor,
	equipmentAccess,
	equipmentCoversItem,
	lockEquipmentContext,
} from "./access";
import { type EquipmentItemUpdateOutcome, equipmentItemMaintenanceSchema } from "./contracts";
import {
	type EquipmentTransaction,
	equipmentItemTypeFixed,
	prepareEquipmentTypeForIssuance,
} from "./setup";

const denied = () =>
	new AuthorizationError({
		message: "Correcting this equipment item is not available.",
		resource: "equipment",
		action: "manage",
	});

/**
 * Maintain one item: correct its identifier, serial number and, while it was never
 * issued, its type (#2167), or replace its own accessory list (#2169). Authority is
 * the item's availability authority, decided under the equipment lock: owners,
 * admins and officers whose scope covers the item. Anyone else, another
 * organization's or a missing item, and equipment switched off are an
 * `AuthorizationError`; everything else is a refusal outcome.
 */
export async function correctEquipmentItem(
	db: typeof database,
	actor: EquipmentActor,
	input: unknown,
): Promise<EquipmentItemUpdateOutcome> {
	const parsed = equipmentItemMaintenanceSchema.safeParse(input);
	if (!parsed.success) return { ok: false, reason: "invalid_input" };
	const change = parsed.data;
	// Preserve pre-deployment fingerprint shape when optional #2183 fields are omitted or empty.
	const fingerprintChange =
		change.kind === "update_item"
			? {
					kind: change.kind,
					requestId: change.requestId,
					expectedRevision: change.expectedRevision,
					itemId: change.itemId,
					typeId: change.typeId,
					identifier: change.identifier,
					serialNumber: change.serialNumber,
					...(change.usableUntilDate !== undefined
						? { usableUntilDate: change.usableUntilDate }
						: {}),
					...(change.reason ? { reason: change.reason } : {}),
				}
			: change;
	const fingerprint = createHash("sha256")
		.update(JSON.stringify({ actor: actor.userId, change: fingerprintChange }))
		.digest("hex");
	try {
		return await db.transaction(async (tx): Promise<EquipmentItemUpdateOutcome> => {
			await lockEquipmentContext(tx, actor);
			const access = await equipmentAccess(tx, actor);
			if (!access.canManage) throw denied();
			const scope = and(
				eq(equipmentItem.organizationId, actor.organizationId),
				eq(equipmentItem.id, change.itemId),
			);
			const [item] = await tx
				.select({
					row: equipmentItem,
					typeFixed: equipmentItemTypeFixed,
					typeArchivedAt: equipmentType.archivedAt,
				})
				.from(equipmentItem)
				.innerJoin(
					equipmentType,
					and(
						eq(equipmentType.organizationId, equipmentItem.organizationId),
						eq(equipmentType.id, equipmentItem.typeId),
					),
				)
				.where(scope);
			if (!item || !(await equipmentCoversItem(tx, actor, access, change.itemId))) throw denied();
			const [replay] = await tx
				.select()
				.from(equipmentCommand)
				.where(
					and(
						eq(equipmentCommand.organizationId, actor.organizationId),
						eq(equipmentCommand.requestId, change.requestId),
					),
				);
			if (replay)
				return !replay.result
					? { ok: false, reason: "history_removed" }
					: replay.fingerprint === fingerprint && "id" in replay.result
						? replay.result
						: { ok: false, reason: "request_conflict" };
			const current = item.row;
			if (current.revision !== change.expectedRevision)
				return { ok: false, reason: "stale_revision" };
			if (current.archivedAt) return { ok: false, reason: "archived" };
			let before: Record<string, unknown>;
			let after: Record<string, unknown>;
			let auditReason: string | undefined;
			if (change.kind === "set_item_accessories") {
				// An archived type is read-only, and so are its items' accessory lists.
				if (item.typeArchivedAt) return { ok: false, reason: "archived" };
				before = { accessories: current.accessories };
				after = { accessories: change.accessories };
			} else {
				const nextUsableUntilDate =
					change.usableUntilDate === undefined
						? current.usableUntilDate
						: change.usableUntilDate;
				const usableUntilChanged = nextUsableUntilDate !== current.usableUntilDate;
				if (usableUntilChanged && current.status === "retired")
					return { ok: false, reason: "item_retired" };
				const trimmedReason = change.reason?.trim() ?? "";
				if (
					usableUntilChanged &&
					current.usableUntilDate !== null &&
					!trimmedReason
				)
					return { ok: false, reason: "reason_required" };
				if (change.typeId !== current.typeId) {
					if (item.typeFixed) return { ok: false, reason: "type_fixed" };
					const refusal = await changeableTo(tx, actor.organizationId, change.typeId);
					if (refusal) return { ok: false, reason: refusal };
				}
				before = {
					identifier: current.identifier,
					serialNumber: current.serialNumber,
					typeId: current.typeId,
					...(usableUntilChanged
						? { usableUntilDate: current.usableUntilDate }
						: {}),
				};
				after = {
					identifier: change.identifier,
					serialNumber: change.serialNumber || null,
					typeId: change.typeId,
					...(usableUntilChanged
						? { usableUntilDate: nextUsableUntilDate }
						: {}),
				};
				if (trimmedReason) auditReason = trimmedReason;
			}
			const now = systemClock.nowInstant();
			const revision = current.revision + 1;
			await tx
				.update(equipmentItem)
				.set({ ...after, revision, updatedAt: dateFromInstant(now), updatedBy: actor.userId })
				.where(scope);
			await tx.insert(auditLog).values({
				organizationId: actor.organizationId,
				entityType: "equipment_item",
				entityId: current.id,
				performedBy: actor.userId,
				action: AuditAction.EQUIPMENT_ITEM_UPDATED,
				changes: JSON.stringify({
					before,
					after,
					...(auditReason ? { reason: auditReason } : {}),
				}),
			});
			const outcome = { ok: true, id: current.id, revision } as const;
			await tx.insert(equipmentCommand).values({
				organizationId: actor.organizationId,
				requestId: change.requestId,
				fingerprint,
				result: outcome,
				createdAt: dateFromInstant(now),
			});
			return outcome;
		});
	} catch (error) {
		if (identifierTaken(error)) return { ok: false, reason: "identifier_taken" };
		throw error;
	}
}

/** Only another active, individually tracked type of the same organization. */
async function changeableTo(tx: EquipmentTransaction, organizationId: string, typeId: string) {
	const [type] = await tx
		.select({ trackingMode: equipmentType.trackingMode, archivedAt: equipmentType.archivedAt })
		.from(equipmentType)
		.where(and(eq(equipmentType.organizationId, organizationId), eq(equipmentType.id, typeId)));
	if (!type) return "not_found" as const;
	if (type.archivedAt) return "archived" as const;
	if (type.trackingMode !== "individual") return "individual_required" as const;
	// Fixes the target type's tracking mode, as registering an item does.
	// A registered item implies a policy, so only the type checks above can refuse.
	const prepared = await prepareEquipmentTypeForIssuance(tx, { organizationId, typeId });
	return prepared.ok ? null : ("not_found" as const);
}

function identifierTaken(error: unknown) {
	const cause = error && typeof error === "object" && "cause" in error ? error.cause : error;
	return (
		!!cause &&
		typeof cause === "object" &&
		"code" in cause &&
		cause.code === "23505" &&
		"constraint" in cause &&
		cause.constraint === "equipment_item_identifier_org_unique"
	);
}
