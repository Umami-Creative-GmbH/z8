import type { RefusalMessages } from "@/lib/organization-action/action-error-message";
import type { StatutoryAcknowledgementRefusal } from "@/lib/statutory/acknowledgements";
import type { MaternityEveningExceptionRefusal } from "@/lib/statutory/maternity/evening-exception-review";

/** Every refusal acknowledging an evening exception can return, as admins read it. */
export const eveningExceptionRefusals = {
	statutory_finding_not_found: [
		"settings.contracts.reviews.maternityEvening.refusal.notFound",
		"This finding is no longer open. The list shows the current findings.",
	],
	statutory_finding_changed: [
		"settings.contracts.reviews.maternityEvening.refusal.changed",
		"The work changed since this list was loaded. Review it again before recording the exception.",
	],
	maternity_evening_conditions: [
		"settings.contracts.reviews.maternityEvening.refusal.conditions",
		"Confirm every condition of the exception.",
	],
	maternity_evening_application_date: [
		"settings.contracts.reviews.maternityEvening.refusal.applicationDate",
		"The authority must have received the complete application by today and by the day of the work.",
	],
	maternity_evening_ended: [
		"settings.contracts.reviews.maternityEvening.refusal.ended",
		"A recorded refusal or provisional prohibition ends the exception for this application. Enter a later application, or withdraw the decision on the employee's page.",
	],
	statutory_reason_required: [
		"settings.contracts.reviews.maternityEvening.refusal.invalid",
		"This finding cannot be acknowledged. Reload the list and try again.",
	],
	statutory_subject_required: [
		"settings.contracts.reviews.maternityEvening.refusal.invalid",
		"This finding cannot be acknowledged. Reload the list and try again.",
	],
} as const satisfies RefusalMessages<
	MaternityEveningExceptionRefusal | StatutoryAcknowledgementRefusal
>;
