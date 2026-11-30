import type { RefusalMessages } from "@/lib/organization-action/action-error-message";
import type { StatutoryAcknowledgementRefusal } from "@/lib/statutory/acknowledgements";
import type { SundayRestAcknowledgementRefusal } from "@/lib/statutory/sunday-rest/acknowledge";

/** Every refusal documenting an ArbZG § 11 Sunday rest finding can return, as admins read it. */
export const sundayRestReviewRefusals = {
	sunday_rest_finding_not_open: [
		"settings.contracts.reviews.sundayRest.refusal.notOpen",
		"This finding is no longer open. The list shows the current ones.",
	],
	sunday_rest_finding_changed: [
		"settings.contracts.reviews.sundayRest.refusal.changed",
		"What this finding rests on changed since this list was loaded. Review it again.",
	],
	statutory_reason_required: [
		"settings.contracts.reviews.sundayRest.refusal.reasonRequired",
		"Explain what you reviewed and why.",
	],
	statutory_subject_required: [
		"settings.contracts.reviews.sundayRest.refusal.subjectRequired",
		"This finding cannot be documented. Reload the list and try again.",
	],
} as const satisfies RefusalMessages<
	SundayRestAcknowledgementRefusal | StatutoryAcknowledgementRefusal
>;
