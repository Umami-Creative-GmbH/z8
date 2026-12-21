import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { db as rootDatabase } from "@/db";
import { organization } from "@/db/auth-schema";
import {
	auditLog,
	employee,
	employeeEmploymentHistory,
	employeeEmploymentHistoryDay,
	employeeManagers,
} from "@/db/schema";
import {
	employeeDeparture,
	employeeDepartureEvent,
	employeeDepartureReview,
	employeeDepartureTask,
	employeeEmploymentPeriod,
} from "@/db/schema/employee-lifecycle";
import { handedOverWorkflowSql } from "@/lib/approvals/workflow/owner-routed-kinds";
import { AuditAction } from "@/lib/audit-logger";
import {
	type CappedPolicyAssignmentRecord,
	findInterveningPolicyRetirementForTermsInTx,
	lockEmployeeActivePolicyAssignmentsInTx,
	reconcileStintEmployeePolicyAssignmentsOnCutoffCorrectionInTx,
	replacePolicyAssignmentWindowInTx,
	verifyActiveWorkPolicyForShareInTx,
} from "@/lib/contracts/policy-assignment-intervals";
import {
	type Clock,
	compareInstants,
	comparePlainDates,
	dateFromInstant,
	type Instant,
	instantFromDate,
	parsePlainDate,
	plainDateAt,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { utcMidnight } from "@/lib/employment-history/terms-in-force";
import { writeEmploymentTerms } from "@/lib/employment-history/write-terms";
import type { EngagementKind } from "@/lib/engagement/engagement-kind";
import { synchronizeEquipmentDeparture } from "@/lib/organization/equipment/lifecycle";
import { placeArrivingEmployee } from "@/lib/organization/team-placement/team-placement";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { departureCutoff, retrospectiveDepartureCutoff } from "./cutoff";
import { queueDataExportReminder } from "./data-export-reminder";
import { runDepartureTransaction } from "./departure-transaction";
import { resolveCurrentEmploymentPeriod } from "./employment-periods";
import { assertReadCommitted, lockEmployeeRow, lockLifecycleScope } from "./locks";
import { enqueueReviewNotifications } from "./notifications";
import { type DepartureBlockedReason, evaluateDepartureAuthority } from "./owner-invariant";
import { readReceipt as readLedgerReceipt, requestFingerprint, writeReceipt } from "./receipts";
import { reconcileRetrospectiveDepartureReviewsInTx } from "./retrospective-reconciliation";
import { executeDepartureInTransaction } from "./transition";
import type {
	CancelDeparture,
	CorrectPastDepartureDate,
	CorrectPastDepartureDateResult,
	DepartureClockOutPort,
	DepartureIdentity,
	ExecuteDepartureResult,
	LifecycleActor,
	LifecycleClient,
	OffboardNow,
	RecordHistoricalDepartureDate,
	RecordHistoricalDepartureDateResult,
	RecordPastDeparture,
	RecordPastDepartureResult,
	RehireEmployee,
	ScheduleDeparture,
} from "./types";
import { sqlRows } from "@/db/sql-rows";

export { requestFingerprint } from "./receipts";

export type DepartureCommandErrorCode =
	| DepartureBlockedReason
	| "actor_not_authorized"
	| "self_target"
	| "employee_not_found"
	| "no_open_employment_period"
	| "departure_already_pending"
	| "departure_revision_conflict"
	| "departure_already_effective"
	| "departure_date_in_past"
	| "departure_date_not_in_past"
	| "departure_before_employment_start"
	| "departure_not_effective"
	| "departure_reopen_forbidden"
	| "departure_overlaps_rehire"
	| "invalid_timezone"
	| "replacement_invalid"
	| "replacement_required"
	| "request_conflict"
	| "membership_required"
	| "employee_already_employed"
	| "rehire_conflict"
	| "rehire_terms_invalid";

export class DepartureCommandError extends Error {
	constructor(readonly code: DepartureCommandErrorCode) {
		super(code);
		this.name = "DepartureCommandError";
	}
}

/** Root database handle; commands own their transaction and must not nest. */
export type LifecycleDatabase = Pick<typeof rootDatabase, "transaction">;

export type DepartureCommandDependencies = {
	db: LifecycleDatabase;
	clock: Clock;
	clockOut: DepartureClockOutPort;
};

type ScheduleResult = { departureId: string; revision: number };

export function createDepartureCommands(deps: DepartureCommandDependencies) {
	const schedule = async (actor: LifecycleActor, input: ScheduleDeparture) => {
		await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
		return scheduleDeparture(deps, actor, input);
	};
	const cancel = async (actor: LifecycleActor, input: CancelDeparture) => {
		await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
		return cancelDeparture(deps, actor, input);
	};
	const immediate = async (actor: LifecycleActor, input: OffboardNow) => {
		await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
		return offboardNow(deps, actor, input);
	};
	return {
		scheduleDeparture: schedule,
		rescheduleScheduledDeparture: (
			actor: LifecycleActor,
			input: Omit<ScheduleDeparture, "expectedRevision"> & { expectedRevision: number },
		) => schedule(actor, input),
		cancelDeparture: cancel,
		cancelScheduledDeparture: cancel,
		offboardNow: immediate,
		offboardImmediately: immediate,
		recordPastDeparture: async (actor: LifecycleActor, input: RecordPastDeparture) => {
			await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
			return recordPastDeparture(deps, actor, input);
		},
		correctPastDepartureDate: async (actor: LifecycleActor, input: CorrectPastDepartureDate) => {
			await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
			return correctPastDepartureDate(deps, actor, input);
		},
		recordHistoricalDepartureDate: async (
			actor: LifecycleActor,
			input: RecordHistoricalDepartureDate,
		) => {
			await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
			return recordHistoricalDepartureDate(deps, actor, input);
		},
		executeDeparture: (identity: DepartureIdentity) => executeDeparture(deps, identity),
		rehireEmployee: async (actor: LifecycleActor, input: RehireEmployee) => {
			await materializeDueDeparture(deps, actor.organizationId, input.employeeId);
			return rehireEmployee(deps, actor, input);
		},
	};
}

function executeDeparture(
	deps: DepartureCommandDependencies,
	identity: DepartureIdentity,
): Promise<ExecuteDepartureResult> {
	return runDepartureTransaction(deps.db, identity, (scope) =>
		executeDepartureInTransaction(scope, identity, deps.clock.nowInstant(), deps.clockOut),
	);
}

/**
 * A departure whose cutoff has passed takes effect before any further
 * lifecycle command is admitted. It commits in its own transaction so a later
 * command failure cannot roll the effective departure back.
 */
export async function materializeDueDeparture(
	deps: DepartureCommandDependencies,
	organizationId: string,
	employeeId: string,
): Promise<void> {
	await runDepartureTransaction(deps.db, { organizationId, employeeId }, async (scope) => {
		const now = deps.clock.nowInstant();
		const [due] = await scope.db
			.select({
				id: employeeDeparture.id,
				revision: employeeDeparture.revision,
				employmentPeriodId: employeeDeparture.employmentPeriodId,
			})
			.from(employeeDeparture)
			.where(
				and(
					eq(employeeDeparture.organizationId, organizationId),
					eq(employeeDeparture.employeeId, employeeId),
					eq(employeeDeparture.status, "pending"),
					lte(employeeDeparture.cutoffAt, dateFromInstant(now)),
				),
			);
		if (!due) return;
		await executeDepartureInTransaction(
			scope,
			{
				organizationId,
				employeeId,
				employmentPeriodId: due.employmentPeriodId,
				departureId: due.id,
				revision: due.revision,
			},
			now,
			deps.clockOut,
		);
	});
}

async function scheduleDeparture(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: ScheduleDeparture,
): Promise<ScheduleResult> {
	const fingerprint = requestFingerprint(actor, "schedule_departure", input);
	return deps.db.transaction(async (tx) => {
		const now = deps.clock.nowInstant();
		const target = await beginCommand(tx, actor, input.employeeId);
		const replay = await readReceipt<ScheduleResult>(tx, actor, input.requestId, fingerprint);
		if (replay) return replay;

		await assertActorMayDepart(tx, actor, target);
		await assertReplacementChoice(tx, actor.organizationId, target.id, input);
		const periodId = await ensureOpenEmploymentPeriod(tx, actor.organizationId, target.id);
		const cutoff = await resolveCutoff(
			tx,
			actor.organizationId,
			input.lastWorkingDay,
			now,
			target.id,
			input.expectedRevision,
		);
		const nowDate = dateFromInstant(now);
		if (input.expectedRevision !== null) {
			return reviseDeparture(tx, {
				actor,
				targetId: target.id,
				periodId,
				input,
				cutoff,
				fingerprint,
				now,
			});
		}

		const [pending] = await tx
			.select({ id: employeeDeparture.id })
			.from(employeeDeparture)
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					eq(employeeDeparture.status, "pending"),
				),
			);
		if (pending) throw new DepartureCommandError("departure_already_pending");

		const [created] = await tx
			.insert(employeeDeparture)
			.values({
				organizationId: actor.organizationId,
				employeeId: target.id,
				employmentPeriodId: periodId,
				mode: "scheduled",
				lastWorkingDay: cutoff.lastWorkingDay,
				timezone: cutoff.timezone,
				cutoffAt: dateFromInstant(cutoff.cutoff),
				replacementEmployeeId: input.replacementEmployeeId,
				acknowledgeUnassignedDuties: input.acknowledgeUnassignedDuties,
				revision: 1,
				status: "pending",
				createdBy: actor.userId,
				requestId: input.requestId,
				requestFingerprint: fingerprint,
				createdAt: nowDate,
				updatedAt: nowDate,
			})
			.returning({
				id: employeeDeparture.id,
				revision: employeeDeparture.revision,
			});
		if (!created) throw new Error("departure_not_created");

		const result = { departureId: created.id, revision: created.revision };
		await synchronizeEquipmentDeparture(tx, {
			...actor,
			employeeId: target.id,
			employmentPeriodId: periodId,
			departureId: created.id,
		});
		await persistDispatchIntent(tx, {
			organizationId: actor.organizationId,
			employeeId: target.id,
			employmentPeriodId: periodId,
			departureId: created.id,
			revision: created.revision,
		});
		await queueDataExportReminder(tx, {
			organizationId: actor.organizationId,
			employeeId: target.id,
			employmentPeriodId: periodId,
			departureId: created.id,
			revision: created.revision,
			cutoff: cutoff.cutoff,
			previousCutoff: null,
			now,
		});
		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: periodId,
			departureId: created.id,
			revision: created.revision,
			requestId: input.requestId,
			fingerprint,
			kind: "departure_scheduled",
			occurredAt: nowDate,
			result,
		});
		return result;
	});
}

/**
 * Edits a pending departure, or reschedules a blocked one, as a new revision.
 * The editing admin becomes the initiator whose authority execution re-checks;
 * the prior blocked outcome remains in the append-only audit trail.
 */
async function reviseDeparture(
	tx: LifecycleClient,
	input: {
		actor: LifecycleActor;
		targetId: string;
		periodId: string;
		input: ScheduleDeparture;
		cutoff: { lastWorkingDay: string; timezone: string; cutoff: Instant };
		fingerprint: string;
		now: Instant;
	},
): Promise<ScheduleResult> {
	const { actor } = input;
	const nowDate = dateFromInstant(input.now);
	const revisable = and(
		eq(employeeDeparture.organizationId, actor.organizationId),
		eq(employeeDeparture.employeeId, input.targetId),
		eq(employeeDeparture.employmentPeriodId, input.periodId),
		eq(employeeDeparture.revision, input.input.expectedRevision ?? 0),
		inArray(employeeDeparture.status, ["pending", "blocked"]),
	);
	// Read under the lifecycle locks: the reminder is queued only for a new cutoff.
	const [previous] = await tx
		.select({ cutoffAt: employeeDeparture.cutoffAt })
		.from(employeeDeparture)
		.where(revisable);
	const [departure] = await tx
		.update(employeeDeparture)
		.set({
			status: "pending",
			mode: "scheduled",
			lastWorkingDay: input.cutoff.lastWorkingDay,
			timezone: input.cutoff.timezone,
			cutoffAt: dateFromInstant(input.cutoff.cutoff),
			replacementEmployeeId: input.input.replacementEmployeeId,
			acknowledgeUnassignedDuties: input.input.acknowledgeUnassignedDuties,
			revision: sql`${employeeDeparture.revision} + 1`,
			createdBy: actor.userId,
			blockedReason: null,
			processedAt: null,
			updatedAt: nowDate,
		})
		.where(revisable)
		.returning({
			id: employeeDeparture.id,
			revision: employeeDeparture.revision,
		});
	if (!departure) throw new DepartureCommandError("departure_revision_conflict");

	const result = { departureId: departure.id, revision: departure.revision };
	await synchronizeEquipmentDeparture(tx, {
		...actor,
		employeeId: input.targetId,
		employmentPeriodId: input.periodId,
		departureId: departure.id,
	});
	await persistDispatchIntent(tx, {
		organizationId: actor.organizationId,
		employeeId: input.targetId,
		employmentPeriodId: input.periodId,
		departureId: departure.id,
		revision: departure.revision,
	});
	await queueDataExportReminder(tx, {
		organizationId: actor.organizationId,
		employeeId: input.targetId,
		employmentPeriodId: input.periodId,
		departureId: departure.id,
		revision: departure.revision,
		cutoff: input.cutoff.cutoff,
		previousCutoff: previous ? instantFromDate(previous.cutoffAt) : null,
		now: input.now,
	});
	await writeReceipt(tx, {
		actor,
		employeeId: input.targetId,
		employmentPeriodId: input.periodId,
		departureId: departure.id,
		revision: departure.revision,
		requestId: input.input.requestId,
		fingerprint: input.fingerprint,
		kind: "departure_rescheduled",
		occurredAt: nowDate,
		result,
	});
	return result;
}

async function cancelDeparture(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: CancelDeparture,
): Promise<void> {
	const fingerprint = requestFingerprint(actor, "cancel_departure", input);
	await deps.db.transaction(async (tx) => {
		const nowDate = dateFromInstant(deps.clock.nowInstant());
		const target = await beginCommand(tx, actor, input.employeeId);
		if (await readReceipt(tx, actor, input.requestId, fingerprint)) return;
		await assertActorMayManage(tx, actor, target);

		const [departure] = await tx
			.select({
				status: employeeDeparture.status,
				employmentPeriodId: employeeDeparture.employmentPeriodId,
			})
			.from(employeeDeparture)
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					eq(employeeDeparture.id, input.departureId),
				),
			);
		if (!departure) throw new DepartureCommandError("departure_revision_conflict");
		if (departure.status === "effective") {
			// An effective departure is restored only through rehire.
			throw new DepartureCommandError("departure_already_effective");
		}

		const canceled = await tx.execute<{ revision: number }>(sql`
			UPDATE employee_departure
			SET status = 'canceled', revision = revision + 1, updated_at = ${nowDate}
			WHERE organization_id = ${actor.organizationId} AND employee_id = ${target.id}
				AND id = ${input.departureId} AND revision = ${input.expectedRevision}
				AND (status = 'blocked' OR (status = 'pending' AND cutoff_at > ${nowDate}))
			RETURNING revision
		`);
		const revision = sqlRows(canceled)[0]?.revision;
		if (revision === undefined) throw new DepartureCommandError("departure_revision_conflict");
		await synchronizeEquipmentDeparture(tx, {
			...actor,
			employeeId: target.id,
			employmentPeriodId: departure.employmentPeriodId,
			departureId: input.departureId,
		});

		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: departure.employmentPeriodId,
			departureId: input.departureId,
			revision,
			requestId: input.requestId,
			fingerprint,
			kind: "departure_canceled",
			occurredAt: nowDate,
			result: { departureId: input.departureId, revision },
		});
	});
}

/**
 * Captures the effective instant once, supersedes any pending schedule in the
 * same serialized transition and executes immediately, all in one departure
 * work transaction. A retried request returns the recorded result rather than
 * re-reading the clock.
 */
async function offboardNow(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: OffboardNow,
): Promise<ExecuteDepartureResult> {
	const fingerprint = requestFingerprint(actor, "offboard_now", input);
	const departing = {
		organizationId: actor.organizationId,
		employeeId: input.employeeId,
	};
	return runDepartureTransaction(deps.db, departing, async (scope) => {
		const tx = scope.db;
		const now = deps.clock.nowInstant();
		const nowDate = dateFromInstant(now);
		const target = await readCommandTarget(tx, actor, input.employeeId);
		const replay = await readReceipt<ExecuteDepartureResult>(
			tx,
			actor,
			input.requestId,
			fingerprint,
		);
		if (replay) return replay;

		await assertActorMayDepart(tx, actor, target);
		await assertReplacementChoice(tx, actor.organizationId, target.id, input);
		const periodId = await ensureOpenEmploymentPeriod(tx, actor.organizationId, target.id);

		const superseded = await tx
			.update(employeeDeparture)
			.set({
				status: "canceled",
				revision: sql`${employeeDeparture.revision} + 1`,
				updatedAt: nowDate,
			})
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					eq(employeeDeparture.status, "pending"),
				),
			)
			.returning({
				id: employeeDeparture.id,
				revision: employeeDeparture.revision,
			});

		const [org] = await tx
			.select({ timezone: organization.timezone })
			.from(organization)
			.where(eq(organization.id, actor.organizationId));
		const [created] = await tx
			.insert(employeeDeparture)
			.values({
				organizationId: actor.organizationId,
				employeeId: target.id,
				employmentPeriodId: periodId,
				mode: "immediate",
				lastWorkingDay: null,
				timezone: org?.timezone ?? "UTC",
				cutoffAt: nowDate,
				replacementEmployeeId: input.replacementEmployeeId,
				acknowledgeUnassignedDuties: input.acknowledgeUnassignedDuties,
				revision: 1,
				status: "pending",
				createdBy: actor.userId,
				requestId: input.requestId,
				requestFingerprint: fingerprint,
				createdAt: nowDate,
				updatedAt: nowDate,
			})
			.returning({ id: employeeDeparture.id });
		if (!created) throw new Error("departure_not_created");

		const identity = {
			organizationId: actor.organizationId,
			employeeId: target.id,
			employmentPeriodId: periodId,
			departureId: created.id,
			revision: 1,
		};
		const result = await executeDepartureInTransaction(scope, identity, now, deps.clockOut);

		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: periodId,
			departureId: created.id,
			revision: 1,
			requestId: input.requestId,
			fingerprint,
			kind: result.status === "blocked" ? "departure_blocked" : "departure_effective",
			occurredAt: nowDate,
			result,
			metadata: { mode: "immediate" },
		});
		for (const [index, previous] of superseded.entries()) {
			await writeReceipt(tx, {
				actor,
				employeeId: target.id,
				employmentPeriodId: periodId,
				departureId: previous.id,
				revision: previous.revision,
				requestId: input.requestId,
				fingerprint,
				kind: "departure_superseded",
				occurredAt: nowDate,
				result: {},
				eventIndex: index + 1,
				metadata: { supersededBy: created.id },
			});
		}
		return result;
	});
}

/**
 * Records an immediate retrospective departure ("Has Left") for a strictly past
 * last working day. Runs all eight employment-ending participants with clamped
 * timestamps, leaves closed and settled payroll untouched, opens durable
 * `work_after_cutoff` and `payroll_reconciliation` review items when applicable,
 * and records `departure_recorded_retrospectively`.
 */
async function recordPastDeparture(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: RecordPastDeparture,
): Promise<RecordPastDepartureResult> {
	const fingerprint = requestFingerprint(actor, "record_past_departure", input);
	const departing = {
		organizationId: actor.organizationId,
		employeeId: input.employeeId,
	};
	return runDepartureTransaction(deps.db, departing, async (scope) => {
		const tx = scope.db;
		const now = deps.clock.nowInstant();
		const nowDate = dateFromInstant(now);
		const target = await readCommandTarget(tx, actor, input.employeeId);
		const replay = await readReceipt<RecordPastDepartureResult>(
			tx,
			actor,
			input.requestId,
			fingerprint,
		);
		if (replay) return replay;

		await assertActorMayDepart(tx, actor, target);
		await assertReplacementChoice(tx, actor.organizationId, target.id, input);
		const period = await resolveCurrentEmploymentPeriod(tx, {
			organizationId: actor.organizationId,
			employeeId: target.id,
		});
		if (period?.status !== "open") {
			throw new DepartureCommandError("no_open_employment_period");
		}

		const [org] = await tx
			.select({ timezone: organization.timezone })
			.from(organization)
			.where(eq(organization.id, actor.organizationId));
		const cutoff = resolveRetrospectiveCutoff(
			input.lastWorkingDay,
			org?.timezone ?? null,
			now,
			"departure_date_not_in_past",
		);
		assertCutoffNotBeforePeriodStart(period.startedAt, cutoff);

		const superseded = await tx
			.update(employeeDeparture)
			.set({
				status: "canceled",
				revision: sql`${employeeDeparture.revision} + 1`,
				updatedAt: nowDate,
			})
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					inArray(employeeDeparture.status, ["pending", "blocked"]),
				),
			)
			.returning({
				id: employeeDeparture.id,
				revision: employeeDeparture.revision,
			});

		const cutoffDate = dateFromInstant(cutoff.cutoff);
		const [created] = await tx
			.insert(employeeDeparture)
			.values({
				organizationId: actor.organizationId,
				employeeId: target.id,
				employmentPeriodId: period.id,
				mode: "retrospective",
				lastWorkingDay: cutoff.lastWorkingDay,
				timezone: cutoff.timezone,
				cutoffAt: cutoffDate,
				replacementEmployeeId: input.replacementEmployeeId,
				acknowledgeUnassignedDuties: input.acknowledgeUnassignedDuties,
				revision: 1,
				status: "pending",
				createdBy: actor.userId,
				requestId: input.requestId,
				requestFingerprint: fingerprint,
				createdAt: nowDate,
				updatedAt: nowDate,
			})
			.returning({ id: employeeDeparture.id });
		if (!created) throw new Error("departure_not_created");

		const identity = {
			organizationId: actor.organizationId,
			employeeId: target.id,
			employmentPeriodId: period.id,
			departureId: created.id,
			revision: 1,
		};
		const transitionResult = await executeDepartureInTransaction(
			scope,
			identity,
			now,
			deps.clockOut,
		);
		if (transitionResult.status === "blocked") {
			const blockedResult: RecordPastDepartureResult = {
				status: "blocked",
				departureId: created.id,
				reason: transitionResult.reason,
			};
			await writeReceipt(tx, {
				actor,
				employeeId: target.id,
				employmentPeriodId: period.id,
				departureId: created.id,
				revision: 1,
				requestId: input.requestId,
				fingerprint,
				kind: "departure_blocked",
				occurredAt: nowDate,
				result: blockedResult,
				metadata: {
					mode: "retrospective",
					lastWorkingDay: cutoff.lastWorkingDay,
				},
			});
			return blockedResult;
		}
		if (transitionResult.status !== "effective") {
			throw new Error(`Unexpected retrospective departure transition: ${transitionResult.status}`);
		}

		const openReconciliationReviews = await tx
			.select({ kind: employeeDepartureReview.kind })
			.from(employeeDepartureReview)
			.where(
				and(
					eq(employeeDepartureReview.organizationId, actor.organizationId),
					eq(employeeDepartureReview.departureId, created.id),
					eq(employeeDepartureReview.status, "open"),
					inArray(employeeDepartureReview.kind, ["work_after_cutoff", "payroll_reconciliation"]),
				),
			);
		const workAfterCutoffReviewOpened = openReconciliationReviews.some(
			(review) => review.kind === "work_after_cutoff",
		);
		const payrollReconciliationReviewOpened = openReconciliationReviews.some(
			(review) => review.kind === "payroll_reconciliation",
		);

		const result: RecordPastDepartureResult = {
			status: "effective",
			departureId: created.id,
			revision: 1,
			employmentPeriodId: period.id,
			lastWorkingDay: cutoff.lastWorkingDay,
			cutoff: cutoff.cutoff.toString(),
			timezone: cutoff.timezone,
			followUpPending: transitionResult.followUpPending,
			workAfterCutoffReviewOpened,
			payrollReconciliationReviewOpened,
		};
		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: period.id,
			departureId: created.id,
			revision: 1,
			requestId: input.requestId,
			fingerprint,
			kind: "departure_recorded_retrospectively",
			occurredAt: nowDate,
			result,
			metadata: {
				mode: "retrospective",
				lastWorkingDay: cutoff.lastWorkingDay,
				cutoff: cutoff.cutoff.toString(),
				timezone: cutoff.timezone,
				workAfterCutoffReviewOpened,
				payrollReconciliationReviewOpened,
			},
		});
		for (const [index, previous] of superseded.entries()) {
			await writeReceipt(tx, {
				actor,
				employeeId: target.id,
				employmentPeriodId: period.id,
				departureId: previous.id,
				revision: previous.revision,
				requestId: input.requestId,
				fingerprint,
				kind: "departure_superseded",
				occurredAt: nowDate,
				result: {},
				eventIndex: index + 1,
				metadata: { supersededBy: created.id },
			});
		}
		return result;
	});
}

/**
 * Strictly date-only correction of an already-effective past departure.
 * Never reopens an effective departure (rejecting today/future dates or blank
 * dates with `departure_reopen_forbidden`; reopening always requires canonical
 * rehire), never re-runs offboarding participants, and never mutates closed or
 * settled payroll.
 */
async function correctPastDepartureDate(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: CorrectPastDepartureDate,
): Promise<CorrectPastDepartureDateResult> {
	const fingerprint = requestFingerprint(actor, "correct_past_departure_date", input);
	return deps.db.transaction(async (tx) => {
		// Astra #2: Acquire (0) org policy advisory lock SHARED BEFORE beginCommand's (1.5)
		// organization FOR UPDATE, then lock (2) employee FOR UPDATE and (3) active employee policy
		// assignments ORDER BY id FOR UPDATE to strictly match universal lock order.
		const orgLockKey = `contract_default_org:${actor.organizationId}`;
		await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${orgLockKey}))`);
		const target = await beginCommand(tx, actor, input.employeeId);
		await lockEmployeeRow(tx, { organizationId: actor.organizationId, employeeId: target.id });
		await lockEmployeeActivePolicyAssignmentsInTx(tx, actor.organizationId, target.id);
		// Astra #8: Capture timestamp strictly AFTER acquiring locks.
		const now = deps.clock.nowInstant();
		const nowDate = dateFromInstant(now);
		const replay = await readReceipt<CorrectPastDepartureDateResult>(
			tx,
			actor,
			input.requestId,
			fingerprint,
		);
		if (replay) return replay;

		await assertActorMayManage(tx, actor, target);

		if (!input.lastWorkingDay || !input.lastWorkingDay.trim()) {
			throw new DepartureCommandError("departure_reopen_forbidden");
		}

		const [departure] = await tx
			.select()
			.from(employeeDeparture)
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					eq(employeeDeparture.id, input.departureId),
				),
			)
			.for("update");
		if (!departure) throw new DepartureCommandError("departure_revision_conflict");
		if (departure.status !== "effective") {
			throw new DepartureCommandError("departure_not_effective");
		}
		if (departure.revision !== input.expectedRevision) {
			throw new DepartureCommandError("departure_revision_conflict");
		}

		const nextCutoff = resolveRetrospectiveCutoff(
			input.lastWorkingDay,
			departure.timezone,
			now,
			"departure_reopen_forbidden",
		);
		if (compareInstants(nextCutoff.cutoff, now) > 0) {
			throw new DepartureCommandError("departure_reopen_forbidden");
		}

		const periods = await tx
			.select({
				id: employeeEmploymentPeriod.id,
				status: employeeEmploymentPeriod.status,
				startedAt: employeeEmploymentPeriod.startedAt,
				endedAt: employeeEmploymentPeriod.endedAt,
			})
			.from(employeeEmploymentPeriod)
			.where(
				and(
					eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
					eq(employeeEmploymentPeriod.employeeId, target.id),
				),
			)
			.orderBy(asc(employeeEmploymentPeriod.createdAt), asc(employeeEmploymentPeriod.id))
			.for("update");

		const period = periods.find((p) => p.id === departure.employmentPeriodId);
		if (!period || period.status !== "closed") {
			throw new DepartureCommandError("departure_not_effective");
		}

		assertCutoffNotBeforePeriodStart(period.startedAt, nextCutoff);

		// Ensure the corrected cutoff never overlaps a subsequent rehire period and find the
		// earliest subsequent period start to bound assignment/reconciliation updates to this stint.
		const previousCutoff = departure.cutoffAt;
		const newCutoffDate = dateFromInstant(nextCutoff.cutoff);
		let nextPeriodStart: Date | null = null;
		for (const other of periods) {
			if (other.id === period.id || !other.startedAt) continue;
			const startedAfterOriginal =
				period.endedAt === null
					? other.startedAt.getTime() >= previousCutoff.getTime()
					: other.startedAt.getTime() >= period.endedAt.getTime();
			if (startedAfterOriginal) {
				if (newCutoffDate.getTime() > other.startedAt.getTime()) {
					throw new DepartureCommandError("departure_overlaps_rehire");
				}
				if (nextPeriodStart === null || other.startedAt.getTime() < nextPeriodStart.getTime()) {
					nextPeriodStart = other.startedAt;
				}
			}
		}
		const nextPeriodStartLocalDate = nextPeriodStart
			? instantFromDate(nextPeriodStart)
					.toZonedDateTimeISO(nextCutoff.timezone)
					.toPlainDate()
					.toString()
			: null;

		const previousCutoffLocalDate = instantFromDate(previousCutoff)
			.toZonedDateTimeISO(departure.timezone)
			.toPlainDate()
			.toString();

		const [updated] = await tx
			.update(employeeDeparture)
			.set({
				lastWorkingDay: nextCutoff.lastWorkingDay,
				cutoffAt: newCutoffDate,
				effectiveAt: newCutoffDate,
				revision: sql`${employeeDeparture.revision} + 1`,
				updatedAt: nowDate,
			})
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					eq(employeeDeparture.id, departure.id),
					eq(employeeDeparture.revision, departure.revision),
					eq(employeeDeparture.status, "effective"),
				),
			)
			.returning({ revision: employeeDeparture.revision });
		if (!updated) throw new DepartureCommandError("departure_revision_conflict");

		await tx
			.update(employeeEmploymentPeriod)
			.set({ endedAt: newCutoffDate })
			.where(
				and(
					eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
					eq(employeeEmploymentPeriod.employeeId, target.id),
					eq(employeeEmploymentPeriod.id, period.id),
					eq(employeeEmploymentPeriod.status, "closed"),
				),
			);

		// Update `employee.deactivated_at` only if this departure is the latest stint
		// and the employee has not been rehired (remains inactive).
		const hasNewerPeriod = periods.some(
			(other) =>
				other.id !== period.id &&
				(other.status === "open" ||
					(other.startedAt !== null && other.startedAt.getTime() >= previousCutoff.getTime())),
		);
		if (!hasNewerPeriod) {
			await tx.execute(sql`
				UPDATE employee
				SET deactivated_at = ${newCutoffDate}, updated_at = ${nowDate}
				WHERE organization_id = ${actor.organizationId}
					AND id = ${target.id}::uuid
					AND is_active = false
			`);
		}

		// Keep the stint's closing confirmed employment terms aligned with the corrected date.
		if (newCutoffDate.getTime() > previousCutoff.getTime()) {
			// Astra #6: Select the closing confirmed row in force right before `previousCutoff`
			// (NOT any post-previous-cutoff row left behind by an earlier extend->shorten cycle!),
			// and clamp its forward extension at any earliest later confirmed row so repeated
			// extend -> shorten -> extend corrections never leave uncovered wage gaps!
			const [finalTermRow] = await tx
				.select({
					row: employeeEmploymentHistory,
					validFromDateIso: sql<string>`to_char(${employeeEmploymentHistory.validFromDate}, 'YYYY-MM-DD')`,
					validUntilDateIso: sql<
						string | null
					>`to_char(${employeeEmploymentHistory.validUntilDate}, 'YYYY-MM-DD')`,
				})
				.from(employeeEmploymentHistory)
				.where(
					and(
						eq(employeeEmploymentHistory.organizationId, actor.organizationId),
						eq(employeeEmploymentHistory.employeeId, target.id),
						eq(employeeEmploymentHistory.employmentPeriodId, period.id),
						eq(employeeEmploymentHistory.reviewState, "confirmed"),
						sql`${employeeEmploymentHistory.validFrom} < ${previousCutoff}`,
						// Astra #5 (Pass 8): Exclude zero-width [D, D) superseded rows so a collapsed
						// same-start row never masks the actual covering terms row ending at previousCutoff.
						sql`(${employeeEmploymentHistory.validUntilDate} IS NULL OR ${employeeEmploymentHistory.validUntilDate} > ${employeeEmploymentHistory.validFromDate})`,
					),
				)
				.orderBy(desc(employeeEmploymentHistory.validFrom))
				.limit(1);
			const [nextLaterTermRow] = await tx
				.select({
					validFrom: employeeEmploymentHistory.validFrom,
					validFromDateIso: sql<string>`to_char(${employeeEmploymentHistory.validFromDate}, 'YYYY-MM-DD')`,
				})
				.from(employeeEmploymentHistory)
				.where(
					and(
						eq(employeeEmploymentHistory.organizationId, actor.organizationId),
						eq(employeeEmploymentHistory.employeeId, target.id),
						eq(employeeEmploymentHistory.employmentPeriodId, period.id),
						eq(employeeEmploymentHistory.reviewState, "confirmed"),
						sql`${employeeEmploymentHistory.validFrom} >= ${previousCutoff}`,
						sql`(${employeeEmploymentHistory.validUntilDate} IS NULL OR ${employeeEmploymentHistory.validUntilDate} > ${employeeEmploymentHistory.validFromDate})`,
					),
				)
				.orderBy(employeeEmploymentHistory.validFrom)
				.limit(1);

			const extensionTargetDateIso =
				nextLaterTermRow && nextLaterTermRow.validFromDateIso < nextCutoff.cutoffLocalDate
					? nextLaterTermRow.validFromDateIso
					: nextCutoff.cutoffLocalDate;
			const extensionTargetTs =
				nextLaterTermRow && nextLaterTermRow.validFrom.getTime() < newCutoffDate.getTime()
					? nextLaterTermRow.validFrom
					: newCutoffDate;

			const finalTerm = finalTermRow?.row;
			if (
				finalTerm &&
				extensionTargetDateIso > previousCutoffLocalDate &&
				(finalTerm.validUntil === null ||
					finalTerm.validUntil.getTime() === previousCutoff.getTime() ||
					finalTermRow.validUntilDateIso === previousCutoffLocalDate)
			) {
				// Astra #5 / #7: If the closing terms row carries a policy pin whose policy was
				// retired between the old and target cutoffs (compared against PG microsecond
				// `created_at`), cap the pinned row at the retirement date and emit a continuation
				// row with `workPolicyId = null` so the retired pin never revives!
				const interveningRetirementDate = finalTerm.workPolicyId
					? await findInterveningPolicyRetirementForTermsInTx(tx, {
							organizationId: actor.organizationId,
							employmentHistoryId: finalTerm.id,
							policyId: finalTerm.workPolicyId,
							effectiveFromDate: finalTermRow.validFromDateIso,
							previousCutoffLocalDate,
							nextCutoffLocalDate: extensionTargetDateIso,
						})
					: null;

				if (interveningRetirementDate !== null) {
					const retirementUtcMidnight = utcMidnight(parsePlainDate(interveningRetirementDate));
					if (interveningRetirementDate > previousCutoffLocalDate) {
						await tx.execute(sql`
							UPDATE employee_employment_history
							SET valid_until = ${retirementUtcMidnight},
								valid_until_date = GREATEST(valid_from_date, ${interveningRetirementDate}::date),
								updated_at = ${nowDate}
							WHERE organization_id = ${actor.organizationId}
								AND id = ${finalTerm.id}::uuid
						`);
					}
					if (interveningRetirementDate < extensionTargetDateIso) {
						const [continuation] = await tx
							.insert(employeeEmploymentHistory)
							.values({
								employeeId: finalTerm.employeeId,
								organizationId: finalTerm.organizationId,
								employmentPeriodId: finalTerm.employmentPeriodId,
								validFrom: retirementUtcMidnight,
								validUntil: extensionTargetTs,
								validFromDate: interveningRetirementDate,
								validUntilDate: extensionTargetDateIso,
								status: finalTerm.status,
								contractType: finalTerm.contractType,
								weeklyContractMinutes: finalTerm.weeklyContractMinutes,
								probationStartsOn: finalTerm.probationStartsOn,
								probationEndsOn: finalTerm.probationEndsOn,
								workModel: finalTerm.workModel,
								workPolicyId: null,
								scheduleMode: finalTerm.scheduleMode,
								presenceOverride: finalTerm.presenceOverride,
								balanceMode: finalTerm.balanceMode,
								scheduleSource: finalTerm.scheduleSource,
								sourceTemplateVersionId: finalTerm.sourceTemplateVersionId,
								sourceBatchItemId: null,
								employmentProfile: finalTerm.employmentProfile,
								arbzgScope: finalTerm.arbzgScope,
								arbzgNightWorker: finalTerm.arbzgNightWorker,
								onCallHoursKind: finalTerm.onCallHoursKind,
								onCallWeeklyMinutes: finalTerm.onCallWeeklyMinutes,
								onCallDailyMinutes: finalTerm.onCallDailyMinutes,
								onCallFrame: finalTerm.onCallFrame,
								migratedLegacyTerms: finalTerm.migratedLegacyTerms,
								hourlyRate: finalTerm.hourlyRate,
								currency: finalTerm.currency,
								reviewState: finalTerm.reviewState,
								changeReason: finalTerm.changeReason,
								createdBy: actor.userId,
								createdAt: nowDate,
								updatedBy: actor.userId,
								updatedAt: nowDate,
							})
							.returning({ id: employeeEmploymentHistory.id });
						if (continuation) {
							const customDays = await tx
								.select()
								.from(employeeEmploymentHistoryDay)
								.where(
									and(
										eq(employeeEmploymentHistoryDay.organizationId, actor.organizationId),
										eq(employeeEmploymentHistoryDay.employmentHistoryId, finalTerm.id),
									),
								);
							if (customDays.length > 0) {
								await tx.insert(employeeEmploymentHistoryDay).values(
									customDays.map((d) => ({
										organizationId: actor.organizationId,
										employmentHistoryId: continuation.id,
										dayOfWeek: d.dayOfWeek,
										minutesPerDay: d.minutesPerDay,
										isWorkDay: d.isWorkDay,
										latestClockIn: d.latestClockIn,
									})),
								);
							}
						}
					}
				} else {
					await tx.execute(sql`
						UPDATE employee_employment_history
						SET valid_until = ${extensionTargetTs},
							valid_until_date = GREATEST(valid_from_date, ${extensionTargetDateIso}::date),
							updated_at = ${nowDate}
						WHERE organization_id = ${actor.organizationId}
							AND id = ${finalTerm.id}::uuid
					`);
				}
			}

			// Astra #4 / #6 (Pass 8): Reconcile any post-previous-cutoff confirmed row in this period
			// (such as a continuation row left behind by an earlier extend -> shorten cycle):
			// (a) Cap any row spanning past `newCutoffDate` at `newCutoffDate`, and
			// (b) If the latest non-empty confirmed row starting in `[previousCutoff, newCutoffDate)`
			//     ended strictly before `newCutoffDate`, extend it cleanly to `newCutoffDate` (checking
			//     for any intervening policy retirement if it carries a policy pin) so re-extending past
			//     a previous maximum leaves zero uncovered wage gap!
			await tx.execute(sql`
				UPDATE employee_employment_history
				SET valid_until = ${newCutoffDate},
					valid_until_date = GREATEST(valid_from_date, ${nextCutoff.cutoffLocalDate}::date),
					updated_at = ${nowDate}
				WHERE organization_id = ${actor.organizationId}
					AND employee_id = ${target.id}::uuid
					AND employment_period_id = ${period.id}::uuid
					AND review_state = 'confirmed'
					AND valid_from >= ${previousCutoff}
					AND valid_from < ${newCutoffDate}
					AND (valid_until IS NULL OR valid_until > ${newCutoffDate})
			`);
			const [latestPostPrevRow] = await tx
				.select({
					row: employeeEmploymentHistory,
					validFromDateIso: sql<string>`to_char(${employeeEmploymentHistory.validFromDate}, 'YYYY-MM-DD')`,
					validUntilDateIso: sql<
						string | null
					>`to_char(${employeeEmploymentHistory.validUntilDate}, 'YYYY-MM-DD')`,
				})
				.from(employeeEmploymentHistory)
				.where(
					and(
						eq(employeeEmploymentHistory.organizationId, actor.organizationId),
						eq(employeeEmploymentHistory.employeeId, target.id),
						eq(employeeEmploymentHistory.employmentPeriodId, period.id),
						eq(employeeEmploymentHistory.reviewState, "confirmed"),
						sql`${employeeEmploymentHistory.validFrom} >= ${previousCutoff}`,
						sql`${employeeEmploymentHistory.validFrom} < ${newCutoffDate}`,
						sql`(${employeeEmploymentHistory.validUntilDate} IS NULL OR ${employeeEmploymentHistory.validUntilDate} > ${employeeEmploymentHistory.validFromDate})`,
					),
				)
				.orderBy(desc(employeeEmploymentHistory.validFrom))
				.limit(1);
			const latestPostPrev = latestPostPrevRow?.row;
			if (
				latestPostPrev &&
				latestPostPrevRow.validUntilDateIso !== null &&
				latestPostPrevRow.validUntilDateIso < nextCutoff.cutoffLocalDate
			) {
				const tailRetirementDate = latestPostPrev.workPolicyId
					? await findInterveningPolicyRetirementForTermsInTx(tx, {
							organizationId: actor.organizationId,
							employmentHistoryId: latestPostPrev.id,
							policyId: latestPostPrev.workPolicyId,
							effectiveFromDate: latestPostPrevRow.validFromDateIso,
							previousCutoffLocalDate: latestPostPrevRow.validUntilDateIso,
							nextCutoffLocalDate: nextCutoff.cutoffLocalDate,
						})
					: null;
				if (tailRetirementDate === null) {
					await tx.execute(sql`
						UPDATE employee_employment_history
						SET valid_until = ${newCutoffDate},
							valid_until_date = GREATEST(valid_from_date, ${nextCutoff.cutoffLocalDate}::date),
							updated_at = ${nowDate}
						WHERE organization_id = ${actor.organizationId}
							AND id = ${latestPostPrev.id}::uuid
					`);
				}
			}
		} else if (newCutoffDate.getTime() < previousCutoff.getTime()) {
			await tx.execute(sql`
				UPDATE employee_employment_history
				SET valid_until = ${newCutoffDate},
					valid_until_date = GREATEST(valid_from_date, ${nextCutoff.cutoffLocalDate}::date),
					updated_at = ${nowDate}
				WHERE organization_id = ${actor.organizationId}
					AND employee_id = ${target.id}::uuid
					AND employment_period_id = ${period.id}::uuid
					AND review_state = 'confirmed'
					AND valid_from < ${newCutoffDate}
					AND (valid_until IS NULL OR valid_until > ${newCutoffDate})
			`);
			const termsAfterNewCutoff = await tx
				.select({
					id: employeeEmploymentHistory.id,
					validFrom: employeeEmploymentHistory.validFrom,
				})
				.from(employeeEmploymentHistory)
				.where(
					and(
						eq(employeeEmploymentHistory.organizationId, actor.organizationId),
						eq(employeeEmploymentHistory.employeeId, target.id),
						eq(employeeEmploymentHistory.employmentPeriodId, period.id),
						eq(employeeEmploymentHistory.reviewState, "confirmed"),
						gte(employeeEmploymentHistory.validFrom, newCutoffDate),
					),
				);
			if (termsAfterNewCutoff.length > 0) {
				await tx
					.insert(employeeDepartureReview)
					.values(
						termsAfterNewCutoff.map((term) => ({
							organizationId: actor.organizationId,
							employeeId: target.id,
							employmentPeriodId: period.id,
							departureId: departure.id,
							kind: "employment_terms" as const,
							subjectId: term.id,
							metadata: {
								reason: "future_terms_after_departure",
								validFrom: term.validFrom.toISOString(),
							},
						})),
					)
					.onConflictDoNothing();
			}
		}

		// Load departure-shortened policy assignments from this departure's prior lifecycle events
		// so forward correction only extends assignments that departure shortened and never extends
		// beyond their original pre-departure end dates (A3-20).
		const priorCappedEvents = await tx
			.select({ metadata: employeeDepartureEvent.metadata })
			.from(employeeDepartureEvent)
			.where(
				and(
					eq(employeeDepartureEvent.organizationId, actor.organizationId),
					eq(employeeDepartureEvent.departureId, departure.id),
					inArray(employeeDepartureEvent.kind, ["departure_effective", "departure_date_corrected"]),
				),
			)
			.orderBy(asc(employeeDepartureEvent.occurredAt), asc(employeeDepartureEvent.id));
		const cappedById = new Map<string, CappedPolicyAssignmentRecord>();
		for (const ev of priorCappedEvents) {
			const list = (ev.metadata as { cappedPolicyAssignments?: unknown } | null)
				?.cappedPolicyAssignments;
			if (!Array.isArray(list)) continue;
			for (const raw of list) {
				if (typeof raw !== "object" || raw === null) continue;
				const rec = raw as Record<string, unknown>;
				if (typeof rec.id !== "string" || cappedById.has(rec.id)) continue;
				cappedById.set(rec.id, {
					id: rec.id,
					previousEffectiveUntilDate:
						typeof rec.previousEffectiveUntilDate === "string"
							? rec.previousEffectiveUntilDate
							: null,
					previousEffectiveUntil:
						typeof rec.previousEffectiveUntil === "string" ? rec.previousEffectiveUntil : null,
				});
			}
		}

		// Cap, deactivate, or extend stint-scoped active employee policy assignments along the
		// corrected cutoff without touching any subsequent rehire stint (A1-3, A2-16, A3-20).
		const { newlyCappedAssignments } =
			await reconcileStintEmployeePolicyAssignmentsOnCutoffCorrectionInTx(tx, {
				organizationId: actor.organizationId,
				employeeId: target.id,
				employmentPeriodId: period.id,
				previousCutoffLocalDate,
				nextCutoffLocalDate: nextCutoff.cutoffLocalDate,
				newCutoffDate,
				nextPeriodStartLocalDate,
				nextPeriodStart,
				cappedPolicyAssignments: [...cappedById.values()],
				now: nowDate,
			});

		const reconciliation = await reconcileRetrospectiveDepartureReviewsInTx(tx, {
			organizationId: actor.organizationId,
			employeeId: target.id,
			employmentPeriodId: period.id,
			departureId: departure.id,
			cutoff: nextCutoff.cutoff,
			upperBound: nextPeriodStart ? instantFromDate(nextPeriodStart) : null,
			timezone: nextCutoff.timezone,
			lastWorkingDay: nextCutoff.lastWorkingDay,
			now,
			actorUserId: actor.userId,
			autoResolveCleared: true,
		});
		await enqueueReviewNotifications(tx, {
			organizationId: actor.organizationId,
			departureId: departure.id,
		});

		const result: CorrectPastDepartureDateResult = {
			departureId: departure.id,
			revision: updated.revision,
			previousLastWorkingDay: departure.lastWorkingDay,
			lastWorkingDay: nextCutoff.lastWorkingDay,
			cutoff: nextCutoff.cutoff.toString(),
			timezone: nextCutoff.timezone,
			workAfterCutoffReviewOpened: reconciliation.workAfterCutoffReviewOpened,
			payrollReconciliationReviewOpened: reconciliation.payrollReconciliationReviewOpened,
		};
		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: period.id,
			departureId: departure.id,
			revision: updated.revision,
			requestId: input.requestId,
			fingerprint,
			kind: "departure_date_corrected",
			occurredAt: nowDate,
			result,
			metadata: {
				previousLastWorkingDay: departure.lastWorkingDay,
				newLastWorkingDay: nextCutoff.lastWorkingDay,
				previousCutoff: previousCutoff.toISOString(),
				newCutoff: nextCutoff.cutoff.toString(),
				reason: input.reason?.trim() || null,
				workAfterCutoffReviewOpened: reconciliation.workAfterCutoffReviewOpened,
				payrollReconciliationReviewOpened: reconciliation.payrollReconciliationReviewOpened,
				...(newlyCappedAssignments.length > 0
					? { cappedPolicyAssignments: newlyCappedAssignments }
					: {}),
			},
		});
		return result;
	});
}

/**
 * Backfills a historical leaving date for a legacy former employee who was
 * deactivated before departure tracking existed (inactive, no open employment
 * period, no effective departure). Completes `employee_employment_period`,
 * `employee.end_date`, `employee.deactivated_at`, and confirmed terms closing
 * bounds WITHOUT triggering any active offboarding side effects (no participant
 * teardown, no session revocation, no billing/handover tasks).
 */
async function recordHistoricalDepartureDate(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: RecordHistoricalDepartureDate,
): Promise<RecordHistoricalDepartureDateResult> {
	const fingerprint = requestFingerprint(actor, "record_historical_departure_date", input);
	return deps.db.transaction(async (tx) => {
		// Astra #2: Acquire (0) org policy advisory lock SHARED BEFORE beginCommand's (1.5)
		// organization FOR UPDATE, then lock (2) employee FOR UPDATE and (3) active employee policy
		// assignments ORDER BY id FOR UPDATE to strictly match universal lock order.
		const orgLockKey = `contract_default_org:${actor.organizationId}`;
		await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${orgLockKey}))`);
		const target = await beginCommand(tx, actor, input.employeeId);
		await lockEmployeeRow(tx, { organizationId: actor.organizationId, employeeId: target.id });
		await lockEmployeeActivePolicyAssignmentsInTx(tx, actor.organizationId, target.id);
		// Astra #8: Capture timestamp strictly AFTER acquiring locks.
		const now = deps.clock.nowInstant();
		const nowDate = dateFromInstant(now);
		const replay = await readReceipt<RecordHistoricalDepartureDateResult>(
			tx,
			actor,
			input.requestId,
			fingerprint,
		);
		if (replay) return replay;

		await assertActorMayManage(tx, actor, target);

		const [org] = await tx
			.select({ timezone: organization.timezone })
			.from(organization)
			.where(eq(organization.id, actor.organizationId));
		const cutoff = resolveRetrospectiveCutoff(
			input.lastWorkingDay,
			org?.timezone ?? null,
			now,
			"departure_date_not_in_past",
		);

		const employeeState = await tx.execute<{
			is_active: boolean;
			engagement_kind: EngagementKind;
		}>(sql`
			SELECT e.is_active, e.engagement_kind
			FROM employee e
			WHERE e.organization_id = ${actor.organizationId}
				AND e.id = ${target.id}::uuid
			FOR UPDATE
		`);
		const row = sqlRows(employeeState)[0];
		if (!row) throw new DepartureCommandError("employee_not_found");
		if (row.is_active) {
			throw new DepartureCommandError("employee_already_employed");
		}

		const [effectiveDeparture] = await tx
			.select({ id: employeeDeparture.id })
			.from(employeeDeparture)
			.where(
				and(
					eq(employeeDeparture.organizationId, actor.organizationId),
					eq(employeeDeparture.employeeId, target.id),
					eq(employeeDeparture.status, "effective"),
				),
			)
			.limit(1);
		if (effectiveDeparture) {
			throw new DepartureCommandError("departure_already_effective");
		}

		await tx.execute(
			sql`SELECT employee_employment_period_backfill_legacy(${actor.organizationId}, ${target.id}::uuid)`,
		);

		const periods = await tx
			.select({
				id: employeeEmploymentPeriod.id,
				status: employeeEmploymentPeriod.status,
				startedAt: employeeEmploymentPeriod.startedAt,
				endedAt: employeeEmploymentPeriod.endedAt,
			})
			.from(employeeEmploymentPeriod)
			.where(
				and(
					eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
					eq(employeeEmploymentPeriod.employeeId, target.id),
				),
			)
			.orderBy(desc(employeeEmploymentPeriod.createdAt), desc(employeeEmploymentPeriod.id))
			.for("update");

		if (periods.some((period) => period.status === "open")) {
			throw new DepartureCommandError("employee_already_employed");
		}

		const cutoffDate = dateFromInstant(cutoff.cutoff);
		let targetPeriod = periods[0] ?? null;
		if (targetPeriod) {
			assertCutoffNotBeforePeriodStart(targetPeriod.startedAt, cutoff);
			await tx
				.update(employeeEmploymentPeriod)
				.set({
					status: "closed",
					endedAt: cutoffDate,
				})
				.where(
					and(
						eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
						eq(employeeEmploymentPeriod.employeeId, target.id),
						eq(employeeEmploymentPeriod.id, targetPeriod.id),
					),
				);
		} else {
			const [createdPeriod] = await tx
				.insert(employeeEmploymentPeriod)
				.values({
					organizationId: actor.organizationId,
					employeeId: target.id,
					status: "closed",
					startedAt: null,
					endedAt: cutoffDate,
					startProvenance: "unknown",
					// The stint the legacy backfill would record: the employee's kind (#1995).
					engagementKind: row.engagement_kind,
					createdAt: nowDate,
					createdBy: actor.userId,
				})
				.returning({
					id: employeeEmploymentPeriod.id,
					status: employeeEmploymentPeriod.status,
					startedAt: employeeEmploymentPeriod.startedAt,
					endedAt: employeeEmploymentPeriod.endedAt,
				});
			if (!createdPeriod) throw new Error("employment_period_not_created");
			targetPeriod = createdPeriod;
		}

		const endDateUtc = utcMidnight(parsePlainDate(cutoff.lastWorkingDay));
		await tx.execute(sql`
			UPDATE employee
			SET end_date = ${endDateUtc},
				deactivated_at = ${cutoffDate},
				updated_at = ${nowDate}
			WHERE organization_id = ${actor.organizationId}
				AND id = ${target.id}::uuid
				AND is_active = false
		`);

		// Cap confirmed employment terms in that legacy period without creating active offboarding reviews.
		await tx.execute(sql`
			UPDATE employee_employment_history
			SET valid_until = ${cutoffDate},
				valid_until_date = GREATEST(valid_from_date, ${cutoff.cutoffLocalDate}::date),
				updated_at = ${nowDate}
			WHERE organization_id = ${actor.organizationId}
				AND employee_id = ${target.id}::uuid
				AND (employment_period_id = ${targetPeriod.id}::uuid OR employment_period_id IS NULL)
				AND review_state = 'confirmed'
				AND valid_from < ${cutoffDate}
				AND (valid_until IS NULL OR valid_until > ${cutoffDate})
		`);

		const result: RecordHistoricalDepartureDateResult = {
			employeeId: target.id,
			employmentPeriodId: targetPeriod.id,
			lastWorkingDay: cutoff.lastWorkingDay,
			cutoff: cutoff.cutoff.toString(),
			timezone: cutoff.timezone,
		};
		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: targetPeriod.id,
			departureId: null,
			revision: null,
			requestId: input.requestId,
			fingerprint,
			kind: "departure_date_corrected",
			occurredAt: nowDate,
			result,
			metadata: {
				source: "historical_backfill",
				lastWorkingDay: cutoff.lastWorkingDay,
				cutoff: cutoff.cutoff.toString(),
				timezone: cutoff.timezone,
				reason: input.reason?.trim() || null,
			},
		});
		await tx.insert(auditLog).values({
			organizationId: actor.organizationId,
			entityType: "employee",
			entityId: target.id,
			action: AuditAction.EMPLOYEE_UPDATED,
			performedBy: actor.userId,
			employeeId: target.id,
			changes: JSON.stringify({
				historicalLastWorkingDay: { from: null, to: cutoff.lastWorkingDay },
			}),
			metadata: JSON.stringify({
				reason: "historical_departure_date_recorded",
				employmentPeriodId: targetPeriod.id,
				lastWorkingDay: cutoff.lastWorkingDay,
				cutoff: cutoff.cutoff.toString(),
				note: input.reason?.trim() || null,
			}),
		});
		return result;
	});
}

function resolveRetrospectiveCutoff(
	lastWorkingDay: string,
	timezone: string | null,
	now: Instant,
	notInPastCode: "departure_date_not_in_past" | "departure_reopen_forbidden",
) {
	try {
		return retrospectiveDepartureCutoff({ lastWorkingDay, timezone, now });
	} catch (error) {
		if (error instanceof Error && error.message === "departure_date_not_in_past") {
			throw new DepartureCommandError(notInPastCode);
		}
		if (error instanceof RangeError && /time ?zone/i.test(error.message)) {
			throw new DepartureCommandError("invalid_timezone");
		}
		throw error;
	}
}

function assertCutoffNotBeforePeriodStart(
	startedAt: Date | null,
	cutoff: { lastWorkingDay: string; timezone: string; cutoff: Instant },
) {
	if (!startedAt) return;
	const startInstant = instantFromDate(startedAt);
	const startLocalDate = plainDateAt(startInstant, cutoff.timezone);
	if (
		comparePlainDates(parsePlainDate(cutoff.lastWorkingDay), startLocalDate) < 0 ||
		compareInstants(cutoff.cutoff, startInstant) < 0
	) {
		throw new DepartureCommandError("departure_before_employment_start");
	}
}

/**
 * The replacement must be another active, approved member of the same
 * organization. Selecting one grants no authority; per-assignment eligibility
 * is re-checked at handover. Outstanding approval duties require either a
 * replacement or explicit acknowledgment that admins will resolve them.
 */
async function assertReplacementChoice(
	tx: LifecycleClient,
	organizationId: string,
	targetId: string,
	input: {
		replacementEmployeeId: string | null;
		acknowledgeUnassignedDuties: boolean;
	},
) {
	if (input.replacementEmployeeId !== null) {
		if (input.replacementEmployeeId === targetId) {
			throw new DepartureCommandError("replacement_invalid");
		}
		const eligible = await tx.execute(sql`
			SELECT 1 FROM employee e
			JOIN member m ON m.user_id = e.user_id AND m.organization_id = e.organization_id
			WHERE e.organization_id = ${organizationId} AND e.id = ${input.replacementEmployeeId}
				AND e.is_active = true AND m.status = 'approved'
		`);
		if (sqlRows(eligible).length === 0) throw new DepartureCommandError("replacement_invalid");
		return;
	}
	if (input.acknowledgeUnassignedDuties) return;
	// Duties of owner-routed kinds are re-routed by their module, never handed over.
	const duties = await tx.execute(sql`
		SELECT 1 FROM approval_stage_assignment a
		JOIN approval_workflow w ON w.id = a.workflow_id AND w.organization_id = a.organization_id
		WHERE a.organization_id = ${organizationId} AND a.approver_employee_id = ${targetId}
			AND a.status = 'pending' AND ${handedOverWorkflowSql("w")}
		LIMIT 1
	`);
	if (sqlRows(duties).length > 0) throw new DepartureCommandError("replacement_required");
}

type RehireResult = { employmentPeriodId: string };

/**
 * Starts a new employment period at one server instant on the existing
 * profile. Every term, the role, team, manager and work policy come from the
 * confirmed input; nothing from the previous stint is restored implicitly.
 * Approved membership is required before access returns, and billing
 * recomputes the current seat count rather than applying an increment.
 */
async function rehireEmployee(
	deps: DepartureCommandDependencies,
	actor: LifecycleActor,
	input: RehireEmployee,
): Promise<RehireResult> {
	const fingerprint = requestFingerprint(actor, "rehire_employee", input);
	return deps.db.transaction(async (tx) => {
		// Astra #2: Acquire (0) org policy advisory lock SHARED BEFORE beginCommand's (1.5)
		// organization FOR UPDATE, then lock (2) employee FOR UPDATE and (3) active employee policy
		// assignments ORDER BY id FOR UPDATE to strictly match universal lock order.
		const orgLockKey = `contract_default_org:${actor.organizationId}`;
		await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${orgLockKey}))`);
		const target = await beginCommand(tx, actor, input.employeeId);
		await lockEmployeeRow(tx, { organizationId: actor.organizationId, employeeId: target.id });
		await lockEmployeeActivePolicyAssignmentsInTx(tx, actor.organizationId, target.id);
		// Astra #8: Capture timestamp strictly AFTER acquiring locks.
		const now = deps.clock.nowInstant();
		const nowDate = dateFromInstant(now);
		const replay = await readReceipt<RehireResult>(tx, actor, input.requestId, fingerprint);
		if (replay) return replay;

		await assertActorMayDepart(tx, actor, target);
		const membership = await tx.execute(sql`
			SELECT 1 FROM member
			WHERE organization_id = ${actor.organizationId} AND user_id = ${target.userId}
				AND status = 'approved'
		`);
		if (sqlRows(membership).length === 0) throw new DepartureCommandError("membership_required");

		const periods = await tx
			.select({
				id: employeeEmploymentPeriod.id,
				status: employeeEmploymentPeriod.status,
				endedAt: employeeEmploymentPeriod.endedAt,
			})
			.from(employeeEmploymentPeriod)
			.where(
				and(
					eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
					eq(employeeEmploymentPeriod.employeeId, target.id),
				),
			);
		if (periods.some((period) => period.status === "open")) {
			throw new DepartureCommandError("employee_already_employed");
		}
		// The confirmed previous stint must be the one an effective departure ended.
		const [previous] = await tx
			.select({ endedAt: employeeEmploymentPeriod.endedAt })
			.from(employeeEmploymentPeriod)
			.innerJoin(
				employeeDeparture,
				and(
					eq(employeeDeparture.organizationId, employeeEmploymentPeriod.organizationId),
					eq(employeeDeparture.employmentPeriodId, employeeEmploymentPeriod.id),
					eq(employeeDeparture.status, "effective"),
				),
			)
			.where(
				and(
					eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
					eq(employeeEmploymentPeriod.employeeId, target.id),
					eq(employeeEmploymentPeriod.id, input.previousEmploymentPeriodId),
					eq(employeeEmploymentPeriod.status, "closed"),
				),
			)
			.orderBy(desc(employeeDeparture.effectiveAt))
			.limit(1);
		const latestEnd = periods
			.map((period) => period.endedAt?.getTime() ?? Number.NEGATIVE_INFINITY)
			.reduce((latest, end) => Math.max(latest, end), Number.NEGATIVE_INFINITY);
		if (!previous?.endedAt || previous.endedAt.getTime() !== latestEnd) {
			throw new DepartureCommandError("rehire_conflict");
		}
		if (previous.endedAt.getTime() > nowDate.getTime()) {
			throw new DepartureCommandError("rehire_conflict");
		}

		const engagementKind = input.engagementKind ?? "employee";
		await assertRehireTermsBelongToOrganization(tx, actor.organizationId, target.id, input);
		const timezone = await loadOrganizationTimezone(tx, actor.organizationId);

		// The new period carries its own engagement kind; the employee follows it
		// below, which the database allows only once this period is the open one (#1995).
		const [period] = await tx
			.insert(employeeEmploymentPeriod)
			.values({
				organizationId: actor.organizationId,
				employeeId: target.id,
				status: "open",
				startedAt: nowDate,
				startProvenance: "recorded",
				engagementKind,
				createdAt: nowDate,
				createdBy: actor.userId,
			})
			.returning({ id: employeeEmploymentPeriod.id });
		if (!period) throw new Error("employment_period_not_created");

		// The period starts at the rehire instant; its terms start on the
		// org-local rehire date, stored as a calendar date like all terms (D1).
		const rehirePlainDate = plainDateAt(now, timezone);
		const useDbClockTimestamp = deps.clock === systemClock;
		// Employment terms and the work policy are employee-only (#1995).
		const insertedTerms =
			engagementKind === "employee"
				? await writeEmploymentTerms(tx, {
						organizationId: actor.organizationId,
						employeeId: target.id,
						actorUserId: actor.userId,
						now: nowDate,
						useDbClockTimestamp,
						terms: {
							validFrom: utcMidnight(rehirePlainDate),
							status: "active",
							contractType: input.contractType,
							weeklyContractMinutes: input.weeklyContractMinutes,
							probationStartsOn: localDateStart(input.probationStartsOn, timezone),
							probationEndsOn: localDateStart(input.probationEndsOn, timezone),
							workModel: input.workModel,
							workPolicyId: input.workPolicyId,
							hourlyRate: input.hourlyRate ?? null,
							currency: input.currency,
							changeReason: input.changeReason,
							reviewState: "confirmed",
						},
					})
				: null;
		// A1-8: Project the rehire work policy into `work_policy_assignment` in the same
		// transaction so transactional clock-out break snapshots resolve the selected policy.
		if (insertedTerms && input.workPolicyId) {
			await replacePolicyAssignmentWindowInTx(tx, {
				organizationId: actor.organizationId,
				actorUserId: actor.userId,
				target: {
					assignmentType: "employee",
					teamId: null,
					employeeId: target.id,
					priority: 2,
				},
				policyId: input.workPolicyId,
				effectiveFromDate: rehirePlainDate.toString(),
				effectiveUntilDate: null,
				sourceKind: "employment_terms",
				sourceContractDefaultId: null,
				sourceEmploymentHistoryId: insertedTerms.id,
				now: nowDate,
				useDbClockTimestamp,
			});
		}
		await tx.delete(employeeManagers).where(eq(employeeManagers.employeeId, target.id));
		if (input.primaryManagerId) {
			await tx.insert(employeeManagers).values({
				employeeId: target.id,
				managerId: input.primaryManagerId,
				isPrimary: true,
				assignedBy: actor.userId,
				assignedAt: nowDate,
				createdAt: nowDate,
			});
		}
		await tx
			.update(employee)
			.set({
				isActive: true,
				role: input.role,
				engagementKind,
				// An External Contractor keeps the column's default; it has no employee contract.
				contractType: engagementKind === "employee" ? input.contractType : "fixed",
				endDate: null,
				updatedAt: nowDate,
			})
			.where(and(eq(employee.organizationId, actor.organizationId), eq(employee.id, target.id)));
		// The rehire's team is a move (Organization ADR 0010); "No team" ends the old primary
		// membership. Departure ended every driving authorization, so nothing else ends.
		await placeArrivingEmployee(tx, {
			organizationId: actor.organizationId,
			employeeId: target.id,
			teamId: input.teamId ?? null,
			createdBy: actor.userId,
		});

		await tx
			.insert(employeeDepartureTask)
			.values({
				organizationId: actor.organizationId,
				employeeId: target.id,
				employmentPeriodId: period.id,
				departureId: null,
				kind: "billing_sync",
				dedupeKey: `billing:rehire:${period.id}`,
			})
			.onConflictDoNothing();

		const result = { employmentPeriodId: period.id };
		await writeReceipt(tx, {
			actor,
			employeeId: target.id,
			employmentPeriodId: period.id,
			departureId: null,
			revision: null,
			requestId: input.requestId,
			fingerprint,
			kind: "employee_rehired",
			occurredAt: nowDate,
			result,
			metadata: {
				previousEmploymentPeriodId: input.previousEmploymentPeriodId,
				engagementKind,
			},
		});
		return result;
	});
}

/**
 * Team, manager and work policy must all belong to the same organization. The
 * contract terms and work policy are checked for an employee stint only.
 */
async function assertRehireTermsBelongToOrganization(
	tx: LifecycleClient,
	organizationId: string,
	employeeId: string,
	input: RehireEmployee,
) {
	if ((input.engagementKind ?? "employee") === "employee") {
		if (input.contractType === "hourly" && !input.hourlyRate) {
			throw new DepartureCommandError("rehire_terms_invalid");
		}
		// Astra #3: Require an ACTIVE organization-owned work policy locked FOR SHARE (level 4).
		const policyActive =
			input.workPolicyId !== null &&
			(await verifyActiveWorkPolicyForShareInTx(tx, organizationId, input.workPolicyId));
		if (!policyActive) {
			throw new DepartureCommandError("rehire_terms_invalid");
		}
	}
	const facts = await tx.execute<{
		team_ok: boolean;
		manager_ok: boolean;
	}>(sql`
		SELECT
			(${input.teamId}::uuid IS NULL OR EXISTS (
				SELECT 1 FROM team WHERE id = ${input.teamId}::uuid AND organization_id = ${organizationId}
			)) AS team_ok,
			(${input.primaryManagerId}::uuid IS NULL OR EXISTS (
				SELECT 1 FROM employee
				WHERE id = ${input.primaryManagerId}::uuid AND organization_id = ${organizationId}
					AND is_active = true AND id <> ${employeeId}
			)) AS manager_ok
	`);
	const checks = sqlRows(facts)[0];
	if (!checks?.team_ok || !checks.manager_ok) {
		throw new DepartureCommandError("rehire_terms_invalid");
	}
}

/** ISO calendar date interpreted at its start of day in the organization zone. */
function localDateStart(value: string | null, timezone: string): Date | null {
	if (!value) return null;
	return dateFromInstant(parsePlainDate(value).toZonedDateTime(timezone).toInstant());
}

type CommandTarget = { id: string; userId: string };

async function beginCommand(
	tx: LifecycleClient,
	actor: LifecycleActor,
	employeeId: string,
): Promise<CommandTarget> {
	await assertReadCommitted(tx);
	await lockLifecycleScope(tx, actor.organizationId, employeeId);
	return readCommandTarget(tx, actor, employeeId);
}

/** The command's employee, read under the lifecycle locks. */
async function readCommandTarget(
	tx: LifecycleClient,
	actor: LifecycleActor,
	employeeId: string,
): Promise<CommandTarget> {
	const [target] = await tx
		.select({ id: employee.id, userId: employee.userId })
		.from(employee)
		.where(and(eq(employee.organizationId, actor.organizationId), eq(employee.id, employeeId)));
	if (!target) throw new DepartureCommandError("employee_not_found");
	return target;
}

/**
 * Actor authority is loaded server-side under the organization lock; holding
 * an employee or departure ID never implies it.
 */
async function assertActorMayDepart(
	tx: LifecycleClient,
	actor: LifecycleActor,
	target: CommandTarget,
) {
	if (target.userId === actor.userId) throw new DepartureCommandError("self_target");
	const reason = await evaluateDepartureAuthority(tx, {
		organizationId: actor.organizationId,
		targetUserId: target.userId,
		initiatorUserId: actor.userId,
	});
	if (reason === "initiator_authorization_lost") {
		throw new DepartureCommandError("actor_not_authorized");
	}
	if (reason) throw new DepartureCommandError(reason);
}

/** Cancelling needs owner/admin authority but not the final-owner invariant. */
async function assertActorMayManage(
	tx: LifecycleClient,
	actor: LifecycleActor,
	target: CommandTarget,
) {
	if (target.userId === actor.userId) throw new DepartureCommandError("self_target");
	const reason = await evaluateDepartureAuthority(tx, {
		organizationId: actor.organizationId,
		targetUserId: target.userId,
		initiatorUserId: actor.userId,
	});
	if (reason === "initiator_authorization_lost") {
		throw new DepartureCommandError("actor_not_authorized");
	}
	if (reason === "owner_authorization_required") throw new DepartureCommandError(reason);
}

async function ensureOpenEmploymentPeriod(
	tx: LifecycleClient,
	organizationId: string,
	employeeId: string,
): Promise<string> {
	const period = await resolveCurrentEmploymentPeriod(tx, {
		organizationId,
		employeeId,
	});
	if (period?.status !== "open") throw new DepartureCommandError("no_open_employment_period");
	return period.id;
}

async function resolveCutoff(
	tx: LifecycleClient,
	organizationId: string,
	lastWorkingDay: string,
	now: Instant,
	employeeId: string,
	expectedRevision: number | null,
) {
	const [org] = await tx
		.select({ timezone: organization.timezone })
		.from(organization)
		.where(eq(organization.id, organizationId));
	const [previous] =
		expectedRevision === null
			? []
			: await tx
					.select({ timezone: employeeDeparture.timezone })
					.from(employeeDeparture)
					.where(
						and(
							eq(employeeDeparture.organizationId, organizationId),
							eq(employeeDeparture.employeeId, employeeId),
							eq(employeeDeparture.revision, expectedRevision),
							inArray(employeeDeparture.status, ["pending", "blocked"]),
						),
					);
	try {
		return departureCutoff({
			lastWorkingDay,
			timezone: previous?.timezone ?? org?.timezone ?? null,
			now,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "departure_date_in_past") {
			throw new DepartureCommandError("departure_date_in_past");
		}
		if (error instanceof RangeError && /time ?zone/i.test(error.message)) {
			throw new DepartureCommandError("invalid_timezone");
		}
		throw error;
	}
}

async function persistDispatchIntent(
	tx: LifecycleClient,
	identity: {
		organizationId: string;
		employeeId: string;
		employmentPeriodId: string;
		departureId: string;
		revision: number;
	},
) {
	await tx
		.insert(employeeDepartureTask)
		.values({
			organizationId: identity.organizationId,
			employeeId: identity.employeeId,
			employmentPeriodId: identity.employmentPeriodId,
			departureId: identity.departureId,
			kind: "dispatch_departure",
			dedupeKey: `dispatch:${identity.departureId}:${identity.revision}`,
			payload: { revision: identity.revision },
		})
		.onConflictDoNothing();
}

/**
 * A request receipt is event index 0 for the request. Replaying the same
 * payload returns the original result; a different payload under the same
 * request ID is rejected.
 */
function readReceipt<T>(
	tx: LifecycleClient,
	actor: LifecycleActor,
	requestId: string,
	fingerprint: string,
): Promise<T | null> {
	return readLedgerReceipt<T>(
		tx,
		actor,
		requestId,
		fingerprint,
		() => new DepartureCommandError("request_conflict"),
	);
}
