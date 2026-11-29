/**
 * Documents an on-call employee's voluntary agreement to a call that § 12 Abs. 3 TzBfG does not
 * oblige them to work: one announced with less than four full days' notice (#1992), or one outside
 * the employer-defined frame (#2134). They are separate findings with separate agreements. The
 * finding is recomputed here, server-side, and its own subject and input fingerprint are recorded: a
 * client never supplies them. The client sends the fingerprint it showed as a precondition only, so
 * nobody documents an agreement to a call they never saw (a shift moved meanwhile is refused).
 *
 * Moving the shift to another day, reassigning it or re-announcing it before it starts changes both
 * fingerprints and makes the agreements stale. Correcting the times after the shift started leaves
 * the notice agreement current but not the frame agreement, which covers the call's times; a changed
 * frame makes the latter stale as well. Only a published shift takes an agreement: a draft announces
 * no call yet. Neither publishing nor clocking is ever blocked by these findings.
 */
import { and, eq } from "drizzle-orm";
import { shift } from "@/db/schema";
import type { Instant } from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { shiftCalendarDate } from "@/lib/scheduling/shift-date";
import {
	recordStatutoryAcknowledgement,
	type StatutoryAcknowledgementRecord,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { evaluateOnCallFindings, type OnCallFinding, type OnCallFindingKind } from "./monitor";

export type OnCallAcknowledgementRefusal =
	| "on_call_notice_shift_not_published"
	| "on_call_notice_finding_not_open"
	| "on_call_notice_finding_changed"
	| "on_call_frame_shift_not_published"
	| "on_call_frame_finding_not_open"
	| "on_call_frame_finding_changed";

type AcknowledgeDb = Pick<DatabaseClient, "select" | "query" | "insert">;

interface OnCallAgreementInput {
	readonly organizationId: string;
	readonly timezone: string;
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
	readonly findingKind: OnCallFindingKind;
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

async function recordOnCallAgreement(
	db: AcknowledgeDb,
	input: OnCallAgreementInput,
	agreement: OnCallAgreementKind,
): Promise<StatutoryAcknowledgementRecord> {
	const [row] = await db
		.select({ employeeId: shift.employeeId, date: shift.date, status: shift.status })
		.from(shift)
		.where(and(eq(shift.id, input.shiftId), eq(shift.organizationId, input.organizationId)))
		.limit(1);
	if (!row?.employeeId) {
		throw new NotFoundError({
			message: "Shift not found",
			entityType: "shift",
			entityId: input.shiftId,
		});
	}
	if (row.status !== "published") {
		// A draft announces no call yet: there is nothing the employee could have agreed to.
		throw new ValidationError({
			message: "Publish the shift before documenting the employee's agreement",
			field: "shiftId",
			refusal: agreement.refusals.notPublished,
		});
	}
	const day = shiftCalendarDate(row.date, input.timezone);
	const findings = await evaluateOnCallFindings(db, {
		organizationId: input.organizationId,
		timezone: input.timezone,
		window: { start: day.toString(), endExclusive: day.add({ days: 1 }).toString() },
		employeeIds: [row.employeeId],
		now: input.now,
	});
	const finding = findings.find(
		(candidate) =>
			candidate.kind === agreement.findingKind && candidate.subjectKey === `shift:${input.shiftId}`,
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
		throw new ValidationError({
			message: "The shift or its terms changed since they were shown; review it again",
			field: "expectedFingerprint",
			refusal: agreement.refusals.changed,
		});
	}
	return recordStatutoryAcknowledgement(db, {
		...subject,
		organizationId: input.organizationId,
		actorUserId: input.actorUserId,
		inputFingerprint: finding.inputFingerprint,
		reason: input.reason,
		legalNote: input.legalNote ?? null,
		metadata: agreement.metadata(finding),
	});
}
