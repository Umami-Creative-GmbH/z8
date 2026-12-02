import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Temporal } from "temporal-polyfill";
import type { db as database } from "@/db";
import { organization } from "@/db/auth-schema";
import {
	equipmentItem,
	equipmentPolicy,
	equipmentSetupCommand,
	equipmentType,
} from "@/db/schema/equipment";
import { dateFromInstant, systemClock } from "@/lib/datetime/temporal-core";
import { AuthorizationError } from "@/lib/effect/errors";
import { lockLifecycleOrganization } from "@/lib/employee-lifecycle/locks";
import {
	holdGuard,
	userConfigurationAccessGuard,
} from "@/lib/time-tracking/work-transaction/ranks";
import { resolveOrganizationTimezone } from "@/lib/timezone/resolve-timezone";
import { type EquipmentActor, equipmentAccess } from "./access";
import {
	type EquipmentItemView,
	type EquipmentSetupChange,
	type EquipmentSetupCommandOutcome,
	type EquipmentSetupDetail,
	type EquipmentSetupDetailInput,
	type EquipmentSetupOutcome,
	type EquipmentSetupView,
	type EquipmentTypeView,
	equipmentSetupChangeSchema,
} from "./contracts";
import {
	allocateEquipmentIdentifiers,
	peekEquipmentIdentifierPreviews,
	peekEquipmentIdentifierPreviewsFromKeys,
	resolveEquipmentIdentifierPrefix,
} from "./identifier-sequence";
import { defaultLifespanFromColumns, isPastUsableUntil } from "./usable-until";

async function setupCalendar(
	db: Pick<typeof database, "select">,
	organizationId: string,
) {
	const [org] = await db
		.select({ timezone: organization.timezone })
		.from(organization)
		.where(eq(organization.id, organizationId));
	const timezone = resolveOrganizationTimezone(org?.timezone).timezone;
	const nowInstant = systemClock.nowInstant();
	return {
		timezone,
		nowInstant,
		today: nowInstant.toZonedDateTimeISO(timezone).toPlainDate(),
	};
}

function typeView(
	type: typeof equipmentType.$inferSelect,
	nextIdentifierPreview: string | null,
): EquipmentTypeView {
	return {
		id: type.id,
		name: type.name,
		trackingMode: type.trackingMode,
		defaultReturnRequired: type.defaultReturnRequired,
		identifierPrefix: type.identifierPrefix,
		nextIdentifierPreview,
		defaultLifespan: defaultLifespanFromColumns(
			type.defaultLifespanValue,
			type.defaultLifespanUnit,
		),
		accessories: type.accessoryDefaults,
		revision: type.revision,
		used: type.usedAt !== null,
		archived: type.archivedAt !== null,
	};
}
/**
 * Whether an item was ever issued, which fixes its type (#2167): a retained
 * assignment, nonpersonal custody history or a latest handover date. The last two
 * survive retention cleanup, so an item that was issued once keeps its type.
 */
// The outer columns are written table-qualified: in a single-table select Drizzle
// renders column references bare, and inside the subqueries a bare "id" would
// bind to the assignment or history row instead of the item. Every caller
// selects from the unaliased `equipment_item` table.
export const equipmentItemTypeFixed = sql<boolean>`("equipment_item"."last_handover_date" is not null or "equipment_item"."in_custody"
 or exists (select 1 from equipment_assignment a where a.organization_id = "equipment_item"."organization_id" and a.item_id = "equipment_item"."id")
 or exists (select 1 from equipment_item_custody_history h where h.organization_id = "equipment_item"."organization_id" and h.item_id = "equipment_item"."id"))`;

function itemView(
	{
		item,
		typeFixed,
	}: {
		item: typeof equipmentItem.$inferSelect;
		typeFixed: boolean;
	},
	today: Temporal.PlainDate,
): EquipmentItemView {
	return {
		typeFixed,
		id: item.id,
		typeId: item.typeId,
		identifier: item.identifier,
		serialNumber: item.serialNumber,
		usableUntilDate: item.usableUntilDate,
		pastUsableUntil: isPastUsableUntil(item.usableUntilDate, today),
		accessories: item.accessories,
		status: item.status,
		inCustody: item.inCustody,
		archived: item.archivedAt !== null,
		revision: item.revision,
	};
}

export async function readEquipmentSetupDetail(
	db: Pick<typeof database, "select">,
	organizationId: string,
	input: EquipmentSetupDetailInput,
): Promise<EquipmentSetupDetail | null> {
	if (input.kind === "type") {
		const [type] = await db
			.select()
			.from(equipmentType)
			.where(
				and(
					eq(equipmentType.organizationId, organizationId),
					eq(equipmentType.id, input.id),
				),
			);
		if (!type) return null;
		let nextIdentifierPreview: string | null = null;
		if (type.trackingMode === "individual" && type.archivedAt === null) {
			const prefix = resolveEquipmentIdentifierPrefix(type.identifierPrefix);
			const previews = await peekEquipmentIdentifierPreviews(db, organizationId, [prefix]);
			nextIdentifierPreview = previews.get(prefix) ?? null;
		}
		return { kind: "type", record: typeView(type, nextIdentifierPreview) };
	}
	const { today } = await setupCalendar(db, organizationId);
	const [item] = await db
		.select({ item: equipmentItem, typeFixed: equipmentItemTypeFixed })
		.from(equipmentItem)
		.where(
			and(
				eq(equipmentItem.organizationId, organizationId),
				eq(equipmentItem.id, input.id),
			),
		);
	return item ? { kind: "item", record: itemView(item, today) } : null;
}

export type EquipmentTransaction = Parameters<
	Parameters<typeof database.transaction>[0]
>[0];
/** Serialize equipment writes. Cross-context writers must take lifecycle locks before this lock. */
export async function lockEquipmentOrganization(
	tx: Pick<EquipmentTransaction, "execute">,
	organizationId: string,
) {
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtextextended(${`equipment:${organizationId}`}, 0))`,
	);
}

export async function readEquipmentSetup(
	db: Pick<typeof database, "select">,
	organizationId: string,
): Promise<EquipmentSetupView> {
	// One after another: `db` may be a transaction, which is one connection, and
	// pg@9 refuses a query while another is executing.
	const { timezone, today } = await setupCalendar(db, organizationId);
	const policies = await db
		.select({
			retentionMonths: equipmentPolicy.retentionMonths,
			revision: equipmentPolicy.revision,
		})
		.from(equipmentPolicy)
		.where(eq(equipmentPolicy.organizationId, organizationId));
	const types = await db
		.select()
		.from(equipmentType)
		.where(eq(equipmentType.organizationId, organizationId))
		.orderBy(asc(equipmentType.name), asc(equipmentType.id));
	const items = await db
		.select({ item: equipmentItem, typeFixed: equipmentItemTypeFixed })
		.from(equipmentItem)
		.where(eq(equipmentItem.organizationId, organizationId))
		.orderBy(asc(equipmentItem.identifier), asc(equipmentItem.id));
	const activeIndividualPrefixes = types
		.filter((type) => type.trackingMode === "individual" && type.archivedAt === null)
		.map((type) => resolveEquipmentIdentifierPrefix(type.identifierPrefix));
	const previews = await peekEquipmentIdentifierPreviewsFromKeys(
		db,
		organizationId,
		activeIndividualPrefixes,
		items.map((row) => row.item.identifierKey),
	);
	const views = types.map((type) =>
		typeView(
			type,
			type.trackingMode === "individual" && type.archivedAt === null
				? (previews.get(resolveEquipmentIdentifierPrefix(type.identifierPrefix)) ?? null)
				: null,
		),
	);
	return {
		timezone,
		today: today.toString(),
		policy: policies[0] ?? null,
		types: views,
		selectableTypes: views.filter((type) => !type.archived),
		items: items.map((row) => itemView(row, today)),
	};
}

/**
 * Issuance seam: call inside the assignment transaction, after authorizing the actor.
 * Takes the organization lock, requires policy and an active type, and permanently
 * fixes its mode. Copy the returned defaults onto the assignment; never join a live
 * default to interpret an existing agreement. Rollback undoes the use marker too.
 */
export async function prepareEquipmentTypeForIssuance(
	tx: EquipmentTransaction,
	input: { organizationId: string; typeId: string },
) {
	await lockEquipmentOrganization(tx, input.organizationId);
	const [policy] = await tx
		.select()
		.from(equipmentPolicy)
		.where(eq(equipmentPolicy.organizationId, input.organizationId));
	if (!policy) return { ok: false, reason: "policy_required" } as const;
	const [type] = await tx
		.select()
		.from(equipmentType)
		.where(
			and(
				eq(equipmentType.organizationId, input.organizationId),
				eq(equipmentType.id, input.typeId),
			),
		);
	if (!type) return { ok: false, reason: "not_found" } as const;
	if (type.archivedAt) return { ok: false, reason: "archived" } as const;
	if (!type.usedAt)
		await tx
			.update(equipmentType)
			.set({
				usedAt: dateFromInstant(systemClock.nowInstant()),
				revision: type.revision + 1,
			})
			.where(
				and(
					eq(equipmentType.id, type.id),
					eq(equipmentType.organizationId, input.organizationId),
				),
			);
	return {
		ok: true,
		typeId: type.id,
		trackingMode: type.trackingMode,
		defaultReturnRequired: type.defaultReturnRequired,
		/** Optional custom prefix for server-generated identifiers (#2180). */
		identifierPrefix: type.identifierPrefix,
		/** Copied onto an item registered under this type (#2169). */
		accessoryDefaults: type.accessoryDefaults,
	} as const;
}

function setupFingerprintPayload(change: EquipmentSetupChange) {
	if (change.kind === "register_item") {
		// Preserve exact pre-deployment key shape/order for manual registrations (no `identifierMode`
		// and no `usableUntilDate` when null/omitted), while canonically distinguishing `generate`
		// mode and non-null `usableUntilDate` without hashing generated identifiers.
		const serial =
			change.serialNumber !== undefined
				? { serialNumber: change.serialNumber }
				: {};
		const usableUntil =
			change.usableUntilDate != null
				? { usableUntilDate: change.usableUntilDate }
				: {};
		if (change.identifierMode === "generate") {
			return {
				kind: "register_item" as const,
				requestId: change.requestId,
				typeId: change.typeId,
				identifierMode: "generate" as const,
				...serial,
				...usableUntil,
			};
		}
		return {
			kind: "register_item" as const,
			requestId: change.requestId,
			typeId: change.typeId,
			identifier: change.identifier,
			...serial,
			...usableUntil,
		};
	}
	if (change.kind === "register_items_bulk") {
		return {
			kind: "register_items_bulk" as const,
			requestId: change.requestId,
			typeId: change.typeId,
			count: change.count,
			...(change.usableUntilDate != null
				? { usableUntilDate: change.usableUntilDate }
				: {}),
		};
	}
	return change;
}

export async function applyEquipmentSetupChange<const Input>(
	db: typeof database,
	actor: EquipmentActor,
	input: Input,
): Promise<EquipmentSetupCommandOutcome<Input>> {
	return (await applyAnyEquipmentSetupChange(
		db,
		actor,
		input,
	)) as EquipmentSetupCommandOutcome<Input>;
}

async function applyAnyEquipmentSetupChange(
	db: typeof database,
	actor: EquipmentActor,
	input: unknown,
): Promise<EquipmentSetupOutcome> {
	const parsed = equipmentSetupChangeSchema.safeParse(input);
	if (!parsed.success) return { ok: false, reason: "invalid_input" };
	const change = parsed.data;
	const fingerprint = createHash("sha256")
		.update(JSON.stringify({ actor: actor.userId, change: setupFingerprintPayload(change) }))
		.digest("hex");
	try {
		return await db.transaction(async (tx): Promise<EquipmentSetupOutcome> => {
			// Organization FK inserts must not wait for lifecycle while holding equipment.
			await holdGuard(tx, userConfigurationAccessGuard(actor.userId));
			await lockLifecycleOrganization(tx, actor.organizationId);
			await lockEquipmentOrganization(tx, actor.organizationId);
			if (!(await equipmentAccess(tx, actor)).canAdminister)
				throw new AuthorizationError({
					message: "Equipment setup is not available.",
					resource: "equipment",
					action: "manage",
				});
			const [replay] = await tx
				.select()
				.from(equipmentSetupCommand)
				.where(
					and(
						eq(equipmentSetupCommand.organizationId, actor.organizationId),
						eq(equipmentSetupCommand.requestId, change.requestId),
					),
				);
			if (replay)
				return replay.fingerprint === fingerprint
					? replay.result
					: { ok: false, reason: "request_conflict" };
			const { nowInstant, today } = await setupCalendar(tx, actor.organizationId);
			const now = dateFromInstant(nowInstant);
			const audit = { updatedAt: now, updatedBy: actor.userId };
			let outcome: Extract<EquipmentSetupOutcome, { ok: true }>;
			if (change.kind === "configure_policy") {
				const [policy] = await tx
					.select()
					.from(equipmentPolicy)
					.where(eq(equipmentPolicy.organizationId, actor.organizationId));
				if ((policy?.revision ?? 0) !== change.expectedRevision)
					return { ok: false, reason: "stale_revision" };
				const revision = (policy?.revision ?? 0) + 1;
				await tx
					.insert(equipmentPolicy)
					.values({
						organizationId: actor.organizationId,
						retentionMonths: change.retentionMonths,
						revision,
						...audit,
					})
					.onConflictDoUpdate({
						target: equipmentPolicy.organizationId,
						set: {
							retentionMonths: change.retentionMonths,
							revision,
							...audit,
						},
					});
				outcome = { ok: true, id: actor.organizationId, revision };
			} else if (change.kind === "create_type") {
				const identifierPrefix = change.identifierPrefix ?? null;
				const defaultLifespan = change.defaultLifespan ?? null;
				if (
					change.trackingMode !== "individual" &&
					(identifierPrefix !== null || defaultLifespan !== null)
				)
					return { ok: false, reason: "individual_required" };
				const [type] = await tx
					.insert(equipmentType)
					.values({
						organizationId: actor.organizationId,
						name: change.name,
						trackingMode: change.trackingMode,
						defaultReturnRequired: change.defaultReturnRequired,
						identifierPrefix,
						defaultLifespanValue: defaultLifespan?.value ?? null,
						defaultLifespanUnit: defaultLifespan?.unit ?? null,
						createdBy: actor.userId,
						createdAt: now,
						...audit,
					})
					.returning();
				outcome = { ok: true, id: type.id, revision: type.revision };
			} else if (
				change.kind === "update_type" ||
				change.kind === "archive_type" ||
				change.kind === "set_type_accessories"
			) {
				const where = and(
					eq(equipmentType.organizationId, actor.organizationId),
					eq(equipmentType.id, change.id),
				);
				const [type] = await tx.select().from(equipmentType).where(where);
				if (!type) return { ok: false, reason: "not_found" };
				if (type.revision !== change.expectedRevision)
					return { ok: false, reason: "stale_revision" };
				if (type.archivedAt) return { ok: false, reason: "archived" };
				if (
					change.kind === "update_type" &&
					type.usedAt &&
					type.trackingMode !== change.trackingMode
				)
					return { ok: false, reason: "tracking_mode_fixed" };
				const nextIdentifierPrefix =
					change.kind === "update_type"
						? change.identifierPrefix === undefined
							? type.identifierPrefix
							: change.identifierPrefix
						: type.identifierPrefix;
				const currentDefaultLifespan = defaultLifespanFromColumns(
					type.defaultLifespanValue,
					type.defaultLifespanUnit,
				);
				const nextDefaultLifespan =
					change.kind === "update_type"
						? change.defaultLifespan === undefined
							? currentDefaultLifespan
							: change.defaultLifespan
						: currentDefaultLifespan;
				// Accessories, identifier prefixes, and default lifespans belong with individually tracked types only.
				const individualOnlyRefused =
					change.kind === "set_type_accessories"
						? type.trackingMode !== "individual"
						: change.kind === "update_type" &&
							change.trackingMode !== "individual" &&
							(type.accessoryDefaults.length > 0 ||
								nextIdentifierPrefix !== null ||
								nextDefaultLifespan !== null);
				if (individualOnlyRefused)
					return { ok: false, reason: "individual_required" };
				const [updated] = await tx
					.update(equipmentType)
					.set({
						...(change.kind === "archive_type"
							? { archivedAt: now }
							: change.kind === "set_type_accessories"
								? { accessoryDefaults: change.accessories }
								: {
										name: change.name,
										trackingMode: change.trackingMode,
										defaultReturnRequired: change.defaultReturnRequired,
										identifierPrefix: nextIdentifierPrefix,
										defaultLifespanValue: nextDefaultLifespan?.value ?? null,
										defaultLifespanUnit: nextDefaultLifespan?.unit ?? null,
									}),
						revision: type.revision + 1,
						...audit,
					})
					.where(where)
					.returning();
				outcome = { ok: true, id: updated.id, revision: updated.revision };
			} else if (change.kind === "register_item") {
				const [type] = await tx
					.select()
					.from(equipmentType)
					.where(
						and(
							eq(equipmentType.organizationId, actor.organizationId),
							eq(equipmentType.id, change.typeId),
						),
					);
				if (type && type.trackingMode !== "individual")
					return { ok: false, reason: "individual_required" };
				if (
					change.usableUntilDate &&
					isPastUsableUntil(change.usableUntilDate, today)
				)
					return { ok: false, reason: "usable_until_in_past" };
				const used = await prepareEquipmentTypeForIssuance(tx, {
					organizationId: actor.organizationId,
					typeId: change.typeId,
				});
				if (!used.ok) return used;
				if (used.trackingMode !== "individual")
					return { ok: false, reason: "individual_required" };
				const identifier =
					change.identifierMode === "generate"
						? (
								await allocateEquipmentIdentifiers(tx, {
									organizationId: actor.organizationId,
									prefix: resolveEquipmentIdentifierPrefix(used.identifierPrefix),
									count: 1,
									now,
								})
							)[0]
						: change.identifier!;
				const [item] = await tx
					.insert(equipmentItem)
					.values({
						organizationId: actor.organizationId,
						typeId: change.typeId,
						identifier,
						serialNumber: change.serialNumber || null,
						usableUntilDate: change.usableUntilDate ?? null,
						accessories: used.accessoryDefaults,
						createdBy: actor.userId,
						createdAt: now,
						...audit,
					})
					.returning();
				outcome = {
					ok: true,
					id: item.id,
					revision: item.revision,
					identifier: item.identifier,
				};
			} else if (change.kind === "register_items_bulk") {
				const [type] = await tx
					.select()
					.from(equipmentType)
					.where(
						and(
							eq(equipmentType.organizationId, actor.organizationId),
							eq(equipmentType.id, change.typeId),
						),
					);
				if (type && type.trackingMode !== "individual")
					return { ok: false, reason: "individual_required" };
				if (
					change.usableUntilDate &&
					isPastUsableUntil(change.usableUntilDate, today)
				)
					return { ok: false, reason: "usable_until_in_past" };
				const used = await prepareEquipmentTypeForIssuance(tx, {
					organizationId: actor.organizationId,
					typeId: change.typeId,
				});
				if (!used.ok) return used;
				if (used.trackingMode !== "individual")
					return { ok: false, reason: "individual_required" };
				const identifiers = await allocateEquipmentIdentifiers(tx, {
					organizationId: actor.organizationId,
					prefix: resolveEquipmentIdentifierPrefix(used.identifierPrefix),
					count: change.count,
					now,
				});
				const inserted = await tx
					.insert(equipmentItem)
					.values(
						identifiers.map((identifier) => ({
							organizationId: actor.organizationId,
							typeId: change.typeId,
							identifier,
							serialNumber: null,
							usableUntilDate: change.usableUntilDate ?? null,
							accessories: used.accessoryDefaults,
							createdBy: actor.userId,
							createdAt: now,
							...audit,
						})),
					)
					.returning({
						id: equipmentItem.id,
						identifier: equipmentItem.identifier,
						revision: equipmentItem.revision,
					});
				const byIdentifier = new Map(
					inserted.map((row) => [row.identifier, row]),
				);
				const items = identifiers.map((identifier) => {
					const row = byIdentifier.get(identifier);
					if (!row) throw new Error(`Missing inserted item ${identifier}`);
					return row;
				});
				outcome = { ok: true, items };
			} else {
				const where = and(
					eq(equipmentItem.organizationId, actor.organizationId),
					eq(equipmentItem.id, change.id),
				);
				const [item] = await tx.select().from(equipmentItem).where(where);
				if (!item) return { ok: false, reason: "not_found" };
				if (item.revision !== change.expectedRevision)
					return { ok: false, reason: "stale_revision" };
				if (item.archivedAt) return { ok: false, reason: "archived" };
				const [updated] = await tx
					.update(equipmentItem)
					.set({ archivedAt: now, revision: item.revision + 1, ...audit })
					.where(where)
					.returning();
				outcome = { ok: true, id: updated.id, revision: updated.revision };
			}
			await tx.insert(equipmentSetupCommand).values({
				organizationId: actor.organizationId,
				requestId: change.requestId,
				fingerprint,
				result: outcome,
			});
			return outcome;
		});
	} catch (error) {
		const cause =
			error && typeof error === "object" && "cause" in error
				? error.cause
				: error;
		if (
			cause &&
			typeof cause === "object" &&
			"code" in cause &&
			cause.code === "23505" &&
			"constraint" in cause &&
			cause.constraint === "equipment_item_identifier_org_unique"
		)
			return { ok: false, reason: "identifier_taken" };
		throw error;
	}
}
