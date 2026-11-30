import "server-only";

import { AuditAction } from "@/lib/audit-logger";
import { employmentEndingAuditMetadata } from "@/lib/employee-lifecycle/employment-ending/cause";
import type { EmploymentEndingParticipant } from "@/lib/employee-lifecycle/employment-ending/types";
import { countedChecklistItems } from "@/lib/employee-lifecycle/reactivation-checklist";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { deleteEmergencyContactsOf, loadEmergencyContacts } from "./store";
import { lockEmergencyContacts } from "./write-transaction";

/** What an ending would delete now: how many, never a name or number. */
export type EmergencyContactsEndingPlan = {
	emergencyContacts: number;
	privatePhoneNumber: boolean;
};
/** What an ending deleted. */
export type EmergencyContactsEndingApplied = {
	deletedEmergencyContacts: number;
	deletedPrivatePhoneNumber: boolean;
};

/**
 * The employee's emergency contacts and private phone number are deleted when
 * the employment ends (#2111, spec #2107), for every cause: the organization
 * keeps no third party's contact data it no longer needs. Deleted under the
 * module's write lock inside the cause's transaction, so a save that waited for
 * the ending finds the employee gone and is refused; always applied, not only
 * what the plan counted. Audited without values under the ending's actor
 * (`emergency_contacts.changed` with the removed count,
 * `private_phone_number.changed` with `removed`). Nobody is told: the former
 * employee no longer reaches Z8. Nothing brings them back; after a reactivation
 * the checklist says they were deleted, so the employee enters them again.
 * A second run finds nothing and deletes nothing.
 */
export const emergencyContactsEndingParticipant: EmploymentEndingParticipant<
	EmergencyContactsEndingPlan,
	EmergencyContactsEndingApplied,
	"emergencyContacts"
> = {
	key: "emergencyContacts",
	async plan(reader, ctx) {
		const stored = await loadEmergencyContacts(reader as DatabaseClient, ctx);
		return {
			emergencyContacts: stored.emergencyContacts.length,
			privatePhoneNumber: stored.privatePhoneNumber !== null,
		};
	},
	async apply(tx, _plan, ctx) {
		const scope = { organizationId: ctx.organizationId, employeeId: ctx.employeeId };
		const client = tx as DatabaseClient;
		await lockEmergencyContacts(client, scope);
		const deleted = await deleteEmergencyContactsOf(client, scope);
		const entry = {
			organizationId: ctx.organizationId,
			actorUserId: ctx.actorUserId,
			targetType: "employee",
			targetId: ctx.employeeId,
			employeeId: ctx.employeeId,
		} as const;
		const cause = employmentEndingAuditMetadata(ctx);
		if (deleted.emergencyContacts > 0) {
			await ctx.audit.record(client, {
				...entry,
				action: AuditAction.EMERGENCY_CONTACTS_CHANGED,
				metadata: { added: 0, changed: 0, removed: deleted.emergencyContacts, ...cause },
			});
		}
		if (deleted.privatePhoneNumber) {
			await ctx.audit.record(client, {
				...entry,
				action: AuditAction.PRIVATE_PHONE_NUMBER_CHANGED,
				metadata: { outcome: "removed", ...cause },
			});
		}
		return {
			applied: {
				deletedEmergencyContacts: deleted.emergencyContacts,
				deletedPrivatePhoneNumber: deleted.privatePhoneNumber,
			},
		};
	},
	reactivationItems: (applied, subject) => [
		...countedChecklistItems({
			group: "emergencyContacts",
			kind: "emergency_contacts",
			count: applied.deletedEmergencyContacts,
			href: `/settings/employees/${subject.employeeId}`,
		}),
		...(applied.deletedPrivatePhoneNumber
			? [
					{
						group: "emergencyContacts",
						kind: "private_phone_number",
						href: `/settings/employees/${subject.employeeId}`,
					} as const,
				]
			: []),
	],
};
