/**
 * The refusals every documenting command shares (#2204): one code, and one message, per situation
 * in every monitor. The client maps the code to its translated text; an unknown code falls back to
 * the generic one. Monitor-specific refusals (a Minijob month that is not acknowledgeable, a draft
 * on-call shift, the maternity conditions) keep their own codes, listed in
 * `DocumentationRefusalCode`, and go through `refuseDocumentation`.
 */
import { ValidationError } from "@/lib/effect/errors";
import type { StatutoryAcknowledgementRefusal } from "../acknowledgements";

export type StatutoryDocumentationRefusal =
	/** No such finding now, it has no acknowledgement subject, or one of another acknowledgement kind. */
	| "statutory_finding_not_found"
	/** The finding's input fingerprint, or the figures it documents, differ from what was shown. */
	| "statutory_finding_changed"
	/** The request names no valid subject (a week that does not start on Monday, a malformed month). */
	| "statutory_invalid_subject"
	/**
	 * A blank reason (refused by the command before any read, and again by storage), or a finding
	 * without subject (refused by storage).
	 */
	| StatutoryAcknowledgementRefusal;

/**
 * Every code a documenting command refuses with: the shared ones and the few a monitor keeps for
 * itself. A monitor's refusal type picks its codes from here, so the client maps them all.
 */
export type DocumentationRefusalCode =
	| StatutoryDocumentationRefusal
	/** Minijob: above twice the cap, or the third exceedance within 12 months. */
	| "minijob_exceedance_not_acknowledgeable"
	/**
	 * Youth sector exception: night work names no permission of § 14 JArbSchG, or other work names
	 * one.
	 */
	| "jarbschg_section_14_permission"
	/** On-call: the shift is a draft, so it announces no call to agree to. */
	| "on_call_shift_not_published"
	/** Maternity evening exception: one of the conditions of § 28 is not confirmed. */
	| "maternity_evening_conditions"
	/** Maternity evening exception: not a day, after today, or after the day of the work. */
	| "maternity_evening_application_date"
	/**
	 * Maternity evening exception: a refusal or provisional prohibition in force during the work
	 * decided on that application.
	 */
	| "maternity_evening_ended"
	/**
	 * Maternity Sunday and holiday exception: one of the conditions of § 6 Abs. 1 is not confirmed,
	 * or the ground is none of § 10 ArbZG.
	 */
	| "maternity_sunday_holiday_conditions"
	/** Maternity Sunday and holiday exception: the week of the work has no work-free substitute day. */
	| "maternity_sunday_holiday_substitute_day";

/** A refusal of documenting a finding: a `ValidationError` carrying `refusal` and `field`. */
export function refuseDocumentation(
	refusal: DocumentationRefusalCode,
	message: string,
	field?: string,
): ValidationError {
	return new ValidationError({ message, refusal, ...(field ? { field } : {}) });
}

export function findingNotFound(field?: string): ValidationError {
	return refuseDocumentation(
		"statutory_finding_not_found",
		"This finding no longer exists. Reload the list to see the current findings.",
		field,
	);
}

export function findingChanged(field?: string): ValidationError {
	return refuseDocumentation(
		"statutory_finding_changed",
		"The finding changed since it was shown. Review it again.",
		field,
	);
}

/** Free-text evidence whose reason is blank: refused before anything is read. */
export function reasonRequired(): ValidationError {
	return refuseDocumentation(
		"statutory_reason_required",
		"Explain why the finding is acknowledged",
		"reason",
	);
}

export function invalidSubject(field: string, message: string): ValidationError {
	return refuseDocumentation("statutory_invalid_subject", message, field);
}
