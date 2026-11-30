/**
 * The days on which an employee's on-call frame changed (#2061), so that consent to a call outside
 * one frame is not revived by changing the frame and changing it back.
 *
 * The terms timeline alone cannot tell: canceling terms deletes their row, and a draft confirmed
 * later keeps its creation time. Each terms write that gives days another frame therefore records
 * them as a durable `audit_log` boundary (as `work_policy.retired` is). The audit cleanup keeps it,
 * without the old and new frame, while the employee exists. Writes that leave the frame of their days alone (pay, minutes, splitting the period)
 * record nothing. The agreement fingerprint holds the changes covering the shift day: they only
 * ever grow, so a frame that returns finds more of them than the consent did.
 */
import { and, eq, inArray } from "drizzle-orm";
import { auditLog } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { canonicalOnCallFrame, type OnCallFrame, onCallFramesEqual } from "./frame";
import { ON_CALL_FRAME_CHANGE_ACTION, ON_CALL_FRAME_CHANGE_ENTITY } from "./frame-change-audit";

/** Calendar days `[from, until)`; a null `until` is open-ended. */
interface FrameDays {
	readonly from: string;
	readonly until: string | null;
}

export interface OnCallFrameChange extends FrameDays {
	readonly id: string;
}

interface FrameTerms {
	readonly reviewState: string;
	readonly validFromDate: string;
	readonly validUntilDate: string | null;
	readonly onCallFrame: OnCallFrame;
}

/** The frame of the confirmed terms covering `day`; not recorded (`[]`) when none does. */
export function onCallFrameOn(terms: readonly FrameTerms[], day: string): OnCallFrame {
	return (
		terms
			.filter(
				(row) =>
					row.reviewState === "confirmed" &&
					row.validFromDate <= day &&
					(row.validUntilDate === null || row.validUntilDate > day),
			)
			.toSorted((a, b) => a.validFromDate.localeCompare(b.validFromDate))
			.at(-1)?.onCallFrame ?? []
	);
}

/**
 * Records, in the terms writer's transaction, that `days` got another frame; nothing when `before`
 * and `after` are the same frame. The caller holds the employee row lock agreements wait for.
 */
export async function recordOnCallFrameChange(
	tx: Pick<DatabaseClient, "insert">,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly actorUserId: string;
		readonly days: FrameDays;
		readonly before: OnCallFrame;
		readonly after: OnCallFrame;
	},
): Promise<void> {
	if (onCallFramesEqual(input.before, input.after)) return;
	await tx.insert(auditLog).values({
		organizationId: input.organizationId,
		entityType: ON_CALL_FRAME_CHANGE_ENTITY,
		entityId: input.employeeId,
		action: ON_CALL_FRAME_CHANGE_ACTION,
		performedBy: input.actorUserId,
		employeeId: input.employeeId,
		changes: JSON.stringify({
			onCallFrame: {
				from: canonicalOnCallFrame(input.before),
				to: canonicalOnCallFrame(input.after),
			},
		}),
		metadata: JSON.stringify(input.days),
	});
}

/** The recorded frame changes per employee. */
export async function loadOnCallFrameChanges(
	db: Pick<DatabaseClient, "select">,
	input: { readonly organizationId: string; readonly employeeIds: readonly string[] },
): Promise<ReadonlyMap<string, readonly OnCallFrameChange[]>> {
	const changes = new Map<string, OnCallFrameChange[]>();
	if (input.employeeIds.length === 0) return changes;
	const rows = await db
		.select({ id: auditLog.id, employeeId: auditLog.entityId, metadata: auditLog.metadata })
		.from(auditLog)
		.where(
			and(
				eq(auditLog.organizationId, input.organizationId),
				eq(auditLog.entityType, ON_CALL_FRAME_CHANGE_ENTITY),
				eq(auditLog.action, ON_CALL_FRAME_CHANGE_ACTION),
				inArray(auditLog.entityId, [...input.employeeIds]),
			),
		);
	for (const row of rows) {
		const days = JSON.parse(row.metadata ?? "{}") as FrameDays;
		const list = changes.get(row.employeeId) ?? [];
		list.push({ id: row.id, from: days.from, until: days.until });
		changes.set(row.employeeId, list);
	}
	return changes;
}

/** The ids of the changes covering `day`, in a stable order. */
export function onCallFrameChangesOn(
	changes: readonly OnCallFrameChange[] | undefined,
	day: string,
): string[] {
	return (changes ?? [])
		.filter((change) => change.from <= day && (change.until === null || change.until > day))
		.map((change) => change.id)
		.toSorted();
}
