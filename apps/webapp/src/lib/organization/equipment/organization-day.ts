import type { Temporal } from "temporal-polyfill";
import { instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";

/** The organization day a stored timestamp falls on, read in the organization's (or a plan's) zone. */
export function organizationDay(at: Date, timezone: string): Temporal.PlainDate {
	return plainDateAt(instantFromDate(at), timezone);
}
