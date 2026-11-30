/**
 * What an on-call finding is about, read from its kind and subject key. Pure: shared by the monitor,
 * its views and the client.
 */

const SHIFT_PREFIX = "shift:";
const TERMS_PREFIX = "terms:";

export function shiftSubjectKey(shiftId: string): string {
	return `${SHIFT_PREFIX}${shiftId}`;
}

/** The shift of a `shift:<id>` subject; null for any other subject. */
export function shiftIdOfSubject(subjectKey: string): string | null {
	return subjectKey.startsWith(SHIFT_PREFIX) ? subjectKey.slice(SHIFT_PREFIX.length) : null;
}

export function termsSubjectKey(employmentHistoryId: string): string {
	return `${TERMS_PREFIX}${employmentHistoryId}`;
}

/** The employment history row of a `terms:<id>` subject; null for any other subject. */
export function termsIdOfSubject(subjectKey: string): string | null {
	return subjectKey.startsWith(TERMS_PREFIX) ? subjectKey.slice(TERMS_PREFIX.length) : null;
}

/**
 * The findings about one shift as a call, which an org admin records the employee's agreement for;
 * the rest are only listed (a short call may span several shifts).
 */
export type OnCallAgreementFindingKind = "on_call_short_notice" | "on_call_outside_frame";

export function isOnCallAgreementFindingKind(kind: string): kind is OnCallAgreementFindingKind {
	return kind === "on_call_short_notice" || kind === "on_call_outside_frame";
}
