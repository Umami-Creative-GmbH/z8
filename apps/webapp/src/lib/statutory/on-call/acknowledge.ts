/**
 * Documents an on-call employee's voluntary agreement to a call that § 12 Abs. 3 TzBfG does not
 * oblige them to work: one announced with less than four full days' notice (#1992), or one outside
 * the employer-defined frame (#2134). They are separate findings with separate agreements. The
 * finding is recomputed here, server-side, and its own subject and input fingerprint are recorded: a
 * client never supplies them. The client sends the fingerprint it showed as a precondition only, so
 * nobody documents an agreement to a call they never saw (a shift moved meanwhile is refused). The
 * finding is judged and the agreement recorded in one transaction that holds back every writer of what
 * the fingerprint depends on (`lockOnCallCall`).
 *
 * Moving the shift to another day, reassigning it or re-announcing it before it starts changes both
 * fingerprints and makes the agreements stale. Correcting the times after the shift started leaves
 * the notice agreement current but not the frame agreement, which covers the call's times; a changed
 * frame, even one changed back, makes the latter stale as well. Only a published shift takes an agreement: a draft announces
 * no call yet. Neither publishing nor clocking is ever blocked by these findings.
 */
import { and, eq } from "drizzle-orm";
import { organization } from "@/db/auth-schema";
import { employee, shift } from "@/db/schema";
import type { Instant } from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { shiftCalendarDate } from "@/lib/scheduling/shift-date";
import { resolveOrganizationTimezone } from "@/lib/timezone/resolve-timezone";
import {
	recordStatutoryAcknowledgement,
	type StatutoryAcknowledgementRecord,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { type OnCallAgreementFindingKind, shiftSubjectKey } from "./finding-subject";
import { evaluateOnCallFindings, type OnCallFinding } from "./monitor";

export type OnCallAcknowledgementRefusal =
	| "on_call_notice_shift_not_published"
	| "on_call_notice_finding_not_open"
	| "on_call_notice_finding_changed"
	| "on_call_frame_shift_not_published"
	| "on_call_frame_finding_not_open"
	| "on_call_frame_finding_changed";

type AcknowledgeDb = Pick<DatabaseClient, "transaction">;
type AcknowledgeTx = Parameters<Parameters<AcknowledgeDb["transaction"]>[0]>[0];

interface OnCallAgreementInput {
	readonly organizationId: string;
	readonly actorUserId: string;
	readonly shiftId: string;
	/** The finding's fingerprint as the admin was shown it: they agree to those figures only. */
	readonly expectedFingerprint: string;
	readonly reason: string;
	readonly legalNote?: string | null;
	readonly now: Instant;
}

/** One kind of per-shift finding an employee can agree to. */
interface OnCallAgreementKind {
	readonly findingKind: OnCallAgreementFindingKind;
	readonly refusals: Readonly<
		Record<"notPublished" | "notOpen" | "changed", OnCallAcknowledgementRefusal>
	>;
	readonly metadata: (
		finding: OnCallFinding,
	) => Readonly<Record<string, string | number | boolean | null>>;
}

/** The employee agreed to work a call announced with less than four full days' notice. */
export function acknowledgeOnCallShortNotice(
	db: AcknowledgeDb,
	input: OnCallAgreementInput,
): Promise<StatutoryAcknowledgementRecord> {
	return recordOnCallAgreement(db, input, {
		findingKind: "on_call_short_notice",
		refusals: {
			notPublished: "on_call_notice_shift_not_published",
			notOpen: "on_call_notice_finding_not_open",
			changed: "on_call_notice_finding_changed",
		},
		metadata: (finding) => ({
			shiftDate: finding.periodStart,
			fullNoticeDays: finding.summary.used?.value ?? null,
			requiredFullDays: finding.summary.limit?.value ?? null,
		}),
	});
}

/** The employee agreed to work a call outside the employer-defined on-call frame. */
export function acknowledgeOnCallOutsideFrame(
	db: AcknowledgeDb,
	input: OnCallAgreementInput,
): Promise<StatutoryAcknowledgementRecord> {
	return recordOnCallAgreement(db, input, {
		findingKind: "on_call_outside_frame",
		refusals: {
			notPublished: "on_call_frame_shift_not_published",
			notOpen: "on_call_frame_finding_not_open",
			changed: "on_call_frame_finding_changed",
		},
		metadata: (finding) => ({
			shiftDate: finding.periodStart,
			minutesOutsideFrame: finding.summary.used?.value ?? null,
		}),
	});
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
async function lockOnCallCall(tx: AcknowledgeTx, organizationId: string, shiftId: string) {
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
	await tx
		.select({ id: employee.id })
		.from(employee)
		.where(and(eq(employee.id, assigned.employeeId), eq(employee.organizationId, organizationId)))
		.for("key share");
	const [row] = await tx
		.select({ employeeId: shift.employeeId, date: shift.date, status: shift.status })
		.from(shift)
		.where(ofShift)
		.for("share");
	if (!row?.employeeId) throw shiftNotFound(shiftId);
	if (row.employeeId !== assigned.employeeId) return null;
	return {
		employeeId: row.employeeId,
		date: row.date,
		status: row.status,
		timezone: resolveOrganizationTimezone(org?.timezone).timezone,
	};
}

function recordOnCallAgreement(
	db: AcknowledgeDb,
	input: OnCallAgreementInput,
	agreement: OnCallAgreementKind,
): Promise<StatutoryAcknowledgementRecord> {
	return db.transaction((tx) => judgeAndRecordOnCallAgreement(tx, input, agreement));
}

async function judgeAndRecordOnCallAgreement(
	tx: AcknowledgeTx,
	input: OnCallAgreementInput,
	agreement: OnCallAgreementKind,
): Promise<StatutoryAcknowledgementRecord> {
	const changed = () =>
		new ValidationError({
			message: "The shift or its terms changed since they were shown; review it again",
			field: "expectedFingerprint",
			refusal: agreement.refusals.changed,
		});
	const row = await lockOnCallCall(tx, input.organizationId, input.shiftId);
	if (!row) throw changed();
	if (row.status !== "published") {
		// A draft announces no call yet: there is nothing the employee could have agreed to.
		throw new ValidationError({
			message: "Publish the shift before documenting the employee's agreement",
			field: "shiftId",
			refusal: agreement.refusals.notPublished,
		});
	}
	const day = shiftCalendarDate(row.date, row.timezone);
	const findings = await evaluateOnCallFindings(tx, {
		organizationId: input.organizationId,
		timezone: row.timezone,
		window: { start: day.toString(), endExclusive: day.add({ days: 1 }).toString() },
		employeeIds: [row.employeeId],
		now: input.now,
	});
	const finding = findings.find(
		(candidate) =>
			candidate.kind === agreement.findingKind &&
			candidate.subjectKey === shiftSubjectKey(input.shiftId),
	);
	const subject = finding ? statutoryAcknowledgementSubjectOf(finding) : null;
	if (!finding || !subject) {
		throw new ValidationError({
			message: "This shift has no open finding to document an agreement for",
			field: "shiftId",
			refusal: agreement.refusals.notOpen,
		});
	}
	if (finding.inputFingerprint !== input.expectedFingerprint) {
		throw changed();
	}
	return recordStatutoryAcknowledgement(tx, {
		...subject,
		organizationId: input.organizationId,
		actorUserId: input.actorUserId,
		inputFingerprint: finding.inputFingerprint,
		reason: input.reason,
		legalNote: input.legalNote ?? null,
		metadata: agreement.metadata(finding),
	});
}
