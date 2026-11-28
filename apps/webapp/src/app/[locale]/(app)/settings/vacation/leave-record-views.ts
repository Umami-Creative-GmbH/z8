import { revalidatePath } from "next/cache";
import { z } from "zod";

/** An organization-local calendar date (`YYYY-MM-DD`) entered for a leave record. */
export const plainDateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Every view a change to an employee's carried-leave records (spec #2057) can show in: HR's
 * vacation settings, the employee's and the team's absences pages with the balance, and the
 * dashboard balance widget. A documented opportunity, for example, dates covered days in the
 * balance (ADR 0008).
 */
export function revalidateLeaveRecordViews() {
	revalidatePath("/[locale]/(app)/settings/vacation", "layout");
	revalidatePath("/[locale]/(app)/absences", "page");
	revalidatePath("/[locale]/(app)/team/absences", "page");
	revalidatePath("/[locale]/(app)/dashboard", "page");
}
