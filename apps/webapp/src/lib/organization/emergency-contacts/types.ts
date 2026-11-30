/**
 * The emergency contacts module's public types (#2110, spec #2107).
 * Client-safe: the settings UI renders these views and words these refusals.
 */
import type { EmergencyContactsFieldErrors, EmergencyContactValue } from "./validation";

/** One of the employee's emergency contacts, as everyone who sees it sees it: in full. */
export type EmergencyContact = EmergencyContactValue & { id: string };

/** What the viewer may do with these emergency contacts. */
export type EmergencyContactsViewer = {
	/** The viewer is the employee. */
	own: boolean;
	/** The employee and org admins change them directly; managers and team leads only read. */
	mayChange: boolean;
};

export type EmergencyContactsView = {
	employeeId: string;
	viewer: EmergencyContactsViewer;
	/** At most two, in the order the employee gave them. */
	emergencyContacts: EmergencyContact[];
	/** None unless the employee chose to give one. */
	privatePhoneNumber: string | null;
	/**
	 * What is stored now, as a token the form saves against: a save from a form
	 * opened before someone else's change is refused (`stale`) instead of undoing it.
	 */
	revision: string;
};

/** What a save did: whether anything changed, and whether the employee was told of it. */
export type EmergencyContactsSaveOutcome = { changed: boolean; notified: boolean };

export type EmergencyContactsRefusalCode =
	/** No such employee for this viewer: unknown, another organization's, or no right to see. */
	| "not_found"
	/** The viewer sees these emergency contacts but may not change them. */
	| "not_allowed"
	/** The employee has left: their emergency contacts are deleted and none are recorded. */
	| "former_employee"
	/** They changed since the form was opened: reload, then change them again. */
	| "stale"
	/** An employee has at most two emergency contacts. */
	| "too_many_contacts"
	/** The input is refused; `details` names each refused field. */
	| "invalid_input";

export type EmergencyContactsRefusalDetails = { fields?: EmergencyContactsFieldErrors };

export class EmergencyContactsRefusal extends Error {
	constructor(
		readonly code: EmergencyContactsRefusalCode,
		message: string,
		readonly details?: EmergencyContactsRefusalDetails,
	) {
		super(message);
		this.name = "EmergencyContactsRefusal";
	}
}
