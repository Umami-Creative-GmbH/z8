import { type SQL, sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	date,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import {
	employeeDeactivation,
	employeeDeparture,
	employeeEmploymentPeriod,
} from "./employee-lifecycle";
import { EQUIPMENT_CONDITIONS, type EquipmentCondition } from "./equipment-conditions";
import { employee } from "./organization";

/** One equipment accessory (ADR 0016): a name and a positive whole-number quantity. */
export interface EquipmentAccessoryLine {
	name: string;
	quantity: number;
}

export const equipmentPolicy = pgTable(
	"equipment_policy",
	{
		organizationId: text("organization_id")
			.primaryKey()
			.references(() => organization.id, { onDelete: "cascade" }),
		retentionMonths: integer("retention_months").notNull(),
		revision: integer("revision").notNull().default(1),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedBy: text("updated_by").references(() => user.id, {
			onDelete: "set null",
		}),
	},
	(t) => [
		check("equipment_policy_retention_positive", sql`${t.retentionMonths} > 0`),
		check("equipment_policy_revision_positive", sql`${t.revision} > 0`),
	],
);

export const equipmentType = pgTable(
	"equipment_type",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		trackingMode: text("tracking_mode", {
			enum: ["individual", "quantity"],
		}).notNull(),
		defaultReturnRequired: boolean("default_return_required").notNull(),
		/** Optional custom prefix for server-generated equipment identifiers (#2180); individual types only. */
		identifierPrefix: text("identifier_prefix"),
		/** Optional default equipment lifespan (#2182, ADR 0017): prefills usable-until date at registration only. */
		defaultLifespanValue: integer("default_lifespan_value"),
		defaultLifespanUnit: text("default_lifespan_unit", {
			enum: ["days", "months"],
		}),
		/** Default equipment accessories of an individually tracked type (#2169), copied onto each new item. */
		accessoryDefaults: jsonb("accessory_defaults")
			.$type<EquipmentAccessoryLine[]>()
			.notNull()
			.default([]),
		usedAt: timestamp("used_at", { withTimezone: true }),
		archivedAt: timestamp("archived_at", { withTimezone: true }),
		revision: integer("revision").notNull().default(1),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		createdBy: text("created_by").references(() => user.id, {
			onDelete: "set null",
		}),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedBy: text("updated_by").references(() => user.id, {
			onDelete: "set null",
		}),
	},
	(t) => [
		unique("equipment_type_id_org_unique").on(t.id, t.organizationId),
		check(
			"equipment_type_name_check",
			sql`length(btrim(${t.name})) between 1 and 100`,
		),
		check(
			"equipment_type_tracking_check",
			sql`${t.trackingMode} in ('individual', 'quantity')`,
		),
		check("equipment_type_revision_positive", sql`${t.revision} > 0`),
		check(
			"equipment_type_accessory_defaults_array",
			sql`jsonb_typeof(${t.accessoryDefaults}) = 'array'`,
		),
		check(
			"equipment_type_identifier_prefix_check",
			sql`${t.identifierPrefix} is null or (${t.trackingMode} = 'individual' and ${t.identifierPrefix} collate "C" ~ '^[A-Z0-9]([A-Z0-9-]{0,18}[A-Z0-9])?$')`,
		),
		check(
			"equipment_type_default_lifespan_check",
			sql`(${t.defaultLifespanValue} is null and ${t.defaultLifespanUnit} is null) or (${t.trackingMode} = 'individual' and ${t.defaultLifespanValue} is not null and ${t.defaultLifespanUnit} is not null and ${t.defaultLifespanValue} > 0 and ((${t.defaultLifespanUnit} = 'days' and ${t.defaultLifespanValue} <= 36500) or (${t.defaultLifespanUnit} = 'months' and ${t.defaultLifespanValue} <= 1200)))`,
		),
	],
);

/**
 * Per-prefix equipment identifier sequence counter (#2180, spec #2179). Stored
 * separately from `equipment_policy` so generating identifiers never bumps policy
 * revision. Nonpersonal organization configuration; cascades with the organization.
 */
export const equipmentIdentifierSequence = pgTable(
	"equipment_identifier_sequence",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		prefix: text("prefix").notNull(),
		lastValue: integer("last_value").notNull().default(0),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.organizationId, t.prefix] }),
		check(
			"equipment_identifier_sequence_prefix_check",
			sql`${t.prefix} collate "C" ~ '^[A-Z0-9]([A-Z0-9-]{0,18}[A-Z0-9])?$'`,
		),
		check(
			"equipment_identifier_sequence_last_value_nonnegative",
			sql`${t.lastValue} >= 0`,
		),
	],
);

/** Identity reservations have no soft-delete filter: archival/retirement never frees a key. */
export const equipmentItem = pgTable(
	"equipment_item",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		typeId: uuid("type_id").notNull(),
		identifier: text("identifier").notNull(),
		identifierKey: text("identifier_key")
			.notNull()
			.generatedAlwaysAs(
				(): SQL =>
					sql`lower(regexp_replace(${equipmentItem.identifier}, '^[[:space:]]+|[[:space:]]+$', '', 'g'))`,
			),
		serialNumber: text("serial_number"),
		/** Optional organization-local calendar date marking the last day this item may be issued (#2182, ADR 0017). */
		usableUntilDate: date("usable_until_date"),
		/** The item's own equipment accessories (#2169); changes affect only future handouts. */
		accessories: jsonb("accessories").$type<EquipmentAccessoryLine[]>().notNull().default([]),
		/** Nonpersonal custody survives deletion of retained employee history. */
		inCustody: boolean("in_custody").notNull().default(false),
		lastHandoverDate: date("last_handover_date"),
		status: text("status", { enum: ["available", "unavailable", "retired"] })
			.notNull()
			.default("available"),
		archivedAt: timestamp("archived_at", { withTimezone: true }),
		revision: integer("revision").notNull().default(1),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		createdBy: text("created_by").references(() => user.id, {
			onDelete: "set null",
		}),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedBy: text("updated_by").references(() => user.id, {
			onDelete: "set null",
		}),
	},
	(t) => [
		unique("equipment_item_id_org_unique").on(t.id, t.organizationId),
		unique("equipment_item_id_org_type_unique").on(
			t.id,
			t.organizationId,
			t.typeId,
		),
		uniqueIndex("equipment_item_identifier_org_unique").on(
			t.organizationId,
			t.identifierKey,
		),
		index("equipment_item_usable_until_idx")
			.on(t.organizationId, t.usableUntilDate)
			.where(sql`${t.usableUntilDate} is not null`),
		foreignKey({
			name: "equipment_item_type_org_fk",
			columns: [t.typeId, t.organizationId],
			foreignColumns: [equipmentType.id, equipmentType.organizationId],
		}),
		check(
			"equipment_item_identifier_check",
			sql`length(${t.identifierKey}) between 1 and 100`,
		),
		check(
			"equipment_item_serial_check",
			sql`${t.serialNumber} is null or length(${t.serialNumber}) between 1 and 200`,
		),
		check(
			"equipment_item_status_check",
			sql`${t.status} in ('available', 'unavailable', 'retired')`,
		),
		check("equipment_item_revision_positive", sql`${t.revision} > 0`),
		check("equipment_item_accessories_array", sql`jsonb_typeof(${t.accessories}) = 'array'`),
	],
);

/** Nonpersonal replay result stored on `equipment_setup_command` (#2180, #2184). */
export type EquipmentSetupCommandResult =
	| { ok: true; id: string; revision: number; identifier?: string }
	| {
			ok: true;
			items: { id: string; identifier: string; revision: number }[];
	  };

/** Stores only a command digest and nonpersonal result, never the submitted free text. */
export const equipmentSetupCommand = pgTable(
	"equipment_setup_command",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		requestId: uuid("request_id").notNull(),
		fingerprint: text("fingerprint").notNull(),
		result: jsonb("result").$type<EquipmentSetupCommandResult>().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.organizationId, t.requestId] })],
);

/**
 * One handout line as it was handed over (#2168): the type, identity and return
 * terms at issue. A later type rename, item correction, issue correction or
 * departure-derived deadline never rewrites it, so a reprint matches the signed copy.
 */
export type EquipmentHandoutLine = {
	typeName: string;
	identifier: string | null;
	serialNumber: string | null;
	/** The item's usable-until date at issue (#2185, ADR 0017); absent on legacy or quantity lines. */
	usableUntilDate?: string | null;
	returnRequired: boolean;
	explicitDeadline: string | null;
	/** The departure-derived deadline already in force at issue, else null. */
	departureDeadline: string | null;
	/** Its index among the handout's lines (#2174); absent on a one-line handout. */
	position?: number;
};

/**
 * One physical exchange in which one employee receives equipment on one date
 * (#2168, spec #2165). Each assignment it issued references it. Like its
 * assignments it is personal history: retention deletes it with its last one.
 */
export const equipmentHandout = pgTable(
	"equipment_handout",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id"),
		employmentPeriodId: uuid("employment_period_id"),
		/** Organization-local calendar date; null only for a historical entry with an unknown date. */
		handoutDate: date("handout_date"),
		issuedBy: text("issued_by").references(() => user.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		/** How many lines it issued, so its PDF can say when retention removed some. */
		lineCount: integer("line_count").notNull().default(1),
	},
	(t) => [
		unique("equipment_handout_id_org_unique").on(t.id, t.organizationId),
		check("equipment_handout_line_count_positive", sql`${t.lineCount} > 0`),
		foreignKey({
			name: "equipment_handout_employee_org_fk",
			columns: [t.employeeId, t.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_handout_period_org_employee_fk",
			columns: [t.employmentPeriodId, t.organizationId, t.employeeId],
			foreignColumns: [
				employeeEmploymentPeriod.id,
				employeeEmploymentPeriod.organizationId,
				employeeEmploymentPeriod.employeeId,
			],
		}).onDelete("cascade"),
	],
);

/** An agreement is personal history; it is never the source of item availability. */
export const equipmentAssignment = pgTable(
	"equipment_assignment",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		itemId: uuid("item_id"),
		typeId: uuid("type_id").notNull(),
		quantity: integer("quantity").notNull().default(1),
		receivedQuantity: integer("received_quantity").notNull().default(0),
		lostQuantity: integer("lost_quantity").notNull().default(0),
		/** Physical receipts linked to an already settled exception: exclude their overlap from obligation arithmetic. */
		exceptionReceivedQuantity: integer("exception_received_quantity")
			.notNull()
			.default(0),
		waivedQuantity: integer("waived_quantity").notNull().default(0),
		employeeId: uuid("employee_id"),
		employmentPeriodId: uuid("employment_period_id"),
		returnRequired: boolean("return_required").notNull(),
		explicitDeadline: date("explicit_deadline"),
		departureDeadline: date("departure_deadline"),
		departureId: uuid("departure_id"),
		/** Immutable equipment lineage even when reactivation reopens the employment period. */
		deactivationId: uuid("deactivation_id"),
		received: boolean("received").notNull().default(false),
		lastActivityAt: timestamp("last_activity_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		caseHeld: boolean("case_held").notNull().default(false),
		revision: integer("revision").notNull().default(1),
		/** The handout that issued it. Every issue command sets it; migration 0381 backfilled older rows. */
		handoutId: uuid("handout_id"),
		/** What this line handed over, as issued; its handout PDF prints this, never current master data. */
		handoutLine: jsonb("handout_line").$type<EquipmentHandoutLine>(),
	},
	(t) => [
		unique("equipment_assignment_id_org_unique").on(t.id, t.organizationId),
		foreignKey({
			name: "equipment_assignment_handout_org_fk",
			columns: [t.handoutId, t.organizationId],
			foreignColumns: [equipmentHandout.id, equipmentHandout.organizationId],
		}),
		index("equipment_assignment_handout_idx").on(t.organizationId, t.handoutId),
		foreignKey({
			name: "equipment_assignment_deactivation_org_employee_fk",
			columns: [t.deactivationId, t.organizationId, t.employeeId],
			foreignColumns: [
				employeeDeactivation.id,
				employeeDeactivation.organizationId,
				employeeDeactivation.employeeId,
			],
		}),
		foreignKey({
			name: "equipment_assignment_departure_org_fk",
			columns: [t.departureId, t.organizationId],
			foreignColumns: [employeeDeparture.id, employeeDeparture.organizationId],
		}),
		foreignKey({
			name: "equipment_assignment_type_org_fk",
			columns: [t.typeId, t.organizationId],
			foreignColumns: [equipmentType.id, equipmentType.organizationId],
		}),
		check(
			"equipment_assignment_quantity_check",
			sql`${t.quantity} > 0 and (${t.itemId} is null or ${t.quantity} = 1)`,
		),
		check(
			"equipment_assignment_received_quantity_check",
			sql`${t.receivedQuantity} >= 0 and ${t.receivedQuantity} <= ${t.quantity}`,
		),
		// Mirrors the assignment totals in settlementViolation (lib/organization/equipment/settlement.ts).
		check(
			"equipment_assignment_settlement_check",
			sql`${t.lostQuantity} >= 0 and ${t.waivedQuantity} >= 0 and ${t.exceptionReceivedQuantity} >= 0 and ${t.exceptionReceivedQuantity} <= ${t.receivedQuantity} and ${t.exceptionReceivedQuantity}::bigint <= ${t.lostQuantity}::bigint + ${t.waivedQuantity} and ${t.receivedQuantity}::bigint + ${t.lostQuantity} + ${t.waivedQuantity} - ${t.exceptionReceivedQuantity} <= ${t.quantity} and (${t.returnRequired} or (${t.lostQuantity} = 0 and ${t.waivedQuantity} = 0))`,
		),
		// Mirrors isFullyReceived in lib/organization/equipment/settlement.ts.
		check(
			"equipment_assignment_received_check",
			sql`${t.received} = (${t.receivedQuantity} = ${t.quantity})`,
		),
		uniqueIndex("equipment_assignment_one_holder")
			.on(t.organizationId, t.itemId)
			.where(sql`${t.received} = false`),
		foreignKey({
			name: "equipment_assignment_item_org_fk",
			columns: [t.itemId, t.organizationId, t.typeId],
			foreignColumns: [
				equipmentItem.id,
				equipmentItem.organizationId,
				equipmentItem.typeId,
			],
		}),
		foreignKey({
			name: "equipment_assignment_employee_org_fk",
			columns: [t.employeeId, t.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}),
		foreignKey({
			name: "equipment_assignment_period_org_employee_fk",
			columns: [t.employmentPeriodId, t.organizationId, t.employeeId],
			foreignColumns: [
				employeeEmploymentPeriod.id,
				employeeEmploymentPeriod.organizationId,
				employeeEmploymentPeriod.employeeId,
			],
		}),
		check(
			"equipment_assignment_deadline_check",
			sql`${t.returnRequired} or (${t.explicitDeadline} is null and ${t.departureDeadline} is null)`,
		),
		check("equipment_assignment_revision_positive", sql`${t.revision} > 0`),
	],
);

/** Reasoned obligation closure, independent of physical handover evidence. */
export const equipmentException = pgTable(
	"equipment_exception",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		kind: text("kind", { enum: ["lost", "waived"] }).notNull(),
		quantity: integer("quantity").notNull(),
		/** Current projection; immutable original decision fields remain above/below. */
		effective: jsonb("effective").$type<{
			kind: "lost" | "waived";
			quantity: number;
			reason: string;
		}>(),
		receivedQuantity: integer("received_quantity").notNull().default(0),
		reason: text("reason").notNull(),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		unique("equipment_exception_id_org_assignment_unique").on(
			t.id,
			t.organizationId,
			t.assignmentId,
		),
		foreignKey({
			name: "equipment_exception_assignment_org_fk",
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [
				equipmentAssignment.id,
				equipmentAssignment.organizationId,
			],
		}).onDelete("cascade"),
		check(
			"equipment_exception_kind_check",
			sql`${t.kind} in ('lost', 'waived')`,
		),
		check("equipment_exception_quantity_positive", sql`${t.quantity} > 0`),
		check(
			"equipment_exception_received_check",
			sql`${t.receivedQuantity} >= 0 and ${t.receivedQuantity} <= coalesce((${t.effective}->>'quantity')::integer, ${t.quantity})`,
		),
		check(
			"equipment_exception_reason_check",
			sql`length(btrim(${t.reason})) between 1 and 4000`,
		),
	],
);

export const equipmentHandover = pgTable(
	"equipment_handover",
	{
		sequence: bigint("sequence", { mode: "number" })
			.notNull()
			.generatedAlwaysAsIdentity(),
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		/** A removed transfer peer cannot be reconstructed or amended through this leg. */
		transferHistoryCleaned: boolean("transfer_history_cleaned")
			.notNull()
			.default(false),
		exceptionId: uuid("exception_id"),
		kind: text("kind", { enum: ["issue", "receipt"] }).notNull(),
		quantity: integer("quantity").notNull().default(1),
		actualDate: date("actual_date"),
		historical: boolean("historical").notNull().default(false),
		/** Amendments never overwrite the original physical handover evidence. */
		effective: jsonb("effective").$type<{
			quantity: number;
			actualDate: string | null;
			condition: EquipmentCondition;
			notes: string | null;
		}>(),
		condition: text("condition", {
			enum: EQUIPMENT_CONDITIONS,
		}).notNull(),
		notes: text("notes"),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		unique("equipment_handover_id_org_unique").on(t.id, t.organizationId),
		unique("equipment_handover_id_org_assignment_unique").on(
			t.id,
			t.organizationId,
			t.assignmentId,
		),
		foreignKey({
			name: "equipment_handover_assignment_org_fk",
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [
				equipmentAssignment.id,
				equipmentAssignment.organizationId,
			],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_handover_exception_org_assignment_fk",
			columns: [t.exceptionId, t.organizationId, t.assignmentId],
			foreignColumns: [
				equipmentException.id,
				equipmentException.organizationId,
				equipmentException.assignmentId,
			],
		}),
		check(
			"equipment_handover_exception_receipt_check",
			sql`${t.exceptionId} is null or ${t.kind} = 'receipt'`,
		),
		uniqueIndex("equipment_handover_issue_once")
			.on(t.organizationId, t.assignmentId)
			.where(sql`${t.kind} = 'issue'`),
		check(
			"equipment_handover_actual_date_check",
			sql`${t.actualDate} is not null or (${t.historical} and ${t.kind} = 'issue')`,
		),
		check(
			"equipment_handover_historical_check",
			sql`not ${t.historical} or ${t.kind} = 'issue'`,
		),
		check("equipment_handover_quantity_positive", sql`${t.quantity} > 0`),
		check(
			"equipment_handover_kind_check",
			sql`${t.kind} in ('issue', 'receipt')`,
		),
		check(
			"equipment_handover_condition_check",
			sql`${t.condition} in ('good', 'worn', 'damaged', 'unknown')`,
		),
		check(
			"equipment_handover_notes_check",
			sql`${t.notes} is null or length(${t.notes}) <= 4000`,
		),
	],
);

/**
 * One equipment accessory handed out with an individually identified item (#2170, ADR 0016).
 * It follows its assignment's return terms and settles with the same arithmetic as the
 * assignment quantity, but never holds the item: an owed accessory keeps the assignment
 * outstanding after the item itself is received. Personal history, deleted with the assignment.
 */
export const equipmentAssignmentAccessory = pgTable(
	"equipment_assignment_accessory",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		/** Its place in the item's list at issue, so views keep that order. */
		position: integer("position").notNull(),
		/** The accessory's name as the item listed it at issue; later list edits never rewrite it. */
		name: text("name").notNull(),
		/** How many were handed over, as originally recorded. */
		issuedQuantity: integer("issued_quantity").notNull(),
		/** How many the settlement accounts for: the issued count unless a correction amended it. */
		quantity: integer("quantity").notNull(),
		receivedQuantity: integer("received_quantity").notNull().default(0),
		lostQuantity: integer("lost_quantity").notNull().default(0),
		waivedQuantity: integer("waived_quantity").notNull().default(0),
		/** Physical receipts against a loss or return waiver of this accessory. */
		exceptionReceivedQuantity: integer("exception_received_quantity").notNull().default(0),
	},
	(t) => [
		unique("equipment_assignment_accessory_id_org_assignment_unique").on(
			t.id,
			t.organizationId,
			t.assignmentId,
		),
		unique("equipment_assignment_accessory_position_unique").on(
			t.organizationId,
			t.assignmentId,
			t.position,
		),
		foreignKey({
			name: "equipment_assignment_accessory_assignment_org_fk",
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [equipmentAssignment.id, equipmentAssignment.organizationId],
		}).onDelete("cascade"),
		check(
			"equipment_assignment_accessory_name_check",
			sql`length(btrim(${t.name})) between 1 and 100`,
		),
		check(
			"equipment_assignment_accessory_quantity_check",
			sql`${t.issuedQuantity} > 0 and ${t.quantity} >= 0 and ${t.receivedQuantity} >= 0 and ${t.receivedQuantity} <= ${t.quantity}`,
		),
		// Mirrors settlementViolation (lib/organization/equipment/settlement.ts); the return terms live on the assignment.
		check(
			"equipment_assignment_accessory_settlement_check",
			sql`${t.lostQuantity} >= 0 and ${t.waivedQuantity} >= 0 and ${t.exceptionReceivedQuantity} >= 0 and ${t.exceptionReceivedQuantity} <= ${t.receivedQuantity} and ${t.exceptionReceivedQuantity}::bigint <= ${t.lostQuantity}::bigint + ${t.waivedQuantity} and ${t.receivedQuantity}::bigint + ${t.lostQuantity} + ${t.waivedQuantity} - ${t.exceptionReceivedQuantity} <= ${t.quantity}`,
		),
	],
);

/**
 * An owed accessory closed as lost or return waived by an owner or admin (#2171, ADR 0016).
 * Kept apart from `equipmentException` so the item's settlement never counts accessories.
 * Recoveries are accessory receipts that name it. Personal history, deleted with the assignment.
 */
export const equipmentAccessoryException = pgTable(
	"equipment_accessory_exception",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		accessoryId: uuid("accessory_id").notNull(),
		kind: text("kind", { enum: ["lost", "waived"] }).notNull(),
		quantity: integer("quantity").notNull(),
		/** Physically received against this decision since. */
		receivedQuantity: integer("received_quantity").notNull().default(0),
		reason: text("reason").notNull(),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		unique("equipment_accessory_exception_id_org_accessory_unique").on(
			t.id,
			t.organizationId,
			t.accessoryId,
		),
		foreignKey({
			name: "equipment_accessory_exception_accessory_fk",
			columns: [t.accessoryId, t.organizationId, t.assignmentId],
			foreignColumns: [
				equipmentAssignmentAccessory.id,
				equipmentAssignmentAccessory.organizationId,
				equipmentAssignmentAccessory.assignmentId,
			],
		}).onDelete("cascade"),
		index("equipment_accessory_exception_assignment_idx").on(t.organizationId, t.assignmentId),
		check("equipment_accessory_exception_kind_check", sql`${t.kind} in ('lost', 'waived')`),
		check(
			"equipment_accessory_exception_quantity_check",
			sql`${t.quantity} > 0 and ${t.receivedQuantity} >= 0 and ${t.receivedQuantity} <= ${t.quantity}`,
		),
		check(
			"equipment_accessory_exception_reason_check",
			sql`length(btrim(${t.reason})) between 1 and 4000`,
		),
	],
);

/**
 * Accessories physically received back (#2170): with the item, linked to its receipt
 * handover and sharing its date and condition, or later on their own. Personal history.
 */
export const equipmentAccessoryReceipt = pgTable(
	"equipment_accessory_receipt",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		accessoryId: uuid("accessory_id").notNull(),
		/** The item receipt these came back with, else null for a later accessory receipt. */
		handoverId: uuid("handover_id"),
		/** The loss or return waiver this was recovered against (#2171), else null. */
		exceptionId: uuid("exception_id"),
		/** Receipt corrections rewrite it in place; the correction keeps the previous count (#2171). */
		quantity: integer("quantity").notNull(),
		actualDate: date("actual_date").notNull(),
		condition: text("condition", {
			enum: EQUIPMENT_CONDITIONS,
		}).notNull(),
		notes: text("notes"),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		unique("equipment_accessory_receipt_id_org_assignment_unique").on(
			t.id,
			t.organizationId,
			t.assignmentId,
		),
		foreignKey({
			name: "equipment_accessory_receipt_accessory_fk",
			columns: [t.accessoryId, t.organizationId, t.assignmentId],
			foreignColumns: [
				equipmentAssignmentAccessory.id,
				equipmentAssignmentAccessory.organizationId,
				equipmentAssignmentAccessory.assignmentId,
			],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_accessory_receipt_handover_fk",
			columns: [t.handoverId, t.organizationId, t.assignmentId],
			foreignColumns: [
				equipmentHandover.id,
				equipmentHandover.organizationId,
				equipmentHandover.assignmentId,
			],
		}).onDelete("cascade"),
		index("equipment_accessory_receipt_assignment_idx").on(t.organizationId, t.assignmentId),
		foreignKey({
			name: "equipment_accessory_receipt_exception_fk",
			columns: [t.exceptionId, t.organizationId, t.accessoryId],
			foreignColumns: [
				equipmentAccessoryException.id,
				equipmentAccessoryException.organizationId,
				equipmentAccessoryException.accessoryId,
			],
		}).onDelete("cascade"),
		check("equipment_accessory_receipt_quantity_positive", sql`${t.quantity} > 0`),
		check(
			"equipment_accessory_receipt_condition_check",
			sql`${t.condition} in ('good', 'worn', 'damaged', 'unknown')`,
		),
		check(
			"equipment_accessory_receipt_notes_check",
			sql`${t.notes} is null or length(${t.notes}) <= 4000`,
		),
	],
);

/** Actor-bound replay stores no handover free text. */
export const equipmentCommand = pgTable(
	"equipment_command",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		requestId: uuid("request_id").notNull(),
		fingerprint: text("fingerprint"),
		/** One record's `{ id, revision }`, or an equipment handout's assignments (#2174). */
		result: jsonb("result").$type<
			| { ok: true; id: string; revision: number }
			| {
					ok: true;
					handoutId: string;
					assignments: { lineIndex: number; assignmentId: string; revision: number }[];
			  }
		>(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.organizationId, t.requestId] }),
		check(
			"equipment_command_minimized_check",
			sql`(${t.fingerprint} is null) = (${t.result} is null)`,
		),
	],
);

/** After cleanup only request identity remains, preventing a late retry recreating evidence. */
export const equipmentCommandAssignment = pgTable(
	"equipment_command_assignment",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		requestId: uuid("request_id").notNull(),
		assignmentId: uuid("assignment_id").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.organizationId, t.requestId, t.assignmentId] }),
		foreignKey({
			columns: [t.organizationId, t.requestId],
			foreignColumns: [
				equipmentCommand.organizationId,
				equipmentCommand.requestId,
			],
		}).onDelete("cascade"),
		foreignKey({
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [
				equipmentAssignment.id,
				equipmentAssignment.organizationId,
			],
		}).onDelete("cascade"),
	],
);

/** Deliberately has no assignment, employee, actor, reason, condition or command reference. */
export const equipmentItemCustodyHistory = pgTable(
	"equipment_item_custody_history",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		itemId: uuid("item_id").notNull(),
		issueSequence: bigint("issue_sequence", { mode: "number" }).notNull(),
		issueDate: date("issue_date"),
		receiptDate: date("receipt_date"),
	},
	(t) => [
		primaryKey({ columns: [t.organizationId, t.itemId, t.issueSequence] }),
		foreignKey({
			columns: [t.itemId, t.organizationId],
			foreignColumns: [equipmentItem.id, equipmentItem.organizationId],
		}).onDelete("cascade"),
	],
);

export const equipmentCaseHoldEvent = pgTable(
	"equipment_case_hold_event",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		kind: text("kind", { enum: ["place", "release"] }).notNull(),
		reason: text("reason").notNull(),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
		revision: integer("revision").notNull(),
	},
	(t) => [
		foreignKey({
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [
				equipmentAssignment.id,
				equipmentAssignment.organizationId,
			],
		}).onDelete("cascade"),
		unique("equipment_hold_assignment_revision_unique").on(
			t.organizationId,
			t.assignmentId,
			t.revision,
		),
		check("equipment_hold_kind_check", sql`${t.kind} in ('place', 'release')`),
		check(
			"equipment_hold_reason_check",
			sql`length(btrim(${t.reason})) between 1 and 4000`,
		),
		check("equipment_hold_revision_positive", sql`${t.revision} > 0`),
	],
);

/** One revisioned responsibility per officer; revocation keeps its stale-form fence. */
export const equipmentOfficerGrant = pgTable(
	"equipment_officer_grant",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		scope: text("scope", { enum: ["all", "selected"] }).notNull(),
		teamIds: uuid("team_ids").array().notNull().default(sql`'{}'::uuid[]`),
		employeeIds: uuid("employee_ids")
			.array()
			.notNull()
			.default(sql`'{}'::uuid[]`),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		revision: integer("revision").notNull().default(1),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedBy: text("updated_by").references(() => user.id, {
			onDelete: "set null",
		}),
	},
	(t) => [
		primaryKey({ columns: [t.organizationId, t.employeeId] }),
		foreignKey({
			columns: [t.employeeId, t.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"equipment_officer_scope_check",
			sql`(${t.scope} = 'all' and cardinality(${t.teamIds}) = 0 and cardinality(${t.employeeIds}) = 0) or (${t.scope} = 'selected' and cardinality(${t.teamIds}) + cardinality(${t.employeeIds}) > 0)`,
		),
		check("equipment_officer_revision_positive", sql`${t.revision} > 0`),
	],
);

/** Lifecycle supplies this before roster cleanup. Never infer former scope from the live roster. */
export const equipmentFormerTeamScope = pgTable(
	"equipment_former_team_scope",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		id: uuid("id").primaryKey().defaultRandom(),
		endingId: uuid("ending_id"),
		employeeId: uuid("employee_id").notNull(),
		teamIds: uuid("team_ids").array().notNull(),
		capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
	},
	(t) => [
		unique("equipment_former_ending_unique")
			.on(t.organizationId, t.employeeId, t.endingId)
			.nullsNotDistinct(),
		foreignKey({
			columns: [t.employeeId, t.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
	],
);

/** Readiness decisions supplement physical handovers; they never rewrite receipt evidence. */
export const equipmentItemReadinessEvent = pgTable(
	"equipment_item_readiness_event",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		itemId: uuid("item_id").notNull(),
		itemRevision: integer("item_revision").notNull(),
		kind: text("kind", {
			enum: ["clearance", "unavailable", "retired"],
		}).notNull(),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		foreignKey({
			name: "equipment_readiness_item_org_fk",
			columns: [t.itemId, t.organizationId],
			foreignColumns: [equipmentItem.id, equipmentItem.organizationId],
		}).onDelete("cascade"),
		unique("equipment_readiness_item_revision_unique").on(
			t.organizationId,
			t.itemId,
			t.itemRevision,
		),
		check(
			"equipment_readiness_kind_check",
			sql`${t.kind} in ('clearance', 'unavailable', 'retired')`,
		),
		check("equipment_readiness_revision_positive", sql`${t.itemRevision} > 0`),
	],
);
/**
 * One accessory count in a correction snapshot (#2171, #2173). Entries live under
 * `accessories`, keyed by the accessory line id (or `<line id>:<decision id>` for a
 * recovery), so free-text accessory names never become keys.
 */
export interface EquipmentCorrectionAccessory {
	name: string;
	quantity: number;
	/** The loss or return waiver this count was recovered against, if any. */
	exceptionId?: string;
	/** Who entered a receipt a correction removed, and when (UTC). */
	recordedBy?: string | null;
	recordedAt?: string;
}
/** A correction's before or after values. */
export type EquipmentCorrectionValues = Record<
	string,
	string | number | boolean | null | Record<string, EquipmentCorrectionAccessory>
>;/** Personal amendment evidence follows the assignment's finite retention lifecycle. */
export const equipmentCorrection = pgTable(
	"equipment_correction",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		handoverId: uuid("handover_id"),
		exceptionId: uuid("exception_id"),
		/**
		 * An accessory receipt recorded on its own that this corrected (#2171). No foreign key:
		 * a correction to zero removes the receipt, and the snapshots keep what it said.
		 */
		accessoryReceiptId: uuid("accessory_receipt_id"),
		expectedRevision: integer("expected_revision").notNull(),
		reason: text("reason").notNull(),
		before: jsonb("before")
			.$type<EquipmentCorrectionValues>()
			.notNull(),
		after: jsonb("after")
			.$type<EquipmentCorrectionValues>()
			.notNull(),
		actorId: text("actor_id").references(() => user.id, {
			onDelete: "set null",
		}),
		recordedAt: timestamp("recorded_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		foreignKey({
			name: "equipment_correction_assignment_org_fk",
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [
				equipmentAssignment.id,
				equipmentAssignment.organizationId,
			],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_correction_handover_org_fk",
			columns: [t.handoverId, t.organizationId, t.assignmentId],
			foreignColumns: [
				equipmentHandover.id,
				equipmentHandover.organizationId,
				equipmentHandover.assignmentId,
			],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_correction_exception_org_fk",
			columns: [t.exceptionId, t.organizationId, t.assignmentId],
			foreignColumns: [
				equipmentException.id,
				equipmentException.organizationId,
				equipmentException.assignmentId,
			],
		}).onDelete("cascade"),
		unique("equipment_correction_assignment_revision_unique").on(
			t.organizationId,
			t.assignmentId,
			t.expectedRevision,
		),
		check(
			"equipment_correction_revision_positive",
			sql`${t.expectedRevision} > 0`,
		),
		check(
			"equipment_correction_reason_check",
			sql`length(btrim(${t.reason})) between 1 and 4000`,
		),
		check(
			"equipment_correction_target_check",
			sql`num_nonnulls(${t.handoverId}, ${t.exceptionId}, ${t.accessoryReceiptId}) = 1`,
		),
	],
);

/** Both physical legs remain linked even after either assignment is amended. */
export const equipmentTransfer = pgTable(
	"equipment_transfer",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		receiptId: uuid("receipt_id").notNull(),
		issueId: uuid("issue_id").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.organizationId, t.receiptId, t.issueId] }),
		foreignKey({
			name: "equipment_transfer_receipt_org_fk",
			columns: [t.receiptId, t.organizationId],
			foreignColumns: [equipmentHandover.id, equipmentHandover.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: "equipment_transfer_issue_org_fk",
			columns: [t.issueId, t.organizationId],
			foreignColumns: [equipmentHandover.id, equipmentHandover.organizationId],
		}).onDelete("cascade"),
		check(
			"equipment_transfer_distinct_check",
			sql`${t.receiptId} <> ${t.issueId}`,
		),
	],
);

/** Finite receipt evidence for custody whose former holder has been erased. No subject/lineage/free text. */
export const equipmentCustodyReceipt = pgTable(
	"equipment_custody_receipt",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		itemId: uuid("item_id").notNull(),
		itemRevision: integer("item_revision").notNull(),
		actualDate: date("actual_date").notNull(),
		condition: text("condition", {
			enum: EQUIPMENT_CONDITIONS,
		}).notNull(),
		proposedBy: text("proposed_by").references(() => user.id, {
			onDelete: "set null",
		}),
		proposedAt: timestamp("proposed_at", { withTimezone: true }).notNull(),
		confirmedBy: text("confirmed_by").references(() => user.id, {
			onDelete: "set null",
		}),
		confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
	},
	(t) => [
		foreignKey({
			columns: [t.itemId, t.organizationId],
			foreignColumns: [equipmentItem.id, equipmentItem.organizationId],
		}).onDelete("cascade"),
		unique("equipment_custody_receipt_revision_unique").on(
			t.organizationId,
			t.itemId,
			t.itemRevision,
		),
		check(
			"equipment_custody_receipt_independent",
			sql`${t.proposedBy} is null or ${t.confirmedBy} is null or ${t.proposedBy} <> ${t.confirmedBy}`,
		),
		check(
			"equipment_custody_receipt_condition",
			sql`${t.condition} in ('good','worn','damaged','unknown')`,
		),
	],
);
