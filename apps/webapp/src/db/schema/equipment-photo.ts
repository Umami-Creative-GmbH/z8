import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { user } from "../auth-schema";
import { equipmentItem, equipmentType } from "./equipment";

/**
 * Equipment photos (#2104). The upload ledger is the durable object identity: it
 * has no type, item or organization foreign key, so cleanup work survives the
 * cascades that delete a photo, and removing a photo leaves its object queued
 * for deletion here. A photo belongs to exactly one type or one item.
 */
export const equipmentPhotoUpload = pgTable(
	"equipment_photo_upload",
	{
		id: uuid("id").primaryKey(),
		organizationId: text("organization_id").notNull(),
		typeId: uuid("type_id"),
		itemId: uuid("item_id"),
		uploadedBy: text("uploaded_by").references(() => user.id, {
			onDelete: "set null",
		}),
		uploadOrder: integer("upload_order").notNull(),
		storageKey: text("storage_key").notNull(),
		storageBucket: text("storage_bucket"),
		storageVersionId: text("storage_version_id"),
		status: text("status")
			.$type<"pending" | "attached" | "cleanup_required" | "cleaned">()
			.notNull()
			.default("pending"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
		attempts: integer("attempts").notNull().default(0),
		lastError: text("last_error"),
	},
	(t) => [
		unique("equipment_photo_upload_storage_unique").on(t.storageKey),
		unique("equipment_photo_upload_identity_unique").on(t.id, t.organizationId),
		index("equipment_photo_upload_cleanup_idx").on(t.status, t.nextAttemptAt),
		check(
			"equipment_photo_upload_status_check",
			sql`${t.status} in ('pending','attached','cleanup_required','cleaned')`,
		),
		check("equipment_photo_upload_subject_check", sql`num_nonnulls(${t.typeId}, ${t.itemId}) = 1`),
	],
);

export const equipmentPhoto = pgTable(
	"equipment_photo",
	{
		id: uuid("id").primaryKey(),
		organizationId: text("organization_id").notNull(),
		typeId: uuid("type_id"),
		itemId: uuid("item_id"),
		/** The item photo shown wherever the item appears; types have one photo and no cover. */
		isCover: boolean("is_cover").notNull().default(false),
		uploadedBy: text("uploaded_by").references(() => user.id, {
			onDelete: "set null",
		}),
		uploadOrder: integer("upload_order").notNull(),
		storageKey: text("storage_key").notNull(),
		storageBucket: text("storage_bucket").notNull(),
		storageVersionId: text("storage_version_id"),
		width: integer("width").notNull(),
		height: integer("height").notNull(),
		sizeBytes: integer("size_bytes").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		foreignKey({
			name: "equipment_photo_upload_fk",
			columns: [t.id, t.organizationId],
			foreignColumns: [equipmentPhotoUpload.id, equipmentPhotoUpload.organizationId],
		}),
		foreignKey({
			name: "equipment_photo_type_fk",
			columns: [t.typeId, t.organizationId],
			foreignColumns: [equipmentType.id, equipmentType.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_photo_item_fk",
			columns: [t.itemId, t.organizationId],
			foreignColumns: [equipmentItem.id, equipmentItem.organizationId],
		}).onDelete("cascade"),
		unique("equipment_photo_storage_unique").on(t.storageKey),
		uniqueIndex("equipment_photo_one_per_type")
			.on(t.organizationId, t.typeId)
			.where(sql`${t.typeId} is not null`),
		uniqueIndex("equipment_photo_one_cover_per_item")
			.on(t.organizationId, t.itemId)
			.where(sql`${t.isCover}`),
		index("equipment_photo_item_idx").on(t.organizationId, t.itemId),
		check("equipment_photo_subject_check", sql`num_nonnulls(${t.typeId}, ${t.itemId}) = 1`),
		check("equipment_photo_cover_check", sql`not ${t.isCover} or ${t.itemId} is not null`),
		check(
			"equipment_photo_dimensions_check",
			sql`${t.width} between 1 and 2560 and ${t.height} between 1 and 2560 and ${t.sizeBytes} > 0`,
		),
	],
);
