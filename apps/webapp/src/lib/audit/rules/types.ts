/** A check the export collector makes when the export runs. */
export type EntriesCheck =
	/** The employee sees the document (its current or, once gone, last recorded visibility). */
	| "personnel-file-document"
	/** The employee sees the custom field the entry names. */
	| "custom-field"
	/** The fob did not end because a colleague registered the card (decision O7). */
	| "kiosk-fob-end";

/**
 * Whether a committed entry may be handed to the external audit service. Raw inserts never are, even
 * of an `"allow"` action (`employee.updated` has both kinds of writer). Before such an insert moves to
 * `AuditTrail.record`, give it an action of its own declared `"never"`.
 */
export type AuditForwarding = "allow" | "never";

/** How the personal data export and the external audit service treat one audit action (ADR 0018). */
export interface AuditRule {
	/** The full entry about the employee, in the employee export. The admin export holds every entry. */
	entries: "shown" | "withheld" | { check: EntriesCheck };
	/** The action's name among the actor's actions on others; a check applies only to the named export. */
	actionsOnOthers: "include" | { check: "kiosk-fob-end"; exports: "employee" };
	forward: AuditForwarding;
	/** The writer stores the actor, not the subject, in `employee_id`. Closed set: never add to it. */
	employeeIdIsActor?: true;
}

/** How the personal data export treats one audited entity type, before any action rule. */
export interface AuditEntityRule {
	/** An employee, a record whose owner the export looks up, or anything else. */
	entityIdNames: "employee" | "owned-record" | "other";
	/** The row must never carry an `employee_id`, nor be written apart from its change (#2122). */
	employeeIdForbidden?: true;
	/** Never handed to the external audit service, whatever the action (#2138, #2115). */
	forward?: "never";
	/** Never among the actions on others, in either export, not even for an undeclared action (#2138). */
	actionsOnOthers?: "omit-when-not-subject";
	/** An entry its action rule does not withhold must pass this check, whatever the action. */
	entries?: { check: "personnel-file-document" };
}
