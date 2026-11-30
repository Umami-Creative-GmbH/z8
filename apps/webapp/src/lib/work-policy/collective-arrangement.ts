/**
 * The § 12 ArbZG collective arrangement of a work policy version's regulation (#2125): a collective
 * agreement, or a works agreement based on one, under which the employees on that policy have fewer
 * free Sundays a year (§ 12 Satz 1 Nr. 1) or another replacement rule for public holidays on a
 * Werktag (§ 12 Satz 1 Nr. 2). Never the Sunday replacement window. Pure and client-safe; the
 * `work_policy_regulation_collective_arrangement_check` constraint enforces the same rules.
 */

/**
 * The sectors of § 12 Satz 1 Nr. 1 ArbZG with the fewest free Sundays a year each may agree on. Any
 * other sector may agree on a holiday rule (Nr. 2 names no sector) but keeps the 15 Sundays.
 */
export const collectiveArrangementSectorFloors = {
	/** § 10 Abs. 1 Nr. 2: public safety and order, courts, authorities, defence. */
	public_order: 10,
	/** § 10 Abs. 1 Nr. 3: hospitals and other establishments of treatment, care and support. */
	hospital_care: 10,
	/** § 10 Abs. 1 Nr. 4: restaurants, catering, accommodation, and households. */
	hospitality_household: 10,
	/** § 10 Abs. 1 Nr. 10: transport operators, transport and picking of perishable goods. */
	transport: 10,
	broadcasting: 8,
	theatre: 8,
	orchestra: 8,
	/** Schaustellungen. */
	shows: 8,
	/** Filmtheater. */
	cinema: 6,
	animal_husbandry: 6,
	other: 15,
} as const;

export type CollectiveArrangementSector = keyof typeof collectiveArrangementSectorFloors;

export const collectiveArrangementSectors = Object.keys(
	collectiveArrangementSectorFloors,
) as CollectiveArrangementSector[];

export function isCollectiveArrangementSector(
	sector: string,
): sector is CollectiveArrangementSector {
	return Object.hasOwn(collectiveArrangementSectorFloors, sector);
}

/** The fewest free Sundays a year the sector may agree on; without a known sector the lowest of any. */
export function agreedFreeSundaysFloor(sector: string): number {
	return isCollectiveArrangementSector(sector)
		? collectiveArrangementSectorFloors[sector]
		: Math.min(...Object.values(collectiveArrangementSectorFloors));
}

/**
 * What replaces a worked public holiday on a Werktag: the statutory window, a compensation window
 * of its own, or no replacement day at all.
 */
export const collectiveArrangementHolidayRules = ["statutory", "own_window", "none"] as const;
export type CollectiveArrangementHolidayRule = (typeof collectiveArrangementHolidayRules)[number];

/** An arrangement only ever lowers the 15 free Sundays of § 11 Abs. 1 ArbZG. */
export const MAX_AGREED_FREE_SUNDAYS = 15;
/** An own window counts the worked day, so it needs a second day to hold a replacement day. */
export const MIN_HOLIDAY_WINDOW_DAYS = 2;
/** § 12 sets no longest compensation period; a year keeps the days a judgement reads bounded. */
export const MAX_HOLIDAY_WINDOW_DAYS = 366;
/** In code points of the stored reference, as PostgreSQL counts them. */
export const MAX_ARRANGEMENT_REFERENCE_LENGTH = 500;

/**
 * What a stored reference never holds, as the inside of a regex bracket that JavaScript and
 * PostgreSQL read alike: control characters and all white space but the plain space, line breaks
 * included. Spelled out because `\s` is another set in each, and in PostgreSQL the locale's.
 */
export const ARRANGEMENT_REFERENCE_BREAKS =
	"\\u0000-\\u001F\\u007F-\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF";

const referenceBreaks = new RegExp(`[ ${ARRANGEMENT_REFERENCE_BREAKS}]+`, "g");

/** The reference as stored: one line of words separated by single spaces. */
function canonicalReference(reference: string): string {
	return reference.replace(referenceBreaks, " ").trim();
}

export interface CollectiveArrangement {
	/** The collective agreement (or works agreement based on one) it rests on. */
	readonly reference: string;
	readonly sector: CollectiveArrangementSector;
	/** Agreed free Sundays per calendar year, from the sector's floor to 15. */
	readonly minFreeSundays: number;
	readonly holidayRule: CollectiveArrangementHolidayRule;
	/** Calendar days of the own window, the worked holiday included; null for the other rules. */
	readonly holidayWindowDays: number | null;
}

/** An arrangement as entered: sector and holiday rule may be anything until it is checked. */
export interface CollectiveArrangementInput extends Omit<
	CollectiveArrangement,
	"sector" | "holidayRule"
> {
	readonly sector: string;
	readonly holidayRule: string;
}

export type CollectiveArrangementRefusal =
	| "collective_arrangement_reference_required"
	| "collective_arrangement_sector_required"
	| "collective_arrangement_minimum_below_floor"
	| "collective_arrangement_minimum_above_statutory"
	| "collective_arrangement_holiday_rule_invalid"
	| "collective_arrangement_holiday_window_invalid";

export interface RefusedCollectiveArrangement {
	readonly field: keyof CollectiveArrangement;
	readonly refusal: CollectiveArrangementRefusal;
	readonly message: string;
}

/** Why the arrangement cannot be saved: at most one refusal per field, none when it can. */
export function collectiveArrangementRefusals(
	arrangement: CollectiveArrangementInput,
): RefusedCollectiveArrangement[] {
	const refusals: RefusedCollectiveArrangement[] = [];
	const refuse = (
		field: keyof CollectiveArrangement,
		refusal: CollectiveArrangementRefusal,
		message: string,
	) => refusals.push({ field, refusal, message });
	const { reference, sector, minFreeSundays, holidayRule, holidayWindowDays } = arrangement;

	const { length } = [...canonicalReference(reference)];
	if (length === 0 || length > MAX_ARRANGEMENT_REFERENCE_LENGTH) {
		refuse(
			"reference",
			"collective_arrangement_reference_required",
			`A collective arrangement needs a reference of at most ${MAX_ARRANGEMENT_REFERENCE_LENGTH} characters`,
		);
	}
	if (!isCollectiveArrangementSector(sector)) {
		refuse(
			"sector",
			"collective_arrangement_sector_required",
			"A collective arrangement needs its sector",
		);
	}
	const floor = agreedFreeSundaysFloor(sector);
	if (minFreeSundays > MAX_AGREED_FREE_SUNDAYS) {
		refuse(
			"minFreeSundays",
			"collective_arrangement_minimum_above_statutory",
			`The agreed minimum must be at most ${MAX_AGREED_FREE_SUNDAYS} free Sundays`,
		);
	} else if (!Number.isInteger(minFreeSundays) || minFreeSundays < floor) {
		refuse(
			"minFreeSundays",
			"collective_arrangement_minimum_below_floor",
			`The agreed minimum must be a whole number of at least ${floor} free Sundays`,
		);
	}
	if (!collectiveArrangementHolidayRules.some((rule) => rule === holidayRule)) {
		refuse(
			"holidayRule",
			"collective_arrangement_holiday_rule_invalid",
			"A collective arrangement needs its holiday rule",
		);
	} else if (holidayRule !== "own_window") {
		if (holidayWindowDays !== null) {
			refuse(
				"holidayWindowDays",
				"collective_arrangement_holiday_window_invalid",
				"Only an own holiday window takes a number of days",
			);
		}
	} else if (
		holidayWindowDays === null ||
		!Number.isInteger(holidayWindowDays) ||
		holidayWindowDays < MIN_HOLIDAY_WINDOW_DAYS ||
		holidayWindowDays > MAX_HOLIDAY_WINDOW_DAYS
	) {
		refuse(
			"holidayWindowDays",
			"collective_arrangement_holiday_window_invalid",
			`The holiday window must be ${MIN_HOLIDAY_WINDOW_DAYS} to ${MAX_HOLIDAY_WINDOW_DAYS} days`,
		);
	}
	return refusals;
}

/** The columns of `work_policy_regulation` that hold the arrangement; all null without one. */
export interface CollectiveArrangementColumns {
	readonly collectiveArrangementReference: string | null;
	readonly collectiveArrangementSector: CollectiveArrangementSector | null;
	readonly collectiveArrangementMinFreeSundays: number | null;
	readonly collectiveArrangementHolidayRule: CollectiveArrangementHolidayRule | null;
	readonly collectiveArrangementHolidayWindowDays: number | null;
}

/** The arrangement a regulation row holds, or null. */
export function collectiveArrangementOf(
	row: CollectiveArrangementColumns,
): CollectiveArrangement | null {
	const {
		collectiveArrangementReference: reference,
		collectiveArrangementSector: sector,
		collectiveArrangementMinFreeSundays: minFreeSundays,
		collectiveArrangementHolidayRule: holidayRule,
	} = row;
	if (!reference || !sector || !minFreeSundays || !holidayRule) return null;
	return {
		reference,
		sector,
		minFreeSundays,
		holidayRule,
		holidayWindowDays: row.collectiveArrangementHolidayWindowDays,
	};
}

/** The columns that store an arrangement, or its absence. */
export function collectiveArrangementColumns(
	arrangement: CollectiveArrangement | null,
): CollectiveArrangementColumns {
	return {
		collectiveArrangementReference: arrangement ? canonicalReference(arrangement.reference) : null,
		collectiveArrangementSector: arrangement?.sector ?? null,
		collectiveArrangementMinFreeSundays: arrangement?.minFreeSundays ?? null,
		collectiveArrangementHolidayRule: arrangement?.holidayRule ?? null,
		collectiveArrangementHolidayWindowDays: arrangement?.holidayWindowDays ?? null,
	};
}
