import "server-only";
import { and, between, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { member, organization, user } from "@/db/auth-schema";
import { employee, notificationPreference } from "@/db/schema";
import {
	equipmentAssignment,
	equipmentItem,
	equipmentOfficerGrant,
	equipmentType,
} from "@/db/schema/equipment";
import { equipmentUsableUntilReminderDelivery } from "@/db/schema/equipment-reminders";
import { isReservedEmail } from "@/lib/auth/reserved-email";
import {
	type Clock,
	dateFromInstant,
	type Instant,
	parsePlainDate,
} from "@/lib/datetime/temporal-core";
import { translatedContent } from "@/lib/notifications/notification-copy";
import { notificationParam } from "@/lib/notifications/notification-params";
import {
	deliverNotificationToChannel,
	insertInAppNotification,
	loadNotificationChannelAvailability,
} from "@/lib/notifications/notification-service";
import {
	type CreateNotificationParams,
	isChannelEnabledByDefault,
	NOTIFICATION_CHANNELS,
	type NotificationChannel,
} from "@/lib/notifications/types";
import { resolveOrganizationTimezone } from "@/lib/timezone/resolve-timezone";
import {
	equipmentAssignmentScope,
	equipmentWorkerAccess,
	lockEquipmentContext,
} from "./access";
import type { EquipmentTransaction } from "./setup";

export type EquipmentUsableUntilOccasion = "30_days_before" | "on_date";

type Delivery = typeof equipmentUsableUntilReminderDelivery.$inferSelect;
type Holder = { id: string; userId: string };

const enabledItemOrganization = and(
	eq(organization.id, equipmentItem.organizationId),
	eq(organization.equipmentEnabled, true),
);

const openItemAssignment = and(
	eq(equipmentAssignment.organizationId, equipmentItem.organizationId),
	eq(equipmentAssignment.itemId, equipmentItem.id),
	eq(equipmentAssignment.received, false),
);

const assignmentHolder = and(
	eq(employee.organizationId, equipmentAssignment.organizationId),
	eq(employee.id, equipmentAssignment.employeeId),
);

async function readUsableUntilOccasion(
	tx: EquipmentTransaction,
	organizationId: string,
	itemId: string,
	now: Instant,
) {
	const [row] = await tx
		.select({
			item: equipmentItem,
			typeName: equipmentType.name,
			timezone: organization.timezone,
			equipmentEnabled: organization.equipmentEnabled,
			activeAssignment: {
				id: equipmentAssignment.id,
				employeeId: equipmentAssignment.employeeId,
			},
			holderUserId: employee.userId,
		})
		.from(equipmentItem)
		.innerJoin(organization, eq(organization.id, equipmentItem.organizationId))
		.innerJoin(
			equipmentType,
			and(
				eq(equipmentType.id, equipmentItem.typeId),
				eq(equipmentType.organizationId, equipmentItem.organizationId),
			),
		)
		.leftJoin(equipmentAssignment, openItemAssignment)
		.leftJoin(employee, assignmentHolder)
		.where(
			and(
				eq(equipmentItem.organizationId, organizationId),
				eq(equipmentItem.id, itemId),
			),
		);
	if (
		!row ||
		!row.equipmentEnabled ||
		row.item.archivedAt !== null ||
		row.item.status === "retired" ||
		!row.item.usableUntilDate
	)
		return null;
	const timezone = resolveOrganizationTimezone(row.timezone).timezone;
	const today = now.toZonedDateTimeISO(timezone).toPlainDate();
	const daysUntil = today.until(parsePlainDate(row.item.usableUntilDate), {
		largestUnit: "days",
	}).days;
	const occasion: EquipmentUsableUntilOccasion | null =
		daysUntil === 30 ? "30_days_before" : daysUntil === 0 ? "on_date" : null;
	if (!occasion) return null;
	const activeAssignment =
		row.item.inCustody && row.activeAssignment?.employeeId
			? row.activeAssignment
			: null;
	const activeAssignmentId = activeAssignment?.id ?? null;
	const holderUserId = activeAssignment ? (row.holderUserId ?? null) : null;
	return {
		item: row.item,
		typeName: row.typeName,
		timezone,
		usableUntilDate: row.item.usableUntilDate,
		occasion,
		activeAssignmentId,
		holderUserId,
	};
}
type UsableUntilOccasion = NonNullable<
	Awaited<ReturnType<typeof readUsableUntilOccasion>>
>;

/**
 * Staff-only recipient routing (#2186):
 * - Held with a retained assignment: covering equipment officers for that assignment,
 *   falling back to accessible owners/admins.
 * - Unheld or held without a retained personal assignment: whole-organization equipment
 *   officers, falling back to accessible owners/admins.
 * Holders and managers without staff authority are never notified.
 */
async function usableUntilStaffRecipients(
	tx: EquipmentTransaction,
	organizationId: string,
	activeAssignmentId: string | null,
	holderUserId: string | null,
	now: Instant,
) {
	const candidates = await tx
		.select({ userId: member.userId, email: user.email })
		.from(member)
		.innerJoin(user, eq(user.id, member.userId))
		.where(
			and(
				eq(member.organizationId, organizationId),
				eq(member.status, "approved"),
			),
		);
	const officers: string[] = [];
	const administrators: string[] = [];
	for (const candidate of candidates) {
		if (isReservedEmail(candidate.email)) continue;
		// Never notify the current holder, even if they also hold officer or admin authority.
		if (holderUserId && candidate.userId === holderUserId) continue;
		const access = await equipmentWorkerAccess(
			tx,
			{ organizationId, userId: candidate.userId },
			now,
		);
		if (!access?.canManage) continue;
		// Admin scope must not widen a selected officer grant when deciding whether fallback is needed.
		if (access.canAdminister) administrators.push(candidate.userId);
		if (!access.isOfficer || !access.employeeId) continue;
		const [grant] = await tx
			.select()
			.from(equipmentOfficerGrant)
			.where(
				and(
					eq(equipmentOfficerGrant.organizationId, organizationId),
					eq(equipmentOfficerGrant.employeeId, access.employeeId),
					isNull(equipmentOfficerGrant.revokedAt),
				),
			);
		if (!grant) continue;
		if (activeAssignmentId) {
			const [covered] = await tx
				.select({ id: equipmentAssignment.id })
				.from(equipmentAssignment)
				.where(
					and(
						eq(equipmentAssignment.organizationId, organizationId),
						eq(equipmentAssignment.id, activeAssignmentId),
						equipmentAssignmentScope(
							{
								...access,
								all: grant.scope === "all",
								teamIds: grant.teamIds,
								employeeIds: grant.employeeIds,
							},
							sql`equipment_assignment`,
							now,
						),
					),
				);
			if (covered) officers.push(candidate.userId);
		} else if (grant.scope === "all") {
			officers.push(candidate.userId);
		}
	}
	return officers.length ? officers : administrators;
}

async function usableUntilRecipientAllowed(
	tx: EquipmentTransaction,
	occasion: UsableUntilOccasion,
	recipientUserId: string,
	now: Instant,
) {
	return (
		await usableUntilStaffRecipients(
			tx,
			occasion.item.organizationId,
			occasion.activeAssignmentId,
			occasion.holderUserId,
			now,
		)
	).includes(recipientUserId);
}

function usableUntilReminderParams(
	occasion: UsableUntilOccasion,
	recipientUserId: string,
): CreateNotificationParams {
	const copy =
		occasion.occasion === "30_days_before"
			? {
					titleKey:
						"common:notifications.content.equipmentUsableUntilUpcoming.title",
					titleDefault: "Equipment usable-until date approaching",
					messageKey:
						"common:notifications.content.equipmentUsableUntilUpcoming.message",
					messageDefault:
						"{typeName} {identifier} is usable until {usableUntilDate} (30 days remaining). Open the item to review or plan a replacement.",
				}
			: {
					titleKey:
						"common:notifications.content.equipmentUsableUntilReached.title",
					titleDefault: "Equipment usable-until date reached",
					messageKey:
						"common:notifications.content.equipmentUsableUntilReached.message",
					messageDefault:
						"{typeName} {identifier} reaches its usable-until date today ({usableUntilDate}). Open the item to review or retire it.",
				};
	const content = translatedContent(copy, {
		typeName: occasion.typeName,
		identifier: occasion.item.identifier,
		usableUntilDate: notificationParam.plainDate(
			parsePlainDate(occasion.usableUntilDate),
		),
	});
	return {
		userId: recipientUserId,
		organizationId: occasion.item.organizationId,
		type: "equipment_usable_until_reminder",
		title: content.title,
		message: content.message,
		entityType: "equipment_item",
		entityId: occasion.item.id,
		actionUrl: `/equipment/items/${occasion.item.id}`,
		idempotencyKey: `equipment_usable_until:${occasion.item.id}:${occasion.usableUntilDate}:${occasion.timezone}:${occasion.occasion}:${recipientUserId}`,
		metadata: { i18n: content.i18n, itemId: occasion.item.id },
	};
}

async function channelEnabled(
	tx: EquipmentTransaction,
	userId: string,
	channel: NotificationChannel,
) {
	const [preference] = await tx
		.select({ enabled: notificationPreference.enabled })
		.from(notificationPreference)
		.where(
			and(
				eq(notificationPreference.userId, userId),
				eq(
					notificationPreference.notificationType,
					"equipment_usable_until_reminder",
				),
				eq(notificationPreference.channel, channel),
			),
		);
	return (
		preference?.enabled ??
		isChannelEnabledByDefault("equipment_usable_until_reminder", channel)
	);
}

async function lockContext(
	tx: EquipmentTransaction,
	organizationId: string,
	userId: string,
	holder: Holder | null,
) {
	await lockEquipmentContext(
		tx,
		{ organizationId, userId },
		holder ?? undefined,
	);
}

const deliveryWhere = (delivery: Pick<Delivery, "id" | "organizationId">) =>
	and(
		eq(
			equipmentUsableUntilReminderDelivery.organizationId,
			delivery.organizationId,
		),
		eq(equipmentUsableUntilReminderDelivery.id, delivery.id),
	);

async function prepareUsableUntil(
	tx: EquipmentTransaction,
	delivery: Delivery,
	now: Instant,
) {
	const current = await readUsableUntilOccasion(
		tx,
		delivery.organizationId,
		delivery.itemId,
		now,
	);
	if (
		!current ||
		current.usableUntilDate !== delivery.usableUntilDate ||
		current.timezone !== delivery.timezone ||
		current.occasion !== delivery.occasion ||
		!(await usableUntilRecipientAllowed(
			tx,
			current,
			delivery.recipientUserId,
			now,
		))
	) {
		await tx
			.update(equipmentUsableUntilReminderDelivery)
			.set({ state: "obsolete" })
			.where(deliveryWhere(delivery));
		return null;
	}
	if (!(await channelEnabled(tx, delivery.recipientUserId, delivery.channel))) {
		await tx
			.update(equipmentUsableUntilReminderDelivery)
			.set({ state: "suppressed" })
			.where(deliveryWhere(delivery));
		return null;
	}
	return usableUntilReminderParams(current, delivery.recipientUserId);
}

export function listEquipmentUsableUntilReminderCandidates(now?: Instant) {
	// Any IANA timezone's local date is within +/- 1 calendar day of UTC, so a
	// 3-day window around UTC today and UTC today + 30 never misses an occasion.
	const dateWindow = now
		? (() => {
				const utcToday = now.toZonedDateTimeISO("UTC").toPlainDate();
				return or(
					between(
						equipmentItem.usableUntilDate,
						utcToday.subtract({ days: 1 }).toString(),
						utcToday.add({ days: 1 }).toString(),
					),
					between(
						equipmentItem.usableUntilDate,
						utcToday.add({ days: 29 }).toString(),
						utcToday.add({ days: 31 }).toString(),
					),
				);
			})()
		: undefined;
	return db
		.select({
			id: equipmentItem.id,
			organizationId: equipmentItem.organizationId,
			holderEmployeeId: employee.id,
			holderUserId: employee.userId,
		})
		.from(equipmentItem)
		.innerJoin(organization, enabledItemOrganization)
		.leftJoin(equipmentAssignment, openItemAssignment)
		.leftJoin(employee, assignmentHolder)
		.where(
			and(
				isNull(equipmentItem.archivedAt),
				ne(equipmentItem.status, "retired"),
				isNotNull(equipmentItem.usableUntilDate),
				...(dateWindow ? [dateWindow] : []),
			),
		);
}

/**
 * Staff-only usable-until reminders (#2186): fires at exactly 30 calendar days before
 * and on `usable_until_date` in the organization's timezone, with no backfill and
 * durable per-(item, usable_until_date, timezone, occasion, recipient, channel) dedup.
 */
export async function runEquipmentUsableUntilReminders(clock: Clock) {
	const items = await listEquipmentUsableUntilReminderCandidates(
		clock.nowInstant(),
	);
	const result = { inAppCreated: 0, externalSent: 0, externalFailed: 0 };
	for (const item of items) {
		const { organizationId } = item;
		const holder: Holder | null =
			item.holderEmployeeId && item.holderUserId
				? { id: item.holderEmployeeId, userId: item.holderUserId }
				: null;
		// Discovery grants no authority. Each recipient is checked again under locks.
		const candidates = await db.transaction(async (tx) => {
			const now = clock.nowInstant();
			const occasion = await readUsableUntilOccasion(
				tx,
				organizationId,
				item.id,
				now,
			);
			if (!occasion) return [];
			return usableUntilStaffRecipients(
				tx,
				organizationId,
				occasion.activeAssignmentId,
				occasion.holderUserId,
				now,
			);
		});
		for (const userId of candidates)
			await db.transaction(async (tx) => {
				await lockContext(tx, organizationId, userId, holder);
				const now = clock.nowInstant();
				const occasion = await readUsableUntilOccasion(
					tx,
					organizationId,
					item.id,
					now,
				);
				if (
					!occasion ||
					!(await usableUntilRecipientAllowed(tx, occasion, userId, now))
				)
					return;
				for (const channel of NOTIFICATION_CHANNELS)
					await tx
						.insert(equipmentUsableUntilReminderDelivery)
						.values({
							organizationId,
							itemId: item.id,
							usableUntilDate: occasion.usableUntilDate,
							timezone: occasion.timezone,
							occasion: occasion.occasion,
							recipientUserId: userId,
							channel,
							createdAt: dateFromInstant(now),
						})
						.onConflictDoNothing();
			});
	}

	// Pending deliveries still need a locked recheck if the item was archived, retired or edited.
	const pending = await db
		.select({
			delivery: equipmentUsableUntilReminderDelivery,
			holderEmployeeId: employee.id,
			holderUserId: employee.userId,
		})
		.from(equipmentUsableUntilReminderDelivery)
		.innerJoin(
			equipmentItem,
			and(
				eq(equipmentItem.id, equipmentUsableUntilReminderDelivery.itemId),
				eq(
					equipmentItem.organizationId,
					equipmentUsableUntilReminderDelivery.organizationId,
				),
			),
		)
		.innerJoin(organization, enabledItemOrganization)
		.leftJoin(equipmentAssignment, openItemAssignment)
		.leftJoin(employee, assignmentHolder)
		.where(eq(equipmentUsableUntilReminderDelivery.state, "pending"));
	for (const row of pending) {
		const { delivery } = row;
		const { organizationId } = delivery;
		const holder: Holder | null =
			row.holderEmployeeId && row.holderUserId
				? { id: row.holderEmployeeId, userId: row.holderUserId }
				: null;
		const claimed = await db.transaction(async (tx) => {
			await lockContext(tx, organizationId, delivery.recipientUserId, holder);
			const [live] = await tx
				.select()
				.from(equipmentUsableUntilReminderDelivery)
				.where(deliveryWhere(delivery));
			if (live?.state !== "pending") return false;
			const now = clock.nowInstant();
			const params = await prepareUsableUntil(tx, live, now);
			if (!params) return false;
			if (delivery.channel === "in_app") {
				const inserted = await insertInAppNotification(params, tx);
				await tx
					.update(equipmentUsableUntilReminderDelivery)
					.set({ state: "sent", sentAt: dateFromInstant(now) })
					.where(deliveryWhere(delivery));
				if (inserted.kind === "created") result.inAppCreated++;
				return false;
			}
			// Commit before transport: ambiguous sends are never retried.
			await tx
				.update(equipmentUsableUntilReminderDelivery)
				.set({ state: "attempted" })
				.where(deliveryWhere(delivery));
			return true;
		});
		if (!claimed || delivery.channel === "in_app") continue;
		const channel = delivery.channel;
		await db.transaction(async (tx) => {
			await lockContext(tx, organizationId, delivery.recipientUserId, holder);
			const now = clock.nowInstant();
			const params = await prepareUsableUntil(tx, delivery, now);
			if (!params) return;
			try {
				const available = await loadNotificationChannelAvailability(
					organizationId,
					{ durable: true },
				);
				const state = available[channel]
					? await deliverNotificationToChannel(channel, params, null, {
							durable: true,
						})
					: "unavailable";
				await tx
					.update(equipmentUsableUntilReminderDelivery)
					.set({
						state,
						sentAt: state === "sent" ? dateFromInstant(now) : null,
					})
					.where(deliveryWhere(delivery));
				if (state === "sent") result.externalSent++;
			} catch {
				result.externalFailed++;
			}
		});
	}
	return result;
}
