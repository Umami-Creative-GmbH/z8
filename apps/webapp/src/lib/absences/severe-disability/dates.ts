import { Temporal } from "temporal-polyfill";
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { SevereDisabilityDates } from "./types";

/** A period as plain dates; `validUntil` is the last eligible day, null while open-ended. */
export type SevereDisabilityPeriodDates = { validFrom: PlainDate; validUntil: PlainDate | null };

function plainDateOrNull(value: string): PlainDate | null {
	try {
		return parsePlainDate(value);
	} catch {
		return null;
	}
}

/**
 * The dates HR entered for a period: valid-from is required and may lie in the
 * past; an empty valid-until means open-ended. The period may not end before it
 * starts.
 */
export function parseSevereDisabilityDates(input: {
	validFrom: string;
	validUntil: string | null;
}): { ok: true; value: SevereDisabilityDates } | { ok: false } {
	const validFrom = plainDateOrNull(input.validFrom);
	if (!validFrom) return { ok: false };
	if (input.validUntil === null || input.validUntil === "") {
		return { ok: true, value: { validFrom: validFrom.toString(), validUntil: null } };
	}
	const validUntil = plainDateOrNull(input.validUntil);
	if (!validUntil || comparePlainDates(validUntil, validFrom) < 0) return { ok: false };
	return {
		ok: true,
		value: { validFrom: validFrom.toString(), validUntil: validUntil.toString() },
	};
}

/** Whether the period holds on at least one day of the calendar (leave) year. */
export function periodTouchesLeaveYear(period: SevereDisabilityPeriodDates, year: number): boolean {
	const firstDay = Temporal.PlainDate.from({ year, month: 1, day: 1 });
	const lastDay = Temporal.PlainDate.from({ year, month: 12, day: 31 });
	if (comparePlainDates(period.validFrom, lastDay) > 0) return false;
	return period.validUntil === null || comparePlainDates(period.validUntil, firstDay) >= 0;
}
