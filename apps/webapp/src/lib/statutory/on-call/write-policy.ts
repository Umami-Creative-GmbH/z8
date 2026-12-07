/**
 * The on-call write policy of the documenting command (#2204): documenting an employee's agreement
 * to a call judges the finding and records the agreement in one transaction that holds back every
 * writer of what the finding's fingerprint depends on (`lockOnCallCall`). The locked assignee, day
 * and timezone are the resolved target the review projection re-judges.
 *
 * Only a published shift takes an agreement: a draft announces no call yet. A shift reassigned
 * while the admin documented it concerns another employee now, so the finding they were shown is
 * refused as changed.
 */
import { and, eq } from "drizzle-orm";
import { organization } from "@/db/auth-schema";
import { employee, shift } from "@/db/schema";
import type { PlainDate } from "@/lib/datetime/temporal-core";
import { NotFoundError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { shiftCalendarDate } from "@/lib/scheduling/shift-date";
import { resolveOrganizationTimezone } from "@/lib/timezone/resolve-timezone";
import { findingChanged, refuseDocumentation } from "../documenting/refusals";
import type { DocumentationWritePolicy } from "../documenting/write-policy";

/** Opens the transaction an agreement is judged and recorded in. */
export type OnCallDocumentationDb = Pick<DatabaseClient, "transaction">;
type OnCallDocumentationTx = Parameters<Parameters<OnCallDocumentationDb["transaction"]>[0]>[0];

/** What the request names: the shift whose call the employee agreed to. */
export interface OnCallAgreementTarget {
	readonly shiftId: string;
}

/** The call as locked inside the organization. */
export interface LockedOnCallCall {
	readonly shiftId: string;
	/** The shift's assignee, who agreed to the call. */
	readonly employeeId: string;
	/** The shift's calendar day in the organization's timezone. */
	readonly day: PlainDate;
	readonly timezone: string;
}

function shiftNotFound(shiftId: string): NotFoundError {
	return new NotFoundError({
		message: "Shift not found",
		entityType: "shift",
		entityId: shiftId,
	});
}

/**
 * Locks, until `tx` ends, what a call's findings depend on, and returns the locked call with the
 * organization's timezone; null when the call was reassigned meanwhile. Lock order of the terms
 * writers and the employee lifecycle: organization, employee, then the shift.
 *
 * - organization `FOR SHARE`: the timezone writer takes `FOR NO KEY UPDATE`;
 * - the assignee `FOR KEY SHARE` (which the insert takes anyway): every writer that changes the
 *   frame takes the employee row `FOR UPDATE` (policy retirement does not, but it copies the frame);
 * - the shift `FOR SHARE`: conflicts with any edit, reassignment, publication or deletion.
 *
 * Under read committed each later statement sees what the writers waited for have committed.
 */
async function lockOnCallCall(tx: OnCallDocumentationTx, organizationId: string, shiftId: string) {
	const [org] = await tx
		.select({ timezone: organization.timezone })
		.from(organization)
		.where(eq(organization.id, organizationId))
		.for("share");
	const ofShift = and(eq(shift.id, shiftId), eq(shift.organizationId, organizationId));
	const [assigned] = await tx
		.select({ employeeId: shift.employeeId })
		.from(shift)
		.where(ofShift)
		.limit(1);
	if (!assigned?.employeeId) throw shiftNotFound(shiftId);
	const [assignee] = await tx
		.select({ id: employee.id })
		.from(employee)
		.where(and(eq(employee.id, assigned.employeeId), eq(employee.organizationId, organizationId)))
		.for("key share");
	// react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- Employee lifecycle writers lock the employee before the shift. Preserve that order.
	const [row] = await tx
		.select({ employeeId: shift.employeeId, date: shift.date, status: shift.status })
		.from(shift)
		.where(ofShift)
		.for("share");
	if (!row?.employeeId) throw shiftNotFound(shiftId);
	if (row.employeeId !== assigned.employeeId) return null;
	// The assignee within the organization, judged only once the locked shift still names them: a
	// former assignee removed by the reassigning writer leaves the call changed, not missing.
	if (!assignee) throw shiftNotFound(shiftId);
	return {
		employeeId: row.employeeId,
		date: row.date,
		status: row.status,
		timezone: resolveOrganizationTimezone(org?.timezone).timezone,
	};
}

/**
 * Takes the call's locks in one transaction, refuses a reassigned call (`statutory_finding_changed`)
 * and a draft (`on_call_shift_not_published`), and judges and records on the transaction with the
 * locked timezone and the request's "now".
 */
export const onCallWritePolicy: DocumentationWritePolicy<
	OnCallDocumentationDb,
	OnCallAgreementTarget,
	LockedOnCallCall
> = {
	run(db, scope, target, body) {
		return db.transaction(async (tx) => {
			const call = await lockOnCallCall(tx, scope.organizationId, target.shiftId);
			if (!call) throw findingChanged("expectedFingerprint");
			if (call.status !== "published") {
				// A draft announces no call yet: there is nothing the employee could have agreed to.
				throw refuseDocumentation(
					"on_call_shift_not_published",
					"Publish the shift before documenting the employee's agreement",
					"shiftId",
				);
			}
			return body({
				db: tx,
				organizationId: scope.organizationId,
				actorUserId: scope.actorUserId,
				now: scope.now,
				timezone: async () => call.timezone,
				target: {
					shiftId: target.shiftId,
					employeeId: call.employeeId,
					day: shiftCalendarDate(call.date, call.timezone),
					timezone: call.timezone,
				},
			});
		});
	},
};
