import type { RefusalMessages } from "@/lib/organization-action/action-error-message";
import type { StatutoryAcknowledgementRefusal } from "@/lib/statutory/acknowledgements";
import type { MaternitySundayHolidayExceptionRefusal } from "@/lib/statutory/maternity/sunday-holiday-exception-review";

/** Every refusal acknowledging a Sunday or holiday exception can return, as admins read it. */
export const sundayHolidayExceptionRefusals = {
	statutory_finding_not_found: [
		"settings.contracts.reviews.maternitySundayHoliday.refusal.notFound",
		"This finding is no longer open. The list shows the current findings.",
	],
	statutory_finding_changed: [
		"settings.contracts.reviews.maternitySundayHoliday.refusal.changed",
		"The work changed since this list was loaded. Review it again before recording the exception.",
	],
	maternity_sunday_holiday_conditions: [
		"settings.contracts.reviews.maternitySundayHoliday.refusal.conditions",
		"Confirm every condition of the exception and choose a ground.",
	],
	maternity_sunday_holiday_substitute_day: [
		"settings.contracts.reviews.maternitySundayHoliday.refusal.substituteDay",
		"The week of this work has no work-free substitute day. Free a day from Monday to Saturday of that week first.",
	],
	statutory_reason_required: [
		"settings.contracts.reviews.maternitySundayHoliday.refusal.invalid",
		"This finding cannot be acknowledged. Reload the list and try again.",
	],
	statutory_subject_required: [
		"settings.contracts.reviews.maternitySundayHoliday.refusal.invalid",
		"This finding cannot be acknowledged. Reload the list and try again.",
	],
} as const satisfies RefusalMessages<
	MaternitySundayHolidayExceptionRefusal | StatutoryAcknowledgementRefusal
>;
