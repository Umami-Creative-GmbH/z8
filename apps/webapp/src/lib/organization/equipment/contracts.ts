import { z } from "zod";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import type {
	EquipmentCorrectionAccessory,
	EquipmentCorrectionValues,
} from "@/db/schema/equipment";
import { EQUIPMENT_CONDITIONS, type EquipmentCondition } from "@/db/schema/equipment-conditions";
import type { EquipmentHandoutPdfLanguage } from "./handout-contracts";
import {
	EQUIPMENT_LIFESPAN_MAX,
	EQUIPMENT_LIFESPAN_UNITS,
	type EquipmentDefaultLifespan,
} from "./usable-until";

export type { EquipmentCondition } from "@/db/schema/equipment-conditions";
export type {
	EquipmentCorrectionAccessory,
	EquipmentCorrectionValues,
} from "@/db/schema/equipment";
export type { EquipmentDefaultLifespan, EquipmentLifespanUnit } from "./usable-until";

/** A correction snapshot's accessory entries (#2171), keyed by line id or `<line id>:<decision id>`. */
export function accessorySnapshots(
	values: EquipmentCorrectionValues,
): Record<string, EquipmentCorrectionAccessory> {
	const entries = values.accessories;
	return entries !== null && typeof entries === "object" ? entries : {};
}
import type { EquipmentItemPhotos, EquipmentPhotoRef } from "./photo-types";

/** The photo a type or item shows (#2104): its cover, else its type's, else none (an icon). */
type DisplayPhoto = { photo?: EquipmentPhotoRef | null };

export type EquipmentDepartureReturn = DisplayPhoto & {
	assignmentId: string;
	identifier: string;
	typeName: string;
	/** The item's or quantity's own outstanding return; zero when only accessories are owed. */
	outstandingQuantity: number;
	/** Accessories handed out with the item that are still owed, in list order (ADR 0016). */
	accessories: { name: string; outstandingQuantity: number }[];
	explicitDeadline: string | null;
	effectiveDeadline: string | null;
};

const request = { requestId: z.uuid() };
const revision = { expectedRevision: z.number().int().nonnegative() };
/** Fallback prefix for generated equipment identifiers when a type has no custom prefix (#2180). */
export const DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX = "EQ";
export const EQUIPMENT_IDENTIFIER_PREFIX_MAX_LENGTH = 20;
const EQUIPMENT_IDENTIFIER_PREFIX_INPUT_PATTERN =
	/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,18}[A-Za-z0-9])?$/;
/** Whether a trimmed string contains only 1–20 ASCII letters, digits, or internal hyphens (validated before uppercasing so non-ASCII like `ß` or `ﬁ` are rejected). */
export function isValidEquipmentIdentifierPrefix(value: string): boolean {
	return EQUIPMENT_IDENTIFIER_PREFIX_INPUT_PATTERN.test(value);
}
/**
 * Optional custom prefix on an individually tracked type (#2180): validated as
 * 1–20 ASCII letters, digits, or internal hyphens before uppercasing;
 * empty/whitespace clears to `null`.
 */
export const equipmentIdentifierPrefixSchema = z
	.string()
	.transform((value) => value.trim())
	.refine(
		(value) =>
			value.length === 0 || EQUIPMENT_IDENTIFIER_PREFIX_INPUT_PATTERN.test(value),
		"Use 1 to 20 letters, digits, or internal hyphens (no leading or trailing hyphens or spaces).",
	)
	.transform((value) => (value.length === 0 ? null : value.toUpperCase()))
	.nullable()
	.optional();
const calendarDate = z.string().refine((value) => {
	try {
		parsePlainDate(value);
		return true;
	} catch {
		return false;
	}
}, "Enter a valid calendar date.");
/** Optional default equipment lifespan on an individually tracked type (#2182, ADR 0017). */
export const equipmentDefaultLifespanSchema = z
	.strictObject({
		value: z.number().int().positive(),
		unit: z.enum(EQUIPMENT_LIFESPAN_UNITS),
	})
	.refine(
		(lifespan) =>
			lifespan.value <= EQUIPMENT_LIFESPAN_MAX[lifespan.unit],
		"Enter a default lifespan within 100 years.",
	)
	.nullable()
	.optional();
const typeFields = {
	name: z.string().trim().min(1).max(100),
	trackingMode: z.enum(["individual", "quantity"]),
	defaultReturnRequired: z.boolean(),
	identifierPrefix: equipmentIdentifierPrefixSchema,
	defaultLifespan: equipmentDefaultLifespanSchema,
};
/** The most accessories one type or item lists, and the most of one accessory. */
export const EQUIPMENT_ACCESSORY_LIMITS = { lines: 50, name: 100, quantity: 999 } as const;
/**
 * An equipment accessory list (ADR 0016, #2169): names are trimmed, non-empty and
 * unique per list ignoring case; quantities are positive whole numbers.
 */
export const equipmentAccessoryListSchema = z
	.array(
		z.strictObject({
			name: z.string().trim().min(1).max(EQUIPMENT_ACCESSORY_LIMITS.name),
			quantity: z.number().int().positive().max(EQUIPMENT_ACCESSORY_LIMITS.quantity),
		}),
	)
	.max(EQUIPMENT_ACCESSORY_LIMITS.lines)
	.refine(
		(lines) => new Set(lines.map((line) => line.name.toLowerCase())).size === lines.length,
		"Accessory names must be unique.",
	);
export type EquipmentAccessory = z.infer<typeof equipmentAccessoryListSchema>[number];
/**
 * Shared validation for registration commands supporting opt-in server-side
 * identifier generation (#2180, #2181): manual mode requires a non-empty
 * identifier; generate mode forbids supplying a manual identifier.
 */
function validateRegistrationIdentifier(
	value: { identifierMode?: "manual" | "generate"; identifier?: string },
	ctx: z.RefinementCtx,
) {
	const mode = value.identifierMode ?? "manual";
	if (mode === "manual") {
		if (!value.identifier || value.identifier.length < 1) {
			ctx.addIssue({
				code: "custom",
				path: ["identifier"],
				message: "Enter an equipment identifier of up to 100 characters.",
			});
		}
	} else if (value.identifier !== undefined) {
		ctx.addIssue({
			code: "custom",
			path: ["identifier"],
			message: "Do not provide a manual identifier when generating one.",
		});
	}
}
const registrationIdentifierFields = {
	/** Opt-in server-side identifier generation (#2180, #2181); defaults to manual entry. */
	identifierMode: z.enum(["manual", "generate"]).optional(),
	identifier: z.string().trim().max(100).optional(),
	serialNumber: z.string().trim().max(200).optional(),
	/** Optional organization-local last usable day inclusive (#2182, ADR 0017). */
	usableUntilDate: calendarDate.nullable().optional(),
};
/** Maximum items registered in a single settings bulk registration batch (#2184). */
export const EQUIPMENT_BULK_REGISTRATION_MAX = 100;
export const equipmentSetupChangeSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("configure_policy"),
		...request,
		...revision,
		retentionMonths: z.number().int().positive().max(2147483647),
	}),
	z.strictObject({ kind: z.literal("create_type"), ...request, ...typeFields }),
	z.strictObject({
		kind: z.literal("update_type"),
		...request,
		...revision,
		id: z.uuid(),
		...typeFields,
	}),
	z.strictObject({
		kind: z.literal("archive_type"),
		...request,
		...revision,
		id: z.uuid(),
	}),
	/** Replaces an individually tracked type's default accessories (#2169). */
	z.strictObject({
		kind: z.literal("set_type_accessories"),
		...request,
		...revision,
		id: z.uuid(),
		accessories: equipmentAccessoryListSchema,
	}),
	z
		.strictObject({
			kind: z.literal("register_item"),
			...request,
			typeId: z.uuid(),
			...registrationIdentifierFields,
		})
		.superRefine(validateRegistrationIdentifier),
	/** Atomic settings-only bulk item registration with generated identifiers (#2184). */
	z.strictObject({
		kind: z.literal("register_items_bulk"),
		...request,
		typeId: z.uuid(),
		count: z.number().int().min(1).max(EQUIPMENT_BULK_REGISTRATION_MAX),
		usableUntilDate: calendarDate.nullable().optional(),
	}),
	z.strictObject({
		kind: z.literal("archive_item"),
		...request,
		...revision,
		id: z.uuid(),
	}),
]);
export type EquipmentSetupChange = z.infer<typeof equipmentSetupChangeSchema>;
/**
 * Item correction (#2167, #2183): the item's full identity as it should now read,
 * plus optional usable-until date update with reasoned audit tracking. The type
 * may differ only while the item has never been issued.
 */
export const equipmentItemUpdateSchema = z.strictObject({
	kind: z.literal("update_item"),
	...request,
	...revision,
	itemId: z.uuid(),
	typeId: z.uuid(),
	identifier: z.string().trim().min(1).max(100),
	/** Empty clears the serial number. */
	serialNumber: z.string().trim().max(200),
	/** Optional usable-until date update (#2183): omit to leave unchanged, `null` to clear. */
	usableUntilDate: calendarDate.nullable().optional(),
	/** Required (non-empty trimmed) when changing or clearing an already-set usable-until date (#2183). */
	reason: z.string().trim().max(1000).optional(),
});
export type EquipmentItemUpdate = z.infer<typeof equipmentItemUpdateSchema>;
/** Replaces one item's own equipment accessories (#2169), under item-correction authority. */
export const equipmentItemAccessoriesSchema = z.strictObject({
	kind: z.literal("set_item_accessories"),
	...request,
	...revision,
	itemId: z.uuid(),
	accessories: equipmentAccessoryListSchema,
});
export type EquipmentItemAccessoriesChange = z.infer<typeof equipmentItemAccessoriesSchema>;
/** Every item maintenance command the item-correction action accepts. */
export const equipmentItemMaintenanceSchema = z.discriminatedUnion("kind", [
	equipmentItemUpdateSchema,
	equipmentItemAccessoriesSchema,
]);
export type EquipmentItemUpdateRefusal =
	| "invalid_input"
	| "not_found"
	| "archived"
	| "item_retired"
	| "reason_required"
	| "individual_required"
	| "identifier_taken"
	| "type_fixed"
	| "stale_revision"
	| "request_conflict"
	| "history_removed";
export type EquipmentItemUpdateOutcome =
	| { ok: true; id: string; revision: number }
	| { ok: false; reason: EquipmentItemUpdateRefusal };
export const equipmentSetupDetailSchema = z.strictObject({
	kind: z.enum(["type", "item"]),
	id: z.uuid(),
});
export type EquipmentSetupDetailInput = z.infer<
	typeof equipmentSetupDetailSchema
>;
export type EquipmentSetupDetail =
	| { kind: "type"; record: EquipmentTypeView }
	| { kind: "item"; record: EquipmentItemView };
export type EquipmentSetupRefusal =
	| "invalid_input"
	| "not_found"
	| "policy_required"
	| "archived"
	| "tracking_mode_fixed"
	| "individual_required"
	| "identifier_taken"
	| "usable_until_in_past"
	| "stale_revision"
	| "request_conflict";
export type EquipmentSetupSingleOutcome =
	| { ok: true; id: string; revision: number; identifier?: string }
	| { ok: false; reason: EquipmentSetupRefusal };
export type EquipmentSetupBulkItemResult = {
	id: string;
	identifier: string;
	revision: number;
};
export type EquipmentSetupBulkOutcome =
	| { ok: true; items: EquipmentSetupBulkItemResult[] }
	| { ok: false; reason: EquipmentSetupRefusal };
export type EquipmentSetupOutcome =
	| EquipmentSetupSingleOutcome
	| EquipmentSetupBulkOutcome;
type EquipmentSetupSingleKind = Exclude<
	EquipmentSetupChange["kind"],
	"register_items_bulk"
>;
/** What a setup command returns: narrowed only for known literal command kinds; wider inputs receive the full outcome union. */
export type EquipmentSetupCommandOutcome<Input = EquipmentSetupChange> =
	unknown extends Input
		? EquipmentSetupOutcome
		: Input extends { kind: "register_items_bulk" }
			? EquipmentSetupBulkOutcome
			: Input extends { kind: EquipmentSetupSingleKind }
				? EquipmentSetupSingleOutcome
				: EquipmentSetupOutcome;
export interface EquipmentTypeView extends DisplayPhoto {
	id: string;
	name: string;
	trackingMode: "individual" | "quantity";
	defaultReturnRequired: boolean;
	/** Optional custom prefix for generated identifiers (#2180); null uses `EQ` on individual types. */
	identifierPrefix: string | null;
	/** Provisional next generated identifier for active individual types (#2180); null otherwise. */
	nextIdentifierPreview: string | null;
	/** Optional default equipment lifespan used only to prefill registration (#2182). */
	defaultLifespan?: EquipmentDefaultLifespan | null;
	/** Default equipment accessories copied onto new items; always empty for quantity types. */
	accessories: EquipmentAccessory[];
	used: boolean;
	archived: boolean;
	revision: number;
}
export interface EquipmentItemView extends DisplayPhoto {
	id: string;
	typeId: string;
	identifier: string;
	serialNumber: string | null;
	/** Optional organization-local calendar date marking the last day this item may be issued (#2182). */
	usableUntilDate?: string | null;
	/** Derived live against organization-local today (`today > usableUntilDate`, ADR 0017). */
	pastUsableUntil?: boolean;
	/** The item's own equipment accessories (#2169), offered at future handouts. */
	accessories: EquipmentAccessory[];
	status: "available" | "unavailable" | "retired";
	inCustody: boolean;
	archived: boolean;
	/** The item was issued at least once, so its type can no longer be corrected (#2167). */
	typeFixed: boolean;
	revision: number;
}
export interface EquipmentSetupView {
	policy: { retentionMonths: number; revision: number } | null;
	/** Organization timezone and local calendar today used for default-lifespan prefills (#2182). */
	timezone?: string;
	today?: string;
	types: EquipmentTypeView[];
	/** Only these types can be selected for registration or future issuance. */
	selectableTypes: EquipmentTypeView[];
	items: EquipmentItemView[];
}

export const equipmentConditionSchema = z.enum(EQUIPMENT_CONDITIONS);
const handoverFields = {
	...request,
	...revision,
	actualDate: calendarDate,
	condition: equipmentConditionSchema,
	notes: z.string().trim().max(4000).optional(),
};
const historicalFields = {
	...handoverFields,
	/** Explicit null means the actual historical issue date is unknown. */
	actualDate: calendarDate.nullable(),
	employmentPeriodId: z.uuid().optional(),
	endingContext: z.union([z.uuid(), z.literal("current")]).optional(),
	employeeId: z.uuid(),
	returnRequired: z.boolean(),
	explicitDeadline: calendarDate.nullable().optional(),
};
const transferEvidence = {
	actualDate: calendarDate,
	condition: equipmentConditionSchema,
	notes: z.string().trim().max(4000).optional(),
};
export const equipmentQuantitySchema = z.number().int().positive().max(2147483647);
/**
 * The accessories actually handed over with an individually identified item
 * (#2170, ADR 0016): names from the item's list, ignoring case, each at most its
 * listed quantity. Accessories left unticked are simply absent.
 */
const issuedAccessoriesSchema = z
	.array(
		z.strictObject({
			name: z.string().trim().min(1).max(EQUIPMENT_ACCESSORY_LIMITS.name),
			quantity: z.number().int().positive().max(EQUIPMENT_ACCESSORY_LIMITS.quantity),
		}),
	)
	.max(EQUIPMENT_ACCESSORY_LIMITS.lines)
	.refine(
		(lines) => new Set(lines.map((line) => line.name.toLowerCase())).size === lines.length,
		"Accessory names must be unique.",
	);
/** Per accessory line of an assignment, a count of at least `min`; each line named once. */
const accessoryCountSchema = (min: 0 | 1) =>
	z
		.array(
			z.strictObject({
				accessoryId: z.uuid(),
				quantity: z.number().int().min(min).max(EQUIPMENT_ACCESSORY_LIMITS.quantity),
			}),
		)
		.max(EQUIPMENT_ACCESSORY_LIMITS.lines)
		.refine(
			(lines) => new Set(lines.map((line) => line.accessoryId)).size === lines.length,
			"Each accessory line can be named once.",
		);
/** Accessory lines of an assignment physically received back, each at most its receivable quantity. */
const receivedAccessoriesSchema = accessoryCountSchema(1);
/** Accessory lines and how many of each to close as lost or return waived (#2171). */
const accessoryCountsSchema = accessoryCountSchema(1);
/** Accessories received against their loss or return waiver (#2171), one count per decision. */
const recoveredAccessoriesSchema = z
	.array(
		z.strictObject({
			exceptionId: z.uuid(),
			quantity: z.number().int().positive().max(EQUIPMENT_ACCESSORY_LIMITS.quantity),
		}),
	)
	.min(1)
	.max(EQUIPMENT_ACCESSORY_LIMITS.lines)
	.refine(
		(lines) => new Set(lines.map((line) => line.exceptionId)).size === lines.length,
		"Each accessory decision can be named once.",
	);
/** The most lines one equipment handout may hold. */
export const EQUIPMENT_HANDOUT_MAX_LINES = 100;
const handoutLineTerms = {
	condition: equipmentConditionSchema,
	returnRequired: z.boolean(),
	explicitDeadline: calendarDate.nullable().optional(),
	notes: z.string().trim().max(4000).optional(),
};
/**
 * One line of an equipment handout (#2174, #2181) with every default already
 * resolved by the client: an existing individually identified item, an inline
 * new individually identified item (manual or generated identifier), or a
 * quantity of a quantity type.
 */
export const equipmentHandoutLineSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("individual"),
		itemId: z.uuid(),
		expectedRevision: z.number().int().nonnegative(),
		...handoutLineTerms,
		accessories: issuedAccessoriesSchema.optional(),
	}),
	z
		.strictObject({
			kind: z.literal("new_individual"),
			typeId: z.uuid(),
			...registrationIdentifierFields,
			...handoutLineTerms,
			accessories: issuedAccessoriesSchema.optional(),
		})
		.superRefine(validateRegistrationIdentifier),
	z.strictObject({
		kind: z.literal("quantity"),
		typeId: z.uuid(),
		expectedTypeRevision: z.number().int().nonnegative(),
		quantity: equipmentQuantitySchema,
		...handoutLineTerms,
	}),
]);
export type EquipmentHandoutLineInput = z.infer<typeof equipmentHandoutLineSchema>;
/**
 * Corrected accessory counts (#2171, #2173): each named line's amended count, zero
 * included, on an issue, a receipt or a transfer leg. Lines not named keep theirs.
 */
const amendedAccessoriesSchema = accessoryCountSchema(0);
/**
 * A receipt correction's amended accessory counts (#2171). Accessories recovered with an
 * item recovery name their decision, so two recoveries of one line stay distinct.
 */
const receiptAmendmentsSchema = z
	.array(
		z.strictObject({
			accessoryId: z.uuid(),
			exceptionId: z.uuid().optional(),
			quantity: z.number().int().min(0).max(EQUIPMENT_ACCESSORY_LIMITS.quantity),
		}),
	)
	.max(EQUIPMENT_ACCESSORY_LIMITS.lines * 2)
	.refine(
		(lines) =>
			new Set(lines.map((line) => `${line.accessoryId}:${line.exceptionId ?? ""}`)).size ===
			lines.length,
		"Each accessory receipt can be amended once.",
	);
export const equipmentChangeSchema = z.discriminatedUnion("kind", [
	/** Several lines for one employee on one date, all or nothing (#2174). */
	z.strictObject({
		kind: z.literal("issue_handout"),
		...request,
		employeeId: z.uuid(),
		handoutDate: calendarDate,
		lines: z.array(equipmentHandoutLineSchema).min(1).max(EQUIPMENT_HANDOUT_MAX_LINES),
	}),
	z.strictObject({
		kind: z.literal("propose_custody_receipt"),
		...request,
		...revision,
		itemId: z.uuid(),
		actualDate: calendarDate,
		condition: equipmentConditionSchema,
	}),
	z.strictObject({
		kind: z.literal("confirm_custody_receipt"),
		...request,
		...revision,
		itemId: z.uuid(),
		proposalId: z.uuid(),
	}),
	z.strictObject({
		kind: z.literal("place_case_hold"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		reason: z.string().trim().min(1).max(4000),
	}),
	z.strictObject({
		kind: z.literal("release_case_hold"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		reason: z.string().trim().min(1).max(4000),
	}),
	z.strictObject({
		kind: z.literal("correct_transfer"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		destinationAssignmentId: z.uuid(),
		expectedDestinationRevision: z.number().int().positive(),
		quantity: equipmentQuantitySchema,
		receipt: z.strictObject({
			...transferEvidence,
			/** Source accessory lines and how many came back with this receipt (#2173). */
			accessories: amendedAccessoriesSchema.optional(),
		}),
		issue: z.strictObject({
			...transferEvidence,
			/** Destination accessory lines and how many the new holder got (#2173). */
			accessories: amendedAccessoriesSchema.optional(),
		}),
		reason: z.string().trim().min(1).max(4000),
	}),
	z.strictObject({
		kind: z.literal("correct_issue"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		reason: z.string().trim().min(1).max(4000),
		quantity: equipmentQuantitySchema,
		actualDate: calendarDate.nullable(),
		condition: equipmentConditionSchema,
		notes: z.string().trim().max(4000),
		returnRequired: z.boolean(),
		explicitDeadline: calendarDate.nullable(),
		employmentPeriodId: z.uuid().nullable(),
		/** Amended counts handed out per accessory line (#2171); lines not named keep theirs. */
		accessories: amendedAccessoriesSchema.optional(),
	}),
	z.strictObject({
		kind: z.literal("correct_receipt"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		handoverId: z.uuid(),
		reason: z.string().trim().min(1).max(4000),
		quantity: z.number().int().nonnegative().max(2147483647),
		...transferEvidence,
		/**
		 * Amended counts received with this item receipt per accessory line (#2171). On an
		 * item recovery, `exceptionId` names the decision each accessory was recovered against.
		 */
		accessories: receiptAmendmentsSchema.optional(),
	}),
	/**
	 * Corrects accessories received on their own, after their item or against their
	 * decision (#2171). Accessories received with the item are corrected through
	 * `correct_receipt`. Zero removes a mistaken receipt.
	 */
	z.strictObject({
		kind: z.literal("correct_accessory_receipt"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		accessoryReceiptId: z.uuid(),
		reason: z.string().trim().min(1).max(4000),
		quantity: z.number().int().nonnegative().max(EQUIPMENT_ACCESSORY_LIMITS.quantity),
		...transferEvidence,
	}),
	z.strictObject({
		kind: z.literal("correct_exception"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		exceptionId: z.uuid(),
		reason: z.string().trim().min(1).max(4000),
		quantity: z.number().int().nonnegative().max(2147483647),
		outcome: z.enum(["lost", "waived"]),
		decisionReason: z.string().trim().min(1).max(4000),
	}),
	z.strictObject({
		kind: z.literal("record_historical_individual"),
		...historicalFields,
		itemId: z.uuid(),
	}),
	z.strictObject({
		kind: z.literal("record_historical_quantity"),
		...historicalFields,
		typeId: z.uuid(),
		quantity: equipmentQuantitySchema,
	}),
	z
		.strictObject({
			kind: z.literal("register_historical_individual"),
			...historicalFields,
			expectedRevision: z.literal(0),
			typeId: z.uuid(),
			...registrationIdentifierFields,
		})
		.superRefine(validateRegistrationIdentifier),
	/**
	 * Physical receipt against a loss or return waiver: of the item or quantity
	 * (`exceptionId` with `quantity`), of accessories against their own decisions
	 * (#2171), or both at once.
	 */
	z
		.strictObject({
			kind: z.literal("receive_exception"),
			...handoverFields,
			assignmentId: z.uuid(),
			exceptionId: z.uuid().optional(),
			quantity: equipmentQuantitySchema.optional(),
			accessories: recoveredAccessoriesSchema.optional(),
		})
		.refine(
			(change) =>
				(change.exceptionId === undefined) === (change.quantity === undefined) &&
				(change.exceptionId !== undefined || change.accessories !== undefined),
			{ message: "Name an item decision with its quantity, accessory decisions, or both." },
		),
	/**
	 * Closes the item or quantity, owed accessory lines (#2171), or both, as lost or
	 * return waived. At least one of `quantity` and `accessories` is named.
	 */
	z
		.strictObject({
			kind: z.literal("close_return"),
			...request,
			...revision,
			assignmentId: z.uuid(),
			outcome: z.enum(["lost", "waived"]),
			quantity: equipmentQuantitySchema.optional(),
			accessories: accessoryCountsSchema.min(1).optional(),
			reason: z.string().trim().min(1).max(4000),
		})
		.refine((change) => change.quantity !== undefined || change.accessories !== undefined, {
			message: "Name a quantity or accessories to close.",
		}),
	z.strictObject({
		kind: z.literal("transfer_equipment"),
		...request,
		...revision,
		assignmentId: z.uuid(),
		employeeId: z.uuid(),
		quantity: equipmentQuantitySchema,
		expectedIssuanceRevision: z.number().int().positive(),
		receipt: z.strictObject({
			...transferEvidence,
			/** Accessories the first employee handed back (#2173); any not named stay owed by them. */
			accessories: receivedAccessoriesSchema.optional(),
		}),
		issue: z.strictObject({
			...transferEvidence,
			returnRequired: z.boolean(),
			explicitDeadline: calendarDate.nullable().optional(),
			/** Accessories passed on, each at most what was handed back; omitted means all of them. */
			accessories: issuedAccessoriesSchema.optional(),
		}),
	}),
	z
		.strictObject({
			kind: z.literal("register_and_issue_individual"),
			...handoverFields,
			expectedRevision: z.literal(0),
			typeId: z.uuid(),
			...registrationIdentifierFields,
			employeeId: z.uuid(),
			returnRequired: z.boolean(),
			explicitDeadline: calendarDate.nullable().optional(),
			/** Accessories handed over, from the type's defaults the new item starts with. */
			accessories: issuedAccessoriesSchema.optional(),
		})
		.superRefine(validateRegistrationIdentifier),
	z.strictObject({
		kind: z.literal("clear_item"),
		...request,
		...revision,
		itemId: z.uuid(),
	}),
	z.strictObject({
		kind: z.literal("mark_item_unavailable"),
		...request,
		...revision,
		itemId: z.uuid(),
	}),
	z.strictObject({
		kind: z.literal("retire_item"),
		...request,
		...revision,
		itemId: z.uuid(),
	}),
	z.strictObject({
		kind: z.literal("issue_quantity"),
		...handoverFields,
		typeId: z.uuid(),
		employeeId: z.uuid(),
		quantity: equipmentQuantitySchema,
		returnRequired: z.boolean(),
		explicitDeadline: calendarDate.nullable().optional(),
	}),
	z.strictObject({
		kind: z.literal("receive_quantity"),
		...handoverFields,
		assignmentId: z.uuid(),
		quantity: equipmentQuantitySchema,
	}),
	z.strictObject({
		kind: z.literal("issue_individual"),
		...handoverFields,
		itemId: z.uuid(),
		employeeId: z.uuid(),
		returnRequired: z.boolean(),
		explicitDeadline: calendarDate.nullable().optional(),
		/** Accessories handed over with the item, from its own list. */
		accessories: issuedAccessoriesSchema.optional(),
	}),
	z.strictObject({
		kind: z.literal("receive_individual"),
		...handoverFields,
		assignmentId: z.uuid(),
		/** Accessories received back with the item; any not named stay owed. */
		accessories: receivedAccessoriesSchema.optional(),
	}),
	/** Owed accessories received after their item (#2170), under the item receipt rules. */
	z.strictObject({
		kind: z.literal("receive_accessories"),
		...handoverFields,
		assignmentId: z.uuid(),
		accessories: receivedAccessoriesSchema.min(1),
	}),
]);
export type EquipmentChange = z.infer<typeof equipmentChangeSchema>;
export type EquipmentRefusal =
	| EquipmentSetupRefusal
	| "hold_unchanged"
	| "history_removed"
	| "transfer_conflict"
	| "recovery_conflict"
	| "readiness_conflict"
	| "forbidden"
	| "employee_not_current"
	| "item_unavailable"
	| "item_past_usable_until"
	| "item_in_custody"
	/**
	 * Owed accessories received or recovered on their own while their item is still an
	 * outstanding return (#2192): they wait for the item, or come back with it.
	 */
	| "item_outstanding"
	| "item_retired"
	| "readiness_unchanged"
	| "self_receipt"
	| "self_exception"
	| "return_not_required"
	| "waiver_required"
	| "already_received"
	| "quantity_required"
	| "excess_quantity"
	| "future_date"
	| "conflicting_history"
	/** Accessories handed out that the item's list does not hold, or more than it lists (#2170). */
	| "accessory_mismatch";
export type EquipmentOutcome =
	| { ok: true; id: string; revision: number }
	| { ok: false; reason: EquipmentRefusal };
/** The assignments one equipment handout issued, in line order (#2174). */
export type EquipmentHandoutIssued = {
	ok: true;
	handoutId: string;
	assignments: { lineIndex: number; assignmentId: string; revision: number }[];
};
/**
 * The outcome of `issue_handout`. A refusal caused by one line's equipment or terms
 * names its index, so the draft can mark it; `duplicate_item` names the line
 * repeating an item. A refusal concerning the whole handout (the date, the
 * employee, their employment or departure, scope over them, the policy, a
 * request conflict) has no `lineIndex`.
 */
export type EquipmentHandoutOutcome =
	| EquipmentHandoutIssued
	| { ok: false; reason: EquipmentRefusal | "duplicate_item"; lineIndex?: number };
/** What a command returns: a handout's outcome for `issue_handout`, else the single-record one. */
export type EquipmentCommandOutcome<Input = EquipmentChange> = unknown extends Input
	? EquipmentOutcome | EquipmentHandoutOutcome
	: Input extends { kind: "issue_handout" }
		? EquipmentHandoutOutcome
		: EquipmentOutcome;
export const equipmentFiltersSchema = z.strictObject({
	holderId: z.uuid().optional(),
	typeId: z.uuid().optional(),
	outstanding: z.boolean().optional(),
	overdue: z.boolean().optional(),
	former: z.boolean().optional(),
});
export type EquipmentFilters = z.infer<typeof equipmentFiltersSchema>;
export interface EquipmentHandoverView {
	exceptionId: string | null;
	id: string;
	quantity: number;
	actualDate: string | null;
	historical?: boolean;
	condition: EquipmentCondition;
	notes: string | null;
	actorId: string | null;
	actorName: string | null;
	recordedAt: string;
}
export interface EquipmentExceptionView {
	id: string;
	kind: "lost" | "waived";
	quantity: number;
	receivedQuantity: number;
	/** What can still be physically received against this decision. */
	receivableQuantity: number;
	reason: string;
	actorId: string | null;
	actorName: string | null;
	recordedAt: string;
	canReceive: boolean;
}
/** One accessory handed out with an assignment's item (#2170, ADR 0016), and how it is settled. */
export interface EquipmentAssignmentAccessoryView {
	id: string;
	name: string;
	/** How many were handed over, as originally recorded. */
	issuedQuantity: number;
	/** How many the settlement accounts for: `issuedQuantity` unless an issue correction amended it (#2171). */
	quantity: number;
	/** Physically received back, recoveries included. */
	receivedQuantity: number;
	lostQuantity: number;
	waivedQuantity: number;
	/** Still owed: always zero when issued to keep. */
	outstandingQuantity: number;
	/** The most a receipt may take now. */
	receivableQuantity: number;
}
/** An owed accessory closed as lost or return waived (#2171), and what was recovered since. */
export interface EquipmentAccessoryExceptionView {
	id: string;
	accessoryId: string;
	name: string;
	kind: "lost" | "waived";
	quantity: number;
	receivedQuantity: number;
	/** What can still be physically received against this decision. */
	receivableQuantity: number;
	reason: string;
	actorId: string | null;
	actorName: string | null;
	recordedAt: string;
	canReceive: boolean;
}
/** Accessories received back, with their item or later on their own. */
export interface EquipmentAccessoryReceiptView {
	id: string;
	accessoryId: string;
	name: string;
	/** As received, or as a receipt correction amended it; the correction keeps the previous count (#2171). */
	quantity: number;
	/** The item receipt they came back with, else null. */
	handoverId: string | null;
	/** The accessory loss or return waiver they were recovered against (#2171), else null. */
	exceptionId: string | null;
	actualDate: string;
	condition: EquipmentCondition;
	notes: string | null;
	actorId: string | null;
	actorName: string | null;
	recordedAt: string;
}
export interface EquipmentAssignmentView extends DisplayPhoto {
	/** Accessories handed out with the item, in list order; always empty for quantity equipment. */
	accessories: EquipmentAssignmentAccessoryView[];
	accessoryReceipts: EquipmentAccessoryReceiptView[];
	/** Owed accessories closed as lost or return waived (#2171), oldest first. */
	accessoryExceptions: EquipmentAccessoryExceptionView[];
	/** Staff may receive owed accessories on their own: the item is back and something is still receivable. */
	canReceiveAccessories: boolean;
	retention?: EquipmentRetentionView;
	caseHolds?: {
		id: string;
		kind: "place" | "release";
		reason: string;
		actorName: string | null;
		recordedAt: string;
	}[];
	correctionTransfers?: {
		destinationAssignmentId: string;
		expectedDestinationRevision: number;
		receiptId: string;
		issue: EquipmentHandoverView;
		/** The new holder's accessory lines, amendable with the transfer (#2173). */
		accessories: EquipmentAssignmentAccessoryView[];
	}[];
	canCorrect?: boolean;
	canCorrectReceipt?: boolean;
	canCorrectException?: boolean;
	corrections?: EquipmentCorrectionView[];
	lostQuantity: number;
	waivedQuantity: number;
	recoveredQuantity: number;
	exceptions: EquipmentExceptionView[];
	canCloseException: boolean;
	id: string;
	itemId: string | null;
	trackingMode: "individual" | "quantity";
	quantity: number;
	physicallyReceivedQuantity: number;
	outstandingQuantity: number;
	/** The most a normal receipt or transfer may receive: the outstanding return, or what is still held when issued to keep. */
	receivableQuantity: number;
	typeId: string;
	typeName: string;
	identifier: string;
	employeeId: string;
	holderName: string;
	/** The holder's own user image, read in the same organization-scoped row as the name. */
	holderImage: string | null;
	/** Manufacturer serial number of an individually identified item. */
	serialNumber: string | null;
	/** Optional organization-local usable-until date of an individually identified item (#2182). */
	usableUntilDate?: string | null;
	/** Live expiry flag (`today > usableUntilDate`), informational while held (ADR 0017). */
	pastUsableUntil?: boolean;
	/**
	 * Staff views only: transfers this assignment took part in. `in` marks an issue
	 * that a transfer created, `out` a receipt that started one. The counterpart name
	 * is present only while that holder is in the reader's scope.
	 */
	transfers?: {
		direction: "in" | "out";
		handoverId: string;
		counterpartName: string | null;
	}[];
	former: boolean;
	returnRequired: boolean;
	explicitDeadline: string | null;
	departureDeadline: string | null;
	effectiveDeadline: string | null;
	employmentPeriodId: string | null;
	departureId: string | null;
	deactivationId: string | null;
	/** The handout that issued this assignment, printable as a handout PDF (#2168). */
	handoutId: string | null;
	/** The holder's own language, which the handout PDF is preselected in. */
	handoutLanguage: EquipmentHandoutPdfLanguage;
	outstanding: boolean;
	overdue: boolean;
	held: boolean;
	revision: number;
	canReceive: boolean;
	/** Present only when the current actor can receive and the equipment is issuable after receipt. */
	transfer?: {
		expectedIssuanceRevision: number;
		defaultReturnRequired: boolean;
	};
	issue: EquipmentHandoverView;
	/** Latest physical receipt, retained for individual consumers. */
	receipt: EquipmentHandoverView | null;
	receipts: EquipmentHandoverView[];
}
export interface EquipmentRetentionView {
	lastActivityAt: string;
	expiresAt: string | null;
	caseHeld: boolean;
	status: "outstanding" | "case_hold" | "policy_required" | "due" | "retained";
}
export interface EquipmentCorrectionView {
	id: string;
	handoverId: string | null;
	exceptionId: string | null;
	/** The accessory receipt recorded on its own that this corrected (#2171); gone once corrected to zero. */
	accessoryReceiptId: string | null;
	expectedRevision: number;
	reason: string;
	before: EquipmentCorrectionValues;
	after: EquipmentCorrectionValues;
	actorId: string | null;
	actorName: string | null;
	recordedAt: string;
}
export interface EquipmentReadinessEventView {
	id: string;
	kind: "clearance" | "unavailable" | "retired";
	actorId: string | null;
	actorName: string | null;
	recordedAt: string;
}
export interface EquipmentReadinessItemView extends EquipmentItemView {
	personalHistoryCleaned?: boolean;
	canProposeCustodyReceipt?: boolean;
	custodyReceipt?: {
		id: string;
		actualDate: string;
		condition: EquipmentCondition;
		proposedBy: string | null;
		proposedByName?: string | null;
		confirmedByName?: string | null;
		proposedAt: string;
		confirmedBy: string | null;
		confirmedAt: string | null;
		canConfirm: boolean;
	};
	typeName: string;
	/** The item's type is archived, so the item's accessory list is read-only (#2169). */
	typeArchived: boolean;
	/** Active non-archived, non-retired item whose usable-until date falls within 30 days (#2182). */
	expiringSoon?: boolean;
	canClear: boolean;
	canMarkUnavailable: boolean;
	canRetire: boolean;
	history: EquipmentReadinessEventView[];
}
export interface EquipmentView {
	historicalContexts?: {
		id: string;
		employeeId: string;
		employmentPeriodId: string | null;
		startedOn: string | null;
		endedOn: string | null;
	}[];
	employmentPeriods?: {
		id: string;
		employeeId: string;
		startedOn: string | null;
		endedOn: string | null;
	}[];
	readinessItems: EquipmentReadinessItemView[];
	/** One item's page only: that item's photos and whether the reader may change them. */
	itemPhotos?: EquipmentItemPhotos;
	canManage: boolean;
	canAdminister: boolean;
	registrationTypes: ({
		id: string;
		name: string;
		defaultReturnRequired: boolean;
		/** Optional custom prefix for generated identifiers (#2181); null uses `EQ`. */
		identifierPrefix: string | null;
		/** Provisional next generated identifier for this type (#2181). */
		nextIdentifierPreview: string | null;
		/** Optional default equipment lifespan for prefilling registration (#2182). */
		defaultLifespan?: EquipmentDefaultLifespan | null;
		/** The defaults a new item starts with, offered as its handout checklist. */
		accessories: EquipmentAccessory[];
	} & DisplayPhoto)[];
	policyConfigured: boolean;
	timezone: string;
	today: string;
	assignments: EquipmentAssignmentView[];
	availableQuantityTypes: ({
		id: string;
		name: string;
		defaultReturnRequired: boolean;
		revision: number;
	} & DisplayPhoto)[];
	availableItems: ({
		id: string;
		identifier: string;
		typeId: string;
		typeName: string;
		defaultReturnRequired: boolean;
		revision: number;
		/** Optional organization-local last usable day inclusive (#2182). */
		usableUntilDate?: string | null;
		/** The item's own accessory list, offered unticked as its handout checklist. */
		accessories: EquipmentAccessory[];
	} & DisplayPhoto)[];
	/** Unheld available items eligible for historical holding entry, including past-usable-until items (#2182). */
	historicalItems?: ({
		id: string;
		identifier: string;
		typeId: string;
		typeName: string;
		defaultReturnRequired: boolean;
		revision: number;
		usableUntilDate?: string | null;
		accessories: EquipmentAccessory[];
	} & DisplayPhoto)[];
	employees: (EquipmentPickerPerson & {
		former: boolean;
		canIssue?: boolean;
	})[];
	types: { id: string; name: string }[];
}
/**
 * One individually identified item's page (#2103): staff with authority over the
 * item get its facts and its retained, in-scope assignments; its current holder
 * without that authority is pointed to their own assignment instead.
 */
export type EquipmentItemRead =
	| {
			kind: "item";
			item: EquipmentReadinessItemView;
			view: EquipmentView;
			/** Active individually tracked types the item may be corrected to; empty once its type is fixed. */
			typeOptions: { id: string; name: string }[];
	  }
	| { kind: "holder"; assignmentId: string };

/**
 * An employee as the equipment pickers show them (Q42): the person's own
 * avatar (`userId` seeds the generated one), and the position, team and role
 * the unified selector displays and searches. Who is offered stays a server
 * decision: officer scope, current or former, `canIssue`.
 */
export interface EquipmentPickerPerson {
	id: string;
	userId: string;
	name: string;
	image: string | null;
	position: string | null;
	role: "admin" | "manager" | "employee";
	/** The employee's primary team, only when it belongs to this organization. */
	team: { id: string; name: string } | null;
}

export const equipmentOfficerChangeSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("set_officer_grant"),
		...request,
		...revision,
		employeeId: z.uuid(),
		scope: z.enum(["all", "selected"]),
		teamIds: z.array(z.uuid()).max(500),
		employeeIds: z.array(z.uuid()).max(1000),
	}),
	z.strictObject({
		kind: z.literal("revoke_officer_grant"),
		...request,
		...revision,
		employeeId: z.uuid(),
	}),
]);
export type EquipmentOfficerChange = z.infer<
	typeof equipmentOfficerChangeSchema
>;
export interface EquipmentOfficerView {
	grants: {
		employeeId: string;
		name: string;
		scope: "all" | "selected";
		teamIds: string[];
		employeeIds: string[];
		revoked: boolean;
		current: boolean;
		revision: number;
	}[];
	employees: (EquipmentPickerPerson & { current: boolean })[];
	teams: { id: string; name: string }[];
}
