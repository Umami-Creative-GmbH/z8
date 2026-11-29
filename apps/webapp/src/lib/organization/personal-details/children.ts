import "server-only";

import { randomUUID } from "node:crypto";
import type { Temporal } from "temporal-polyfill";
import { db as applicationDatabase } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import { type Clock, type Instant, systemClock } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { type PersonalDetailsRight, resolvePersonalDetailsRight } from "./access";
import {
	type ChildChanges,
	type ChildInput,
	type ChildValue,
	changedChildFields,
	parseChild,
	withChildChanges,
} from "./child";
import {
	deleteChild,
	insertChild,
	loadChild,
	refuseUnlessHoldsChildren,
	updateChild,
} from "./child-store";
import {
	type ChildChangeOutcome,
	deliverPersonalDetailsChangedEmail,
	type PendingChangedEmail,
	recordPersonalDetailsChangedNotice,
} from "./changed-notice";
import type { ChildChangeRequestValues, StoredChangeRequest } from "./change-request-store";
import { organizationToday } from "./organization-today";
import { CHILD_REMOVAL_REASONS, type ChildRemovalReason, PersonalDetailsRefusal } from "./types";
import { inPersonalDetailsWriteTransaction } from "./write-transaction";

/*
 * An employee's children (#2109, spec #2107, ADR 0015): each child is its own
 * record with only its current values, not a dated part. A decider (an org
 * admin, or a payroll access holder covering the employee) adds, corrects and
 * removes them directly; the employee asks for one of those by a personal
 * details change request (`child-requests.ts`). External Contractors have no
 * children: theirs are kept but neither read nor written.
 *
 * Every applied change is audited without the child's values and sends the
 * mandatory "personal details changed" notice, which names no child.
 */

const logger = createLogger("PersonalDetailsChildren");

type Database = typeof applicationDatabase;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type ChildrenDependencies = { database?: Database; clock?: Clock };

type Scope = { organizationId: string; actorUserId: string; employeeId: string };

function refuseUnlessDecider(right: PersonalDetailsRight) {
	if (right.kind === "none") throw new PersonalDetailsRefusal("not_found", "Employee not found");
	if (right.kind === "own") {
		throw new PersonalDetailsRefusal(
			"own_details",
			"Your own children are changed by a personal details change request",
		);
	}
	return right;
}

/** A child as entered, checked against `today` in the organization's timezone. */
export function checkedChild(value: ChildInput, today: Temporal.PlainDate): ChildValue {
	const parsed = parseChild(value, today);
	if (!parsed.ok) {
		throw new PersonalDetailsRefusal("invalid_input", "The child is not valid", {
			fields: parsed.errors,
		});
	}
	return parsed.value;
}

/** A child as entered, checked against today in the organization's timezone. */
export async function parseChildInput(
	database: Pick<Database, "select">,
	input: { organizationId: string; value: ChildInput },
	clock: Clock,
): Promise<ChildValue> {
	const today = await organizationToday(database, input.organizationId, clock);
	return checkedChild(input.value, today);
}

/**
 * A correction of the recorded child, checked as a whole: the recorded child
 * with only the corrected fields entered over it. Refused when it changes
 * nothing (`child_unchanged`).
 */
export function correctedChild(
	recorded: ChildValue,
	changes: ChildChanges,
	today: Temporal.PlainDate,
): { corrected: ChildValue; changed: Partial<ChildValue> } {
	const corrected = checkedChild(withChildChanges(recorded, changes), today);
	const changed = changedChildFields(recorded, corrected);
	if (Object.keys(changed).length === 0) {
		throw new PersonalDetailsRefusal("child_unchanged", "The correction changes nothing");
	}
	return { corrected, changed };
}

/** The recorded child, held until the transaction ends; refused when it is not recorded. */
export async function lockedChild(
	tx: Transaction,
	scope: { organizationId: string; employeeId: string; childId: string },
) {
	const child = await loadChild(tx, { ...scope, lock: true });
	if (!child) throw new PersonalDetailsRefusal("child_not_found", "The child is not recorded");
	return child;
}

/**
 * Applies one child change in the write's transaction with the mandatory
 * notice: the outcome only, never the child. Returns the pending email.
 */
export async function noticeOfChildChange(
	tx: Transaction,
	input: {
		organizationId: string;
		employeeId: string;
		employeeUserId: string;
		outcome: ChildChangeOutcome;
	},
	clock: Clock,
): Promise<PendingChangedEmail> {
	return recordPersonalDetailsChangedNotice(
		tx,
		{
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			employeeUserId: input.employeeUserId,
			changeId: randomUUID(),
			part: "child",
			outcome: input.outcome,
		},
		clock.nowInstant(),
	);
}

async function inChildWrite<T>(
	database: Database,
	input: Scope,
	work: (
		tx: Transaction,
		audit: Parameters<Parameters<typeof inPersonalDetailsWriteTransaction>[2]>[1],
		right: Exclude<PersonalDetailsRight, { kind: "none" | "own" }>,
	) => Promise<T>,
): Promise<T> {
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	return inPersonalDetailsWriteTransaction(
		database,
		{ ...scope, part: "child" },
		async (tx, audit) => {
			const right = refuseUnlessDecider(await resolvePersonalDetailsRight(tx, input));
			await refuseUnlessHoldsChildren(tx, scope);
			return work(tx, audit, right);
		},
	);
}

/** A decider records a child of the employee. The employee is always told. */
export async function addChild(
	input: Scope & { value: ChildInput },
	dependencies: ChildrenDependencies = {},
): Promise<{ childId: string }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const value = await parseChildInput(database, input, clock);
	const { childId, email } = await inChildWrite(database, input, async (tx, audit, right) => {
		const childId = await insertChild(tx, { ...input, value });
		await audit.record(tx, {
			organizationId: input.organizationId,
			action: AuditAction.PERSONAL_DETAILS_CHILD_ADDED,
			actorUserId: input.actorUserId,
			targetType: "employee",
			targetId: input.employeeId,
			employeeId: input.employeeId,
			// Never the child's values: the audit log must not hold another copy of them.
			metadata: { part: "child", childId },
		});
		const email = await noticeOfChildChange(
			tx,
			{ ...input, employeeUserId: right.employeeUserId, outcome: { kind: "added" } },
			clock,
		);
		return { childId, email };
	});
	await attemptChangedEmail(database, email, clock);
	return { childId };
}

/**
 * A decider corrects a recorded child: only the fields given change, so a
 * change made since their form was opened stays. A correction that changes
 * nothing is refused (`child_unchanged`). The employee is always told.
 */
export async function correctChild(
	input: Scope & { childId: string; changes: ChildChanges },
	dependencies: ChildrenDependencies = {},
): Promise<Record<string, never>> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const today = await organizationToday(database, input.organizationId, clock);
	const email = await inChildWrite(database, input, async (tx, audit, right) => {
		const { changed } = correctedChild(await lockedChild(tx, input), input.changes, today);
		await updateChild(tx, { ...input, value: changed });
		await audit.record(tx, {
			organizationId: input.organizationId,
			action: AuditAction.PERSONAL_DETAILS_CHILD_CORRECTED,
			actorUserId: input.actorUserId,
			targetType: "employee",
			targetId: input.employeeId,
			employeeId: input.employeeId,
			// Which fields changed, never their values.
			metadata: { part: "child", childId: input.childId, fields: Object.keys(changed) },
		});
		return noticeOfChildChange(
			tx,
			{ ...input, employeeUserId: right.employeeUserId, outcome: { kind: "corrected" } },
			clock,
		);
	});
	await attemptChangedEmail(database, email, clock);
	return {};
}

/**
 * A decider removes a recorded child with a reason code: its record is
 * deleted, and the audit entry is its only trail. The employee is always told.
 */
export async function removeChild(
	input: Scope & { childId: string; reason: ChildRemovalReason },
	dependencies: ChildrenDependencies = {},
): Promise<Record<string, never>> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	if (!CHILD_REMOVAL_REASONS.includes(input.reason)) {
		throw new PersonalDetailsRefusal("invalid_input", "Removing a child needs a reason", {
			fields: { reason: "reason_required" },
		});
	}
	const email = await inChildWrite(database, input, async (tx, audit, right) => {
		await lockedChild(tx, input);
		await deleteChild(tx, input);
		await audit.record(tx, {
			organizationId: input.organizationId,
			action: AuditAction.PERSONAL_DETAILS_CHILD_REMOVED,
			actorUserId: input.actorUserId,
			targetType: "employee",
			targetId: input.employeeId,
			employeeId: input.employeeId,
			metadata: { part: "child", childId: input.childId, reason: input.reason },
		});
		return noticeOfChildChange(
			tx,
			{ ...input, employeeUserId: right.employeeUserId, outcome: { kind: "removed" } },
			clock,
		);
	});
	await attemptChangedEmail(database, email, clock);
	return {};
}

/**
 * Applies an approved child request in the deciding transaction, under the
 * `child` write lock: an addition creates the child; a correction applies only
 * the fields it asked to change (those that differ from the child it captured)
 * to that child alone; a removal deletes it. A correction or removal of a child
 * removed since is refused (`child_not_found`), so it can only be rejected, and
 * so is any child request once the employee is an External Contractor. The
 * employee is told as for any change.
 */
export async function applyApprovedChildRequest(
	tx: Transaction,
	request: StoredChangeRequest & ChildChangeRequestValues,
	input: { actorUserId: string; employeeUserId: string; at: Instant },
): Promise<{ childId: string; email: PendingChangedEmail }> {
	const scope = { organizationId: request.organizationId, employeeId: request.employeeId };
	await refuseUnlessHoldsChildren(tx, scope);
	let childId: string;
	let outcome: ChildChangeOutcome;
	if (request.childAction === "add") {
		childId = await insertChild(tx, {
			...scope,
			value: request.proposed,
			actorUserId: input.actorUserId,
		});
		outcome = { kind: "added" };
	} else if (request.childAction === "correct") {
		childId = request.childId;
		await lockedChild(tx, { ...scope, childId });
		await updateChild(tx, {
			...scope,
			childId,
			value: changedChildFields(request.original, request.proposed),
			actorUserId: input.actorUserId,
		});
		outcome = { kind: "corrected" };
	} else {
		childId = request.childId;
		await lockedChild(tx, { ...scope, childId });
		await deleteChild(tx, { ...scope, childId });
		outcome = { kind: "removed" };
	}
	const email = await noticeOfChildChange(
		tx,
		{ ...scope, employeeUserId: input.employeeUserId, outcome },
		{ nowInstant: () => input.at },
	);
	return { childId, email };
}

/** Emails the notice of a committed change; one that fails now is retried by the sweep. */
export async function attemptChangedEmail(
	database: Database,
	email: PendingChangedEmail,
	clock: Clock,
) {
	try {
		await deliverPersonalDetailsChangedEmail(database, email, clock);
	} catch (error) {
		logger.error(
			{ error, organizationId: email.organizationId, deliveryId: email.id },
			"Failed to attempt the personal details changed email",
		);
	}
}
