import "server-only";

import { db as applicationDatabase } from "@/db";
import { systemClock } from "@/lib/datetime/temporal-core";
import type { ChildChanges, ChildInput, ChildValue } from "./child";
import { refuseUnlessHoldsChildren } from "./child-store";
import { checkedChild, correctedChild, lockedChild } from "./children";
import {
	afterCommit,
	ownEmployee,
	type PersonalDetailsRequestDependencies,
	parseReason,
	runtimeOf,
	txOf,
} from "./change-request-runtime";
import {
	type ChildChangeRequestValues,
	hasOpenChildRequest,
	insertChangeRequest,
} from "./change-request-store";
import { startChangeRequest } from "./change-requests";
import { organizationToday } from "./organization-today";
import { PersonalDetailsRefusal } from "./types";
import { inPersonalDetailsWrite } from "./write-transaction";

/*
 * Child requests (#2109, spec #2107, ADR 0015): the employee asks to add,
 * correct or remove exactly one of their own children, decided as any personal
 * details change request is (`startChangeRequest`, the `personal_details_change`
 * approval kind). One request per recorded child may be open; any number of
 * requests to add one (twins). External Contractors have no children to ask about.
 */

/** What the employee asks for: one action on one child. */
export type ChildRequestInput =
	| { action: "add"; value: ChildInput; reason?: string | null }
	/** Only the fields to change: those left out keep their recorded value. */
	| { action: "correct"; childId: string; changes: ChildChanges; reason?: string | null }
	/** A removal always needs a reason for the decider. */
	| { action: "remove"; childId: string; reason: string | null };

/**
 * The employee requests one change to one of their children, checked as a
 * decider's direct change is. It goes to everyone who may decide but the
 * requester; when that is no one but the requester, it is approved at once.
 */
export async function requestChildChange(
	input: { organizationId: string; actorUserId: string } & ChildRequestInput,
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<{ requestId: string; status: "open" | "approved" }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const reason = parseReason(input.reason);
	if (input.action === "remove" && reason === null) {
		throw new PersonalDetailsRefusal("invalid_input", "Removing a child needs a reason", {
			fields: { reason: "reason_required" },
		});
	}
	const today = (await organizationToday(database, input.organizationId, clock)).toString();
	// An addition is checked at once; a correction once its fields meet the recorded child.
	const added: ChildValue | null = input.action === "add" ? checkedChild(input.value, today) : null;
	const requester = await ownEmployee(database, input);
	const runtime = runtimeOf(database, clock);
	const scope = { organizationId: input.organizationId, employeeId: requester.id };
	const result = await inPersonalDetailsWrite(
		{ ...scope, part: "child" },
		(body) => runtime.repository.withTransaction(body),
		txOf,
		async (context, audit) => {
			const tx = txOf(context);
			await ownEmployee(tx, input);
			await refuseUnlessHoldsChildren(tx, scope);
			let values: ChildChangeRequestValues;
			if (input.action === "add") {
				if (!added) throw new Error("An added child has no value");
				values = {
					part: "child",
					validFrom: null,
					childAction: "add",
					childId: null,
					original: null,
					proposed: added,
				};
			} else {
				const { id: childId, ...recorded } = await lockedChild(tx, {
					...scope,
					childId: input.childId,
				});
				if (await hasOpenChildRequest(tx, { organizationId: input.organizationId, childId })) {
					throw new PersonalDetailsRefusal(
						"request_open",
						"An open request for this child waits for its decision",
					);
				}
				if (input.action === "remove") {
					values = {
						part: "child",
						validFrom: null,
						childAction: "remove",
						childId,
						original: recorded,
						proposed: null,
					};
				} else {
					// The child as recorded now with only the asked fields over it: approving
					// applies just those fields (where `proposed` differs from `original`), so a
					// decider's change made before or after this request stays.
					values = {
						part: "child",
						validFrom: null,
						childAction: "correct",
						childId,
						original: recorded,
						proposed: correctedChild(recorded, input.changes, today).corrected,
					};
				}
			}
			const now = clock.nowInstant();
			const request = await insertChangeRequest(tx, {
				...scope,
				...values,
				reason,
				submittedBy: input.actorUserId,
				at: now,
			});
			return startChangeRequest(context, audit, { request, requester, now });
		},
	);
	await afterCommit(database, clock, {
		organizationId: input.organizationId,
		requestId: result.requestId,
		workflowId: result.workflowId,
		email: result.email,
	});
	return { requestId: result.requestId, status: result.status };
}
