/**
 * The refusals every documenting command shares (#2204): one code, and one message, per situation
 * in every monitor. The client maps the code to its translated text; an unknown code falls back to
 * the generic one. Monitor-specific refusals (a Minijob month that is not acknowledgeable, a draft
 * on-call shift, the maternity conditions) keep their own codes and go through `refuseDocumentation`.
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

/** A refusal of documenting a finding: a `ValidationError` carrying `refusal` and `field`. */
export function refuseDocumentation(
	refusal: StatutoryDocumentationRefusal | (string & {}),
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
