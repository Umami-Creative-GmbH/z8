/**
 * The request check of documenting a compliance-week finding (ArbZG working-time average, working
 * student): the week a request names must be a Monday. Pure, so the documenting command refuses a
 * malformed week before anything is read; the review projection re-judges the Monday it returns.
 */
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { invalidSubject } from "./documenting/refusals";

/** Refuses `weekStart` with `statutory_invalid_subject` unless it is a Monday, `YYYY-MM-DD`. */
export function checkComplianceWeekStart(weekStart: string): PlainDate {
	let monday: PlainDate;
	try {
		monday = parsePlainDate(weekStart);
	} catch {
		throw invalidSubject("weekStart", "Dates must use YYYY-MM-DD");
	}
	if (monday.dayOfWeek !== 1) {
		throw invalidSubject("weekStart", "A compliance week starts on Monday");
	}
	return monday;
}
