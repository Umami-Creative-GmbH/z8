import type { Temporal } from "temporal-polyfill";
import { comparePlainDates, parsePlainDate } from "@/lib/datetime/temporal-core";

export const EQUIPMENT_LIFESPAN_UNITS = ["days", "months"] as const;
export type EquipmentLifespanUnit = (typeof EQUIPMENT_LIFESPAN_UNITS)[number];

export interface EquipmentDefaultLifespan {
	value: number;
	unit: EquipmentLifespanUnit;
}

/** Upper bounds keeping calendar math safely within Temporal and PostgreSQL date ranges. */
export const EQUIPMENT_LIFESPAN_MAX = {
	days: 36500,
	months: 1200,
} as const;

/** "Expiring soon" covers usable-until dates from today through today + 30 days (#2182). */
export const EQUIPMENT_EXPIRING_SOON_DAYS = 30;

function toPlainDate(value: string | Temporal.PlainDate): Temporal.PlainDate {
	return typeof value === "string" ? parsePlainDate(value) : value;
}

/**
 * Whether an item is past its usable-until date in the organization's timezone
 * (ADR 0017). The usable-until date itself is inclusive, so expiry starts on
 * `usableUntilDate + 1 day`.
 */
export function isPastUsableUntil(
	usableUntilDate: string | null | undefined,
	today: string | Temporal.PlainDate,
): boolean {
	if (!usableUntilDate) return false;
	return comparePlainDates(toPlainDate(today), parsePlainDate(usableUntilDate)) > 0;
}

/**
 * Whether an item's usable-until date falls within today through today + 30
 * calendar days (inclusive), excluding already-past dates (#2182).
 */
export function isExpiringSoon(
	usableUntilDate: string | null | undefined,
	today: string | Temporal.PlainDate,
): boolean {
	if (!usableUntilDate) return false;
	const todayDate = toPlainDate(today);
	const target = parsePlainDate(usableUntilDate);
	if (comparePlainDates(todayDate, target) > 0) return false;
	return (
		comparePlainDates(target, todayDate.add({ days: EQUIPMENT_EXPIRING_SOON_DAYS })) <= 0
	);
}

/**
 * Computes the prefilled usable-until date (`today + lifespan`) in the
 * organization's timezone for item registration (#2182).
 */
export function prefillUsableUntilDate(
	today: string | Temporal.PlainDate,
	lifespan: EquipmentDefaultLifespan | null | undefined,
): string {
	if (!lifespan) return "";
	const todayDate = toPlainDate(today);
	return (
		lifespan.unit === "days"
			? todayDate.add({ days: lifespan.value })
			: todayDate.add({ months: lifespan.value })
	).toString();
}

export function defaultLifespanFromColumns(
	value: number | null,
	unit: EquipmentLifespanUnit | null,
): EquipmentDefaultLifespan | null {
	return value !== null && unit !== null ? { value, unit } : null;
}
