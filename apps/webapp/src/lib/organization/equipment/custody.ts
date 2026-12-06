import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import type { db as database } from "@/db";
import { organization, user } from "@/db/auth-schema";
import { employee, employeeEmploymentPeriod, team, userSettings } from "@/db/schema";
import {
	equipmentAssignment,
	equipmentCaseHoldEvent,
	equipmentCommand,
	equipmentCorrection,
	equipmentException,
	equipmentHandout,
	equipmentHandover,
	equipmentItem,
	equipmentPolicy,
	equipmentTransfer,
	equipmentType,
} from "@/db/schema/equipment";
import { buildAuthUserDisplayName } from "@/lib/auth/derived-user-name";
import {
	dateFromInstant,
	instantFromDate,
	parsePlainDate,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { AuthorizationError } from "@/lib/effect/errors";
import {
	employeeHasOrganizationAccess,
	resolveEmployeeOrganizationAccess,
} from "@/lib/employee-lifecycle/access";
import { resolveOrganizationTimezone } from "@/lib/timezone/resolve-timezone";
import { correctAccessoryReceipt } from "./accessory-corrections";
import { itemBackForAccessories, itemIsBack } from "./item-back";
import {
	prepareAccessoryClosure,
	prepareAccessoryReceipt,
	prepareAccessoryRecovery,
	readAssignmentAccessories,
	recordAccessoryClosure,
	recordAccessoryReceipt,
	recordIssuedAccessories,
	resolveIssuedAccessories,
} from "./accessory-handovers";
import { handedBackAccessories, passedOnAccessories } from "./accessory-transfers";
import {
	authorizeCustodyConfirmation,
	receiptProposer,
	receiveAnonymousCustody,
} from "./anonymous-custody";
import {
	type EquipmentAssignmentView,
	type EquipmentChange,
	type EquipmentCommandOutcome,
	type EquipmentExceptionView,
	type EquipmentHandoutIssued,
	type EquipmentHandoutOutcome,
	type EquipmentFilters,
	type EquipmentHandoverView,
	type EquipmentItemRead,
	type EquipmentOutcome,
	type EquipmentView,
	equipmentChangeSchema,
} from "./contracts";
import {
	canCorrectEquipmentHistory,
	correctEquipment,
	correctEquipmentTransfer,
	correctionRefusal,
	effectiveException,
	effectiveHandover,
} from "./corrections";
import { effectiveEquipmentDeadline } from "./deadlines";
import { equipmentHandoutPdfLanguage } from "./handout-contracts";
import {
	allocateEquipmentIdentifiers,
	peekEquipmentIdentifierPreviews,
	resolveEquipmentIdentifierPrefix,
} from "./identifier-sequence";
import {
	equipmentPickerColumns,
	equipmentPickerPerson,
	equipmentPickerTeamJoin,
} from "./picker-person";
import { equipmentCoversContext, readEquipmentEndingContexts } from "./endings";
import { withEquipmentPhotos } from "./photo-reads";
import { applyItemReadiness, readItemReadiness } from "./readiness";
import {
	changeEquipmentCaseHold,
	equipmentRetentionStatus,
	recordEquipmentCommandAssignments,
} from "./retention";
import {
	applyClosure,
	applyReceipt,
	assignmentSettlement,
	exceptionRecovery,
	isFullyReceived,
	outstandingQuantity,
	owesReturn,
	receivableQuantity,
	recoverableQuantity,
	settlementColumns,
} from "./settlement";
import {
	type EquipmentTransaction,
	prepareEquipmentTypeForIssuance,
} from "./setup";
import { defaultLifespanFromColumns, isPastUsableUntil } from "./usable-until";

const scoped = (organizationId: string, id: string) =>
	and(
		eq(equipmentItem.organizationId, organizationId),
		eq(equipmentItem.id, id),
	);
const assignmentScope = (organizationId: string, id: string) =>
	and(
		eq(equipmentAssignment.organizationId, organizationId),
		eq(equipmentAssignment.id, id),
	);

import {
	type EquipmentActor,
	equipmentAccess,
	equipmentAssignmentScope,
	equipmentCoversAssignment,
	equipmentCoversEmployee,
	equipmentCoversItem,
	equipmentItemScope,
	equipmentSubjectScope,
	lockEquipmentContext,
} from "./access";

export type { EquipmentActor } from "./access";

async function organizationCalendar(
	tx: EquipmentTransaction,
	organizationId: string,
) {
	const [org] = await tx
		.select({
			timezone: organization.timezone,
			policyOrganizationId: equipmentPolicy.organizationId,
			retentionMonths: equipmentPolicy.retentionMonths,
		})
		.from(organization)
		.leftJoin(
			equipmentPolicy,
			eq(equipmentPolicy.organizationId, organization.id),
		)
		.where(eq(organization.id, organizationId));
	const timezone = resolveOrganizationTimezone(org?.timezone).timezone;
	const now = systemClock.nowInstant();
	return {
		timezone,
		now,
		policyConfigured: !!org?.policyOrganizationId,
		retentionMonths: org?.retentionMonths ?? null,
		today: now.toZonedDateTimeISO(timezone).toPlainDate(),
	};
}

/**
 * Invalid input. When every problem lies inside handout lines (#2174), the first such
 * line is named so the draft can mark it; a problem with the command's own fields,
 * or with the list of lines as a whole, names none.
 */
function invalidInput(
	issues: readonly { path: readonly PropertyKey[] }[],
): EquipmentOutcome | EquipmentHandoutOutcome {
	const lines = issues.map(({ path }) =>
		path[0] === "lines" && typeof path[1] === "number" ? path[1] : undefined,
	);
	if (!lines.length || lines.some((line) => line === undefined))
		return { ok: false, reason: "invalid_input" };
	return { ok: false, reason: "invalid_input", lineIndex: Math.min(...(lines as number[])) };
}

/**
 * The command boundary owns authorization, replay, chronology and all writes together.
 * `issue_handout` returns the handout's outcome; every other command its record's.
 */
export async function applyEquipmentChange<const Input>(
	db: typeof database,
	actor: EquipmentActor,
	input: Input,
): Promise<EquipmentCommandOutcome<Input>> {
	return (await applyAnyEquipmentChange(db, actor, input)) as EquipmentCommandOutcome<Input>;
}

/**
 * Canonical fingerprint payload for equipment commands (#2181, #2182): omits
 * `identifierMode` in manual mode and omits `usableUntilDate` when null/omitted
 * so pre-deployment registrations replay identically and omitted vs. explicit
 * defaults share one fingerprint; hashes `"generate"` mode without ever hashing
 * server-generated identifier values.
 */
function canonicalRegistrationPayload<
	T extends {
		identifierMode?: "manual" | "generate";
		usableUntilDate?: string | null;
	},
>(value: T): Partial<T> {
	const copy: Partial<T> = { ...value };
	if (copy.identifierMode !== "generate") {
		delete copy.identifierMode;
	}
	if (copy.usableUntilDate == null) {
		delete copy.usableUntilDate;
	}
	return copy;
}

function equipmentFingerprintPayload(change: EquipmentChange) {
	if (
		change.kind === "register_and_issue_individual" ||
		change.kind === "register_historical_individual"
	) {
		return canonicalRegistrationPayload(change);
	}
	if (change.kind === "issue_handout") {
		if (!change.lines.some((line) => line.kind === "new_individual")) return change;
		return {
			...change,
			lines: change.lines.map((line) =>
				line.kind !== "new_individual" ? line : canonicalRegistrationPayload(line),
			),
		};
	}
	return change;
}

async function applyAnyEquipmentChange(
	db: typeof database,
	actor: EquipmentActor,
	input: unknown,
): Promise<EquipmentOutcome | EquipmentHandoutOutcome> {
	const parsed = equipmentChangeSchema.safeParse(input);
	if (!parsed.success) return invalidInput(parsed.error.issues);
	const change = parsed.data;
	const fingerprint = createHash("sha256")
		.update(
			JSON.stringify({
				actor: actor.userId,
				change: equipmentFingerprintPayload(change),
			}),
		)
		.digest("hex");
	return db
		.transaction(async (tx): Promise<EquipmentOutcome | EquipmentHandoutOutcome> => {
			// Route before locks, then confirm under them. Employee user identity must not drift.
			const [target] =
				change.kind === "issue_handout" ||
				change.kind === "record_historical_individual" ||
				change.kind === "record_historical_quantity" ||
				change.kind === "register_historical_individual" ||
				change.kind === "issue_individual" ||
				change.kind === "issue_quantity" ||
				change.kind === "register_and_issue_individual" ||
				change.kind === "transfer_equipment"
					? await tx
							.select({ id: employee.id, userId: employee.userId })
							.from(employee)
							.where(
								and(
									eq(employee.organizationId, actor.organizationId),
									eq(employee.id, change.employeeId),
								),
							)
					: [];
			const proposer =
				change.kind === "confirm_custody_receipt"
					? await receiptProposer(tx, actor.organizationId, change.proposalId)
					: null;
			await lockEquipmentContext(
				tx,
				actor,
				target,
				proposer?.proposedBy ? [proposer.proposedBy] : [],
			);
			const access = await equipmentAccess(tx, actor);
			if (
				!access.canManage ||
				((change.kind === "close_return" ||
					change.kind === "correct_exception" ||
					change.kind === "place_case_hold" ||
					change.kind === "release_case_hold") &&
					!access.canAdminister)
			)
				return { ok: false, reason: "forbidden" };
			if (
				change.kind === "propose_custody_receipt" ||
				change.kind === "confirm_custody_receipt" ||
				change.kind === "clear_item" ||
				change.kind === "mark_item_unavailable" ||
				change.kind === "retire_item"
			) {
				if (
					(change.kind === "propose_custody_receipt" ||
						change.kind === "confirm_custody_receipt") &&
					!access.all
				)
					return { ok: false, reason: "forbidden" };
				if (change.kind === "confirm_custody_receipt") {
					const refusal = await authorizeCustodyConfirmation(
						tx,
						actor,
						change.proposalId,
						systemClock.nowInstant(),
					);
					if (refusal) return refusal;
				}
				const [covered] = await tx
					.select({ id: equipmentItem.id })
					.from(equipmentItem)
					.where(
						and(
							scoped(actor.organizationId, change.itemId),
							equipmentItemScope(access),
						),
					);
				if (!covered)
					return { ok: false, reason: access.all ? "not_found" : "forbidden" };
			} else {
				const subjectId =
					change.kind === "issue_handout" ||
					change.kind === "record_historical_individual" ||
					change.kind === "record_historical_quantity" ||
					change.kind === "register_historical_individual" ||
					change.kind === "issue_individual" ||
					change.kind === "issue_quantity" ||
					change.kind === "register_and_issue_individual" ||
					change.kind === "transfer_equipment"
						? change.employeeId
						: (
								await tx
									.select({ employeeId: equipmentAssignment.employeeId })
									.from(equipmentAssignment)
									.where(
										assignmentScope(actor.organizationId, change.assignmentId),
									)
							)[0]?.employeeId;
				const sourceId =
					change.kind === "transfer_equipment"
						? (
								await tx
									.select({ employeeId: equipmentAssignment.employeeId })
									.from(equipmentAssignment)
									.where(
										assignmentScope(actor.organizationId, change.assignmentId),
									)
							)[0]?.employeeId
						: subjectId;
				if (
					!subjectId ||
					!sourceId ||
					!(await equipmentCoversEmployee(tx, actor, access, subjectId)) ||
					(sourceId !== subjectId &&
						!(await equipmentCoversEmployee(tx, actor, access, sourceId)))
				)
					return {
						ok: false,
						reason: access.canAdminister ? "not_found" : "forbidden",
					};
			}
			if (
				"assignmentId" in change &&
				!(await equipmentCoversAssignment(
					tx,
					actor,
					access,
					change.assignmentId,
				))
			)
				return { ok: false, reason: access.all ? "not_found" : "forbidden" };
			if (
				(change.kind === "correct_issue" ||
					change.kind === "correct_receipt" ||
					change.kind === "correct_accessory_receipt" ||
					change.kind === "correct_exception" ||
					change.kind === "correct_transfer") &&
				!(await canCorrectEquipmentHistory(
					tx,
					actor,
					access,
					change.assignmentId,
				))
			)
				return { ok: false, reason: "forbidden" };
			const [replay] = await tx
				.select()
				.from(equipmentCommand)
				.where(
					and(
						eq(equipmentCommand.organizationId, actor.organizationId),
						eq(equipmentCommand.requestId, change.requestId),
					),
				);
			if (replay?.result && "employeeId" in change)
				for (const id of "assignments" in replay.result
					? replay.result.assignments.map((line) => line.assignmentId)
					: [replay.result.id])
					if (!(await equipmentCoversAssignment(tx, actor, access, id)))
						return { ok: false, reason: "forbidden" };
			if (replay)
				return !replay.result
					? { ok: false, reason: "history_removed" }
					: replay.fingerprint === fingerprint
						? replay.result
						: { ok: false, reason: "request_conflict" };
			const { today, now, timezone } = await organizationCalendar(
				tx,
				actor.organizationId,
			);
			if (
				change.kind === "propose_custody_receipt" ||
				change.kind === "confirm_custody_receipt" ||
				change.kind === "clear_item" ||
				change.kind === "mark_item_unavailable" ||
				change.kind === "retire_item"
			) {
				const outcome =
					change.kind === "propose_custody_receipt" ||
					change.kind === "confirm_custody_receipt"
						? await receiveAnonymousCustody(tx, actor, change, today, now)
						: await applyItemReadiness(tx, actor, change, dateFromInstant(now));
				if (outcome.ok)
					await tx.insert(equipmentCommand).values({
						organizationId: actor.organizationId,
						requestId: change.requestId,
						fingerprint,
						result: outcome,
						createdAt: dateFromInstant(now),
					});
				return outcome;
			}
			const outcome =
				change.kind === "issue_handout"
					? await issueEquipmentHandout(tx, actor, change, target, today, now)
					: change.kind === "place_case_hold" || change.kind === "release_case_hold"
					? await changeEquipmentCaseHold(tx, actor, change, now)
					: change.kind === "correct_transfer"
						? await correctEquipmentTransfer(
								tx,
								actor,
								change,
								today,
								now,
								timezone,
							)
						: change.kind === "correct_issue" ||
								change.kind === "correct_receipt" ||
								change.kind === "correct_exception"
							? await correctEquipment(tx, actor, change, today, now, timezone)
							: change.kind === "correct_accessory_receipt"
								? await correctAccessoryReceipt(tx, actor, change, today, now, timezone)
								: change.kind === "close_return"
								? await closeEquipmentReturn(tx, actor, change, now)
								: change.kind === "receive_accessories" ||
										(change.kind === "receive_exception" && !change.exceptionId)
									? await receiveOwedAccessories(tx, actor, change, today, now, timezone)
									: change.kind === "transfer_equipment"
										? await transferEquipment(tx, actor, change, target, today, now)
										: await performHandover(tx, actor, change, target, today, now);
			if (!outcome.ok) return outcome;
			await tx.insert(equipmentCommand).values({
				organizationId: actor.organizationId,
				requestId: change.requestId,
				fingerprint,
				result: outcome,
				createdAt: dateFromInstant(now),
			});
			await recordEquipmentCommandAssignments(
				tx,
				actor.organizationId,
				change,
				outcome,
				now,
			);
			return outcome;
		})
		.catch((error: unknown) => {
			if (error instanceof TransferRefusal) return error.outcome;
			const correction = correctionRefusal(error);
			if (correction) return correction;
			throw error;
		});
}

type HandoverChange = Extract<
	EquipmentChange,
	{
		kind:
			| "record_historical_individual"
			| "record_historical_quantity"
			| "register_historical_individual"
			| "register_and_issue_individual"
			| "issue_individual"
			| "issue_quantity"
			| "receive_individual"
			| "receive_quantity"
			| "receive_exception";
	}
>;
type HandoverTarget = { id: string; userId: string } | undefined;

async function closeEquipmentReturn(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	change: Extract<EquipmentChange, { kind: "close_return" }>,
	now: Temporal.Instant,
): Promise<EquipmentOutcome> {
	const [assignment] = await tx
		.select()
		.from(equipmentAssignment)
		.where(assignmentScope(actor.organizationId, change.assignmentId));
	if (!assignment) return { ok: false, reason: "not_found" };
	// Quantity equipment has no accessories (ADR 0016).
	if (!assignment.itemId && change.accessories) return { ok: false, reason: "invalid_input" };
	const [holder] = await tx
		.select({ userId: employee.userId })
		.from(employee)
		.where(
			and(
				eq(employee.organizationId, actor.organizationId),
				eq(
					employee.id,
					assignment.employeeId ?? "00000000-0000-0000-0000-000000000000",
				),
			),
		);
	if (holder?.userId === actor.userId)
		return { ok: false, reason: "self_exception" };
	if (assignment.revision !== change.expectedRevision)
		return { ok: false, reason: "stale_revision" };
	const settled =
		change.quantity === undefined
			? undefined
			: applyClosure(assignmentSettlement(assignment), change.outcome, change.quantity);
	if (settled && !settled.ok) return settled;
	// Owed accessories close like the item, line by line (#2171, ADR 0016).
	const accessories = await prepareAccessoryClosure(
		tx,
		actor.organizationId,
		assignment,
		change.outcome,
		change.accessories ?? [],
	);
	if (!accessories.ok) return accessories;
	if (change.quantity !== undefined)
		await tx.insert(equipmentException).values({
			organizationId: actor.organizationId,
			assignmentId: assignment.id,
			kind: change.outcome,
			quantity: change.quantity,
			reason: change.reason,
			actorId: actor.userId,
			recordedAt: dateFromInstant(now),
		});
	await recordAccessoryClosure(tx, actor.organizationId, assignment.id, accessories, {
		kind: change.outcome,
		reason: change.reason,
		actorId: actor.userId,
		recordedAt: now,
	});
	const revision = assignment.revision + 1;
	await tx
		.update(equipmentAssignment)
		.set({ ...(settled ? settlementColumns(settled.settlement) : {}), revision })
		.where(assignmentScope(actor.organizationId, assignment.id));
	const outcome = { ok: true, id: assignment.id, revision } as const;
	return outcome;
}

/**
 * Owed accessories received on their own (#2170, ADR 0016) after the item came back
 * without them, or received against their loss or return waiver (#2171). An accessory
 * waits for its item (#2192): while the item is still an outstanding return this refuses
 * as `item_outstanding`, and the accessories come back with the item's receipt instead.
 * An item closed as lost or return waived counts as back. Refusal order: no self-receipt,
 * current revision, item no longer outstanding, then a date neither in the future, nor
 * before the issue, nor before the item's receipt or closure day, and at most what each
 * line (or decision) can receive.
 */
async function receiveOwedAccessories(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	change: Extract<EquipmentChange, { kind: "receive_accessories" | "receive_exception" }>,
	today: Temporal.PlainDate,
	now: Temporal.Instant,
	timezone: string,
): Promise<EquipmentOutcome> {
	const [assignment] = await tx
		.select()
		.from(equipmentAssignment)
		.where(assignmentScope(actor.organizationId, change.assignmentId));
	if (!assignment) return { ok: false, reason: "not_found" };
	// Quantity equipment has no accessories (ADR 0016).
	if (!assignment.itemId) return { ok: false, reason: "invalid_input" };
	const [holder] = await tx
		.select({ userId: employee.userId })
		.from(employee)
		.where(
			and(
				eq(employee.organizationId, actor.organizationId),
				eq(employee.id, assignment.employeeId ?? "00000000-0000-0000-0000-000000000000"),
			),
		);
	if (holder?.userId === actor.userId) return { ok: false, reason: "self_receipt" };
	if (assignment.revision !== change.expectedRevision)
		return { ok: false, reason: "stale_revision" };
	const item = await itemBackForAccessories(tx, actor.organizationId, assignment, timezone);
	if (!item.back) return { ok: false, reason: "item_outstanding" };
	const actualDate = parsePlainDate(change.actualDate);
	if (Temporal.PlainDate.compare(actualDate, today) > 0)
		return { ok: false, reason: "future_date" };
	if (item.backSince && Temporal.PlainDate.compare(actualDate, item.backSince) < 0)
		return { ok: false, reason: "conflicting_history" };
	const [originalIssue] = await tx
		.select()
		.from(equipmentHandover)
		.where(
			and(
				eq(equipmentHandover.organizationId, actor.organizationId),
				eq(equipmentHandover.assignmentId, assignment.id),
				eq(equipmentHandover.kind, "issue"),
			),
		);
	const issue = originalIssue ? effectiveHandover(originalIssue) : undefined;
	if (
		!issue ||
		(issue.actualDate !== null &&
			Temporal.PlainDate.compare(actualDate, parsePlainDate(issue.actualDate)) < 0)
	)
		return { ok: false, reason: "conflicting_history" };
	const accessories =
		change.kind === "receive_accessories"
			? await prepareAccessoryReceipt(tx, actor.organizationId, assignment, change.accessories)
			: await prepareAccessoryRecovery(
					tx,
					actor.organizationId,
					assignment,
					change.accessories ?? [],
					actualDate,
					timezone,
				);
	if (!accessories.ok) return accessories;
	await recordAccessoryReceipt(tx, actor.organizationId, assignment.id, accessories, {
		handoverId: null,
		actualDate: change.actualDate,
		condition: change.condition,
		notes: change.notes || null,
		actorId: actor.userId,
		recordedAt: now,
	});
	const revision = assignment.revision + 1;
	await tx
		.update(equipmentAssignment)
		.set({ revision })
		.where(assignmentScope(actor.organizationId, assignment.id));
	return { ok: true, id: assignment.id, revision };
}

/** A refusal after writes began: thrown so the whole command's transaction rolls back. */
class TransferRefusal extends Error {
	constructor(readonly outcome: Extract<EquipmentOutcome | EquipmentHandoutOutcome, { ok: false }>) {
		super("Equipment transfer refused");
	}
}

/** The handout a handover's issue joins, and the line's index on it (#2174). */
type HandoutSlot = { id: string | null; position: number };

/**
 * Refusals of an issue that concern the employee or the whole handout rather than
 * the line's equipment: the date, the employee and their employment, departure
 * context, scope over the employee and the policy. A handout reports them without
 * a line index. Marked by identity, so single commands return them unchanged.
 */
const handoutRefusals = new WeakSet<object>();
function concernsHandout<const Refusal extends { ok: false }>(refusal: Refusal): Refusal {
	handoutRefusals.add(refusal);
	return refusal;
}

/**
 * One equipment handout (#2174, spec #2165): every line is issued through the same
 * handover path as its single issue command, under this command's locks, onto one
 * handout. The first refused line rolls everything back and is named by its index.
 */
async function issueEquipmentHandout(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	change: Extract<EquipmentChange, { kind: "issue_handout" }>,
	target: HandoverTarget,
	today: Temporal.PlainDate,
	now: Temporal.Instant,
): Promise<EquipmentHandoutOutcome> {
	const items = new Set<string>();
	for (const [lineIndex, line] of change.lines.entries()) {
		if (line.kind !== "individual") continue;
		// UUIDs compare without regard to letter case, as PostgreSQL does.
		const itemId = line.itemId.toLowerCase();
		if (items.has(itemId)) return { ok: false, reason: "duplicate_item", lineIndex };
		items.add(itemId);
	}
	const slot: HandoutSlot = { id: null, position: 0 };
	// A type's first issue marks it used, which advances its revision; later lines of
	// the same type were read from the same state as the first.
	const typeRevisions = new Map<string, number>();
	const assignments: EquipmentHandoutIssued["assignments"] = [];
	for (const [lineIndex, line] of change.lines.entries()) {
		slot.position = lineIndex;
		const terms = {
			requestId: change.requestId,
			employeeId: change.employeeId,
			actualDate: change.handoutDate,
			condition: line.condition,
			notes: line.notes,
			returnRequired: line.returnRequired,
			explicitDeadline: line.explicitDeadline,
		};
		let expectedRevision =
			line.kind === "individual"
				? line.expectedRevision
				: line.kind === "quantity"
					? line.expectedTypeRevision
					: 0;
		if (line.kind === "quantity") {
			const typeKey = line.typeId.toLowerCase();
			const expected = typeRevisions.get(typeKey);
			if (expected === undefined) typeRevisions.set(typeKey, line.expectedTypeRevision);
			else if (expected !== line.expectedTypeRevision)
				throw new TransferRefusal({ ok: false, reason: "stale_revision", lineIndex });
			else {
				const [type] = await tx
					.select({ revision: equipmentType.revision })
					.from(equipmentType)
					.where(
						and(
							eq(equipmentType.organizationId, actor.organizationId),
							eq(equipmentType.id, line.typeId),
						),
					);
				expectedRevision = type?.revision ?? expectedRevision;
			}
		}
		let issued: EquipmentOutcome;
		try {
			issued = await performHandover(
				tx,
				actor,
				line.kind === "individual"
					? {
							...terms,
							kind: "issue_individual",
							itemId: line.itemId,
							expectedRevision,
							accessories: line.accessories,
						}
					: line.kind === "new_individual"
						? {
								...terms,
								kind: "register_and_issue_individual",
								expectedRevision: 0 as const,
								typeId: line.typeId,
								...(line.identifierMode !== undefined
									? { identifierMode: line.identifierMode }
									: {}),
								...(line.identifier !== undefined ? { identifier: line.identifier } : {}),
								...(line.serialNumber !== undefined
									? { serialNumber: line.serialNumber }
									: {}),
								...(line.usableUntilDate !== undefined
									? { usableUntilDate: line.usableUntilDate }
									: {}),
								accessories: line.accessories,
							}
						: {
								...terms,
								kind: "issue_quantity",
								typeId: line.typeId,
								quantity: line.quantity,
								expectedRevision,
							},
				target,
				today,
				now,
				slot,
			);
		} catch (error) {
			if (error instanceof TransferRefusal)
				throw new TransferRefusal({ ...error.outcome, lineIndex });
			throw error;
		}
		if (!issued.ok)
			throw new TransferRefusal(handoutRefusals.has(issued) ? issued : { ...issued, lineIndex });
		assignments.push({ lineIndex, assignmentId: issued.id, revision: issued.revision });
	}
	if (!slot.id) throw new Error("Missing equipment handout");
	await tx
		.update(equipmentHandout)
		.set({ lineCount: change.lines.length })
		.where(
			and(
				eq(equipmentHandout.organizationId, actor.organizationId),
				eq(equipmentHandout.id, slot.id),
			),
		);
	return { ok: true, handoutId: slot.id, assignments };
}

/** No second public writer: both legs use the normal rules under one lock/replay boundary. */
async function transferEquipment(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	change: Extract<EquipmentChange, { kind: "transfer_equipment" }>,
	target: HandoverTarget,
	today: Temporal.PlainDate,
	now: Temporal.Instant,
): Promise<EquipmentOutcome> {
	if (
		Temporal.PlainDate.compare(
			parsePlainDate(change.issue.actualDate),
			parsePlainDate(change.receipt.actualDate),
		) < 0
	)
		return { ok: false, reason: "conflicting_history" };
	const [source] = await tx
		.select()
		.from(equipmentAssignment)
		.where(assignmentScope(actor.organizationId, change.assignmentId));
	if (!source) return { ok: false, reason: "not_found" };
	if (source.employeeId === change.employeeId)
		return { ok: false, reason: "invalid_input" };
	if (source.itemId && change.quantity !== 1)
		return { ok: false, reason: "excess_quantity" };
	const [item] = source.itemId
		? await tx
				.select()
				.from(equipmentItem)
				.where(scoped(actor.organizationId, source.itemId))
		: [];
	const [type] = await tx
		.select()
		.from(equipmentType)
		.where(
			and(
				eq(equipmentType.organizationId, actor.organizationId),
				eq(equipmentType.id, source.typeId),
			),
		);
	if (!type || (source.itemId && !item))
		return { ok: false, reason: "not_found" };
	if ((item?.revision ?? type.revision) !== change.expectedIssuanceRevision)
		return { ok: false, reason: "stale_revision" };
	if (item && isPastUsableUntil(item.usableUntilDate, today))
		return { ok: false, reason: "item_past_usable_until" };
	const priorReceipts = await tx
		.select({ id: equipmentHandover.id })
		.from(equipmentHandover)
		.where(
			and(
				eq(equipmentHandover.organizationId, actor.organizationId),
				eq(equipmentHandover.assignmentId, source.id),
				eq(equipmentHandover.kind, "receipt"),
			),
		);
	// Accessories go with individually identified items only (ADR 0016).
	const { accessories: handedBack, ...receiptEvidence } = change.receipt;
	const { accessories: passedOn, ...issueEvidence } = change.issue;
	if (!source.itemId && (handedBack || passedOn)) return { ok: false, reason: "invalid_input" };
	const receipt = await performHandover(
		tx,
		actor,
		{
			...receiptEvidence,
			requestId: change.requestId,
			expectedRevision: change.expectedRevision,
			assignmentId: source.id,
			...(source.itemId
				? { kind: "receive_individual", accessories: handedBack }
				: { kind: "receive_quantity", quantity: change.quantity }),
		},
		target,
		today,
		now,
	);
	if (!receipt.ok) throw new TransferRefusal(receipt);
	const common = {
		...issueEvidence,
		requestId: change.requestId,
		employeeId: change.employeeId,
	};
	const issued = await performHandover(
		tx,
		actor,
		item
			? {
					...common,
					kind: "issue_individual",
					itemId: item.id,
					expectedRevision: item.revision + 1,
				}
			: {
					...common,
					kind: "issue_quantity",
					typeId: type.id,
					quantity: change.quantity,
					expectedRevision: type.revision,
				},
		target,
		today,
		now,
	);
	if (!issued.ok) throw new TransferRefusal(issued);
	const [issuedEvidence] = await tx
		.select()
		.from(equipmentHandover)
		.where(
			and(
				eq(equipmentHandover.organizationId, actor.organizationId),
				eq(equipmentHandover.assignmentId, issued.id),
				eq(equipmentHandover.kind, "issue"),
			),
		);
	const sourceEvidence = await tx
		.select()
		.from(equipmentHandover)
		.where(
			and(
				eq(equipmentHandover.organizationId, actor.organizationId),
				eq(equipmentHandover.assignmentId, source.id),
				eq(equipmentHandover.kind, "receipt"),
			),
		)
		.orderBy(desc(equipmentHandover.recordedAt), desc(equipmentHandover.id));
	// The receipt just written has the transaction timestamp. Obtain its identity
	// from this command rather than inferring linkage from equal handover dates.
	const priorReceiptIds = new Set(priorReceipts.map((h) => h.id));
	const transferReceipt = sourceEvidence.find(
		(h) => !priorReceiptIds.has(h.id),
	);
	if (!issuedEvidence || !transferReceipt)
		throw new Error("Missing transfer evidence");
	await tx.insert(equipmentTransfer).values({
		organizationId: actor.organizationId,
		receiptId: transferReceipt.id,
		issueId: issuedEvidence.id,
	});
	// The new holder starts with what was handed back, or less (#2173).
	const accessories = passedOnAccessories(
		await handedBackAccessories(tx, actor.organizationId, transferReceipt.id),
		passedOn,
	);
	if (!accessories.ok) throw new TransferRefusal(accessories);
	await recordIssuedAccessories(tx, actor.organizationId, issued.id, accessories.lines);
	return issued;
}

/**
 * Transaction primitive shared by ordinary handovers, both transfer legs and every
 * handout line. An issue opens its own one-line handout unless `handout` names the
 * handout it joins; the first line of a handout opens it there.
 */
async function performHandover(
	tx: EquipmentTransaction,
	actor: EquipmentActor,
	change: HandoverChange,
	target: HandoverTarget,
	today: Temporal.PlainDate,
	now: Temporal.Instant,
	handout?: HandoutSlot,
): Promise<EquipmentOutcome> {
	const historical =
		change.kind === "record_historical_individual" ||
		change.kind === "record_historical_quantity" ||
		change.kind === "register_historical_individual";
	const individual =
		change.kind === "issue_individual" ||
		change.kind === "record_historical_individual";
	const quantityIssue =
		change.kind === "issue_quantity" ||
		change.kind === "record_historical_quantity";
	const registration =
		change.kind === "register_and_issue_individual" ||
		change.kind === "register_historical_individual";
	const actualDate =
		change.actualDate === null ? null : parsePlainDate(change.actualDate);
	if (actualDate && Temporal.PlainDate.compare(actualDate, today) > 0)
		return concernsHandout({ ok: false, reason: "future_date" });
	const recordedAt = dateFromInstant(now);
	let result: { id: string; revision: number };
	if (individual || quantityIssue || registration) {
		if (!change.returnRequired && change.explicitDeadline)
			return { ok: false, reason: "invalid_input" };
		if (
			change.explicitDeadline &&
			actualDate &&
			Temporal.PlainDate.compare(
				parsePlainDate(change.explicitDeadline),
				actualDate,
			) < 0
		)
			return { ok: false, reason: "conflicting_history" };
		const [current] = await tx
			.select({
				userId: employee.userId,
				current: employeeHasOrganizationAccess(now),
				deactivatedAt: employee.deactivatedAt,
			})
			.from(employee)
			.where(
				and(
					eq(employee.organizationId, actor.organizationId),
					eq(employee.id, change.employeeId),
				),
			);
		if (!current || !target || current.userId !== target.userId)
			return concernsHandout({ ok: false, reason: "not_found" });
		const employeeAccess = await resolveEmployeeOrganizationAccess(tx, {
			organizationId: actor.organizationId,
			userId: current.userId,
			now,
		});
		if (!historical && (!current.current || !employeeAccess.allowed))
			return concernsHandout({ ok: false, reason: "employee_not_current" });
		const periods = await tx
			.select()
			.from(employeeEmploymentPeriod)
			.where(
				and(
					eq(employeeEmploymentPeriod.organizationId, actor.organizationId),
					eq(employeeEmploymentPeriod.employeeId, change.employeeId),
				),
			);
		const { timezone } = await organizationCalendar(tx, actor.organizationId);
		const dayStart = actualDate?.toZonedDateTime(timezone).toInstant();
		const dayEnd = actualDate
			?.add({ days: 1 })
			.toZonedDateTime(timezone)
			.toInstant();
		const candidates = historical
			? periods.filter(
					(period) =>
						(!change.employmentPeriodId ||
							period.id === change.employmentPeriodId) &&
						(!dayStart ||
							!dayEnd ||
							((!period.startedAt ||
								Temporal.Instant.compare(
									instantFromDate(period.startedAt),
									dayEnd,
								) < 0) &&
								(!period.endedAt ||
									Temporal.Instant.compare(
										dayStart,
										instantFromDate(period.endedAt),
									) < 0))),
				)
			: periods.filter((period) => period.status === "open");
		// Unknown dates never silently attach old equipment to a later rehire period.
		if (
			historical &&
			(candidates.length > 1 ||
				(periods.length > 0 && candidates.length === 0) ||
				(change.employmentPeriodId && candidates.length === 0))
		)
			return concernsHandout({ ok: false, reason: "conflicting_history" });
		const period = candidates[0];
		let [item] = individual
			? await tx
					.select()
					.from(equipmentItem)
					.where(scoped(actor.organizationId, change.itemId))
			: [];
		if (individual) {
			if (!item) return { ok: false, reason: "not_found" };
			if (item.revision !== change.expectedRevision)
				return { ok: false, reason: "stale_revision" };
			if (item.archivedAt || item.inCustody || item.status !== "available")
				return { ok: false, reason: "item_unavailable" };
			if (!historical && isPastUsableUntil(item.usableUntilDate, today))
				return { ok: false, reason: "item_past_usable_until" };
			if (
				historical &&
				item.usableUntilDate &&
				actualDate &&
				Temporal.PlainDate.compare(
					actualDate,
					parsePlainDate(item.usableUntilDate),
				) > 0
			)
				return { ok: false, reason: "conflicting_history" };
			if (
				item.lastHandoverDate &&
				(!actualDate ||
					Temporal.PlainDate.compare(
						actualDate,
						parsePlainDate(item.lastHandoverDate),
					) < 0)
			)
				return { ok: false, reason: "conflicting_history" };
		}
		const typeId = quantityIssue || registration ? change.typeId : item?.typeId;
		if (!typeId) return { ok: false, reason: "not_found" };
		const [type] = await tx
			.select()
			.from(equipmentType)
			.where(
				and(
					eq(equipmentType.organizationId, actor.organizationId),
					eq(equipmentType.id, typeId),
				),
			);
		if (!type) return { ok: false, reason: "not_found" };
		if (quantityIssue && type.revision !== change.expectedRevision)
			return { ok: false, reason: "stale_revision" };
		if (type.trackingMode !== (quantityIssue ? "quantity" : "individual"))
			return {
				ok: false,
				reason: quantityIssue ? "quantity_required" : "individual_required",
			};
		if (registration) {
			if (
				!historical &&
				change.usableUntilDate &&
				isPastUsableUntil(change.usableUntilDate, today)
			)
				return { ok: false, reason: "usable_until_in_past" };
			if (
				historical &&
				change.usableUntilDate &&
				actualDate &&
				Temporal.PlainDate.compare(
					actualDate,
					parsePlainDate(change.usableUntilDate),
				) > 0
			)
				return { ok: false, reason: "conflicting_history" };
		}
		if (registration && change.identifierMode !== "generate") {
			const [duplicate] = await tx
				.select({ id: equipmentItem.id })
				.from(equipmentItem)
				.where(
					and(
						eq(equipmentItem.organizationId, actor.organizationId),
						sql`${equipmentItem.identifierKey} = lower(regexp_replace(${change.identifier}, '^[[:space:]]+|[[:space:]]+$', '', 'g'))`,
					),
				);
			if (duplicate) return { ok: false, reason: "identifier_taken" };
		}
		const quantity = quantityIssue ? change.quantity : 1;
		const contexts = await readEquipmentEndingContexts(
			tx,
			actor.organizationId,
			change.employeeId,
			period,
			timezone,
			!period ? current.deactivatedAt : null,
		);
		const eligible = contexts.filter(
			(context) =>
				(!historical ||
					!change.endingContext ||
					context.id === change.endingContext) &&
				(!actualDate ||
					((!context.startedOn ||
						Temporal.PlainDate.compare(actualDate, context.startedOn) >= 0) &&
						(!context.endedOn ||
							Temporal.PlainDate.compare(actualDate, context.endedOn) <= 0))),
		);
		const ending = historical
			? eligible.length === 1
				? eligible[0]
				: null
			: eligible.find((c) => !c.deactivationId);
		if (!ending) return concernsHandout({ ok: false, reason: "conflicting_history" });
		if (
			!(await equipmentCoversContext(
				tx,
				actor.organizationId,
				await equipmentAccess(tx, actor),
				ending,
			))
		)
			return concernsHandout({ ok: false, reason: "forbidden" });
		// Accessories go out with individually identified items only, from the item's list (ADR 0016).
		const handedOver =
			change.kind === "issue_individual" || change.kind === "register_and_issue_individual"
				? change.accessories
				: undefined;
		if (item && handedOver && !resolveIssuedAccessories(item.accessories, handedOver).ok)
			return { ok: false, reason: "accessory_mismatch" };
		const prepared = await prepareEquipmentTypeForIssuance(tx, {
			organizationId: actor.organizationId,
			typeId,
		});
		if (!prepared.ok) return prepared.reason === "policy_required" ? concernsHandout(prepared) : prepared;
		const accessories = resolveIssuedAccessories(
			item ? item.accessories : registration ? prepared.accessoryDefaults : [],
			handedOver,
		);
		// Preparing the type may already have written; roll back rather than return.
		if (!accessories.ok) throw new TransferRefusal(accessories);
		if (registration) {
			const identifier =
				change.identifierMode === "generate"
					? (
							await allocateEquipmentIdentifiers(tx, {
								organizationId: actor.organizationId,
								prefix: resolveEquipmentIdentifierPrefix(prepared.identifierPrefix),
								count: 1,
								now: recordedAt,
							})
						)[0]
					: change.identifier!;
			[item] = await tx
				.insert(equipmentItem)
				.values({
					organizationId: actor.organizationId,
					typeId,
					identifier,
					serialNumber: change.serialNumber || null,
					usableUntilDate: change.usableUntilDate ?? null,
					accessories: prepared.accessoryDefaults,
					createdBy: actor.userId,
					updatedBy: actor.userId,
					createdAt: recordedAt,
					updatedAt: recordedAt,
				})
				.returning();
		}
		// Every issue, a single one included, is one handout: one employee, one date (#2168).
		const handoutId =
			handout?.id ??
			(
				await tx
					.insert(equipmentHandout)
					.values({
						organizationId: actor.organizationId,
						employeeId: change.employeeId,
						employmentPeriodId: period?.id ?? null,
						handoutDate: change.actualDate,
						issuedBy: actor.userId,
						createdAt: recordedAt,
					})
					.returning({ id: equipmentHandout.id })
			)[0].id;
		if (handout) handout.id = handoutId;
		const [assignment] = await tx
			.insert(equipmentAssignment)
			.values({
				organizationId: actor.organizationId,
				handoutId,
				handoutLine: {
					...(handout ? { position: handout.position } : {}),
					typeName: type.name,
					identifier: item?.identifier ?? null,
					serialNumber: item?.serialNumber ?? null,
					...(item ? { usableUntilDate: item.usableUntilDate ?? null } : {}),
					returnRequired: change.returnRequired,
					explicitDeadline: change.explicitDeadline ?? null,
					departureDeadline: change.returnRequired ? (ending?.deadline ?? null) : null,
				},
				itemId: item?.id ?? null,
				typeId,
				quantity,
				employeeId: change.employeeId,
				employmentPeriodId: period?.id ?? null,
				returnRequired: change.returnRequired,
				explicitDeadline: change.explicitDeadline ?? null,
				departureDeadline: change.returnRequired
					? (ending?.deadline ?? null)
					: null,
				deactivationId: ending?.deactivationId ?? null,
				departureId: ending.departureId,
			})
			.returning();
		await tx.insert(equipmentHandover).values({
			organizationId: actor.organizationId,
			assignmentId: assignment.id,
			kind: "issue",
			quantity,
			actualDate: change.actualDate,
			historical,
			condition: change.condition,
			notes: change.notes || null,
			actorId: actor.userId,
			recordedAt,
		});
		await recordIssuedAccessories(tx, actor.organizationId, assignment.id, accessories.lines);
		if (item)
			await tx
				.update(equipmentItem)
				.set({
					inCustody: true,
					lastHandoverDate: change.actualDate,
					revision: item.revision + 1,
					updatedBy: actor.userId,
					updatedAt: recordedAt,
				})
				.where(scoped(actor.organizationId, item.id));
		result = assignment;
	} else {
		const [assignment] = await tx
			.select()
			.from(equipmentAssignment)
			.where(assignmentScope(actor.organizationId, change.assignmentId));
		if (!assignment) return { ok: false, reason: "not_found" };
		// Quantity equipment has no accessories (ADR 0016).
		if (change.kind === "receive_exception" && change.accessories && !assignment.itemId)
			return { ok: false, reason: "invalid_input" };
		if (
			change.kind !== "receive_exception" &&
			(change.kind === "receive_individual") !== (assignment.itemId !== null)
		)
			return {
				ok: false,
				reason: assignment.itemId ? "individual_required" : "quantity_required",
			};
		const [holder] = await tx
			.select({ userId: employee.userId })
			.from(employee)
			.where(
				and(
					eq(employee.organizationId, actor.organizationId),
					eq(
						employee.id,
						assignment.employeeId ?? "00000000-0000-0000-0000-000000000000",
					),
				),
			);
		if (holder?.userId === actor.userId)
			return { ok: false, reason: "self_receipt" };
		if (assignment.revision !== change.expectedRevision)
			return { ok: false, reason: "stale_revision" };
		const settlement = assignmentSettlement(assignment);
		if (isFullyReceived(settlement))
			return { ok: false, reason: "already_received" };
		// Routing sends a receive_exception without an item decision to the accessory path.
		const quantity = change.kind === "receive_individual" ? 1 : (change.quantity ?? 0);
		const exceptionId = change.kind === "receive_exception" ? change.exceptionId : undefined;
		const [originalException] = exceptionId
			? await tx
					.select()
					.from(equipmentException)
					.where(
						and(
							eq(equipmentException.organizationId, actor.organizationId),
							eq(equipmentException.assignmentId, assignment.id),
							eq(equipmentException.id, exceptionId),
						),
					)
			: [];
		const exception = originalException
			? effectiveException(originalException)
			: undefined;
		if (change.kind === "receive_exception" && !exception)
			return { ok: false, reason: "not_found" };
		const settled = applyReceipt(
			settlement,
			quantity,
			exception && exceptionRecovery(exception),
		);
		if (!settled.ok) return settled;
		if (exception) {
			const { timezone } = await organizationCalendar(tx, actor.organizationId);
			if (
				Temporal.PlainDate.compare(
					parsePlainDate(change.actualDate),
					instantFromDate(exception.recordedAt)
						.toZonedDateTimeISO(timezone)
						.toPlainDate(),
				) < 0
			)
				return { ok: false, reason: "conflicting_history" };
		}
		const [originalIssue] = await tx
			.select()
			.from(equipmentHandover)
			.where(
				and(
					eq(equipmentHandover.organizationId, actor.organizationId),
					eq(equipmentHandover.assignmentId, assignment.id),
					eq(equipmentHandover.kind, "issue"),
				),
			);
		const issue = originalIssue ? effectiveHandover(originalIssue) : undefined;
		if (
			!issue ||
			(issue.actualDate !== null &&
				Temporal.PlainDate.compare(
					parsePlainDate(change.actualDate),
					parsePlainDate(issue.actualDate),
				) < 0)
		)
			return { ok: false, reason: "conflicting_history" };
		const [item] = assignment.itemId
			? await tx
					.select()
					.from(equipmentItem)
					.where(scoped(actor.organizationId, assignment.itemId))
			: [];
		if (assignment.itemId && !item?.inCustody)
			return { ok: false, reason: "item_unavailable" };
		// Accessories received with the item; any not named stay owed (ADR 0016). A recovery
		// of the item may bring accessories recovered against their own decisions (#2171).
		const accessories =
			change.kind === "receive_exception"
				? await prepareAccessoryRecovery(
						tx,
						actor.organizationId,
						assignment,
						change.accessories ?? [],
						parsePlainDate(change.actualDate),
						(await organizationCalendar(tx, actor.organizationId)).timezone,
					)
				: await prepareAccessoryReceipt(
						tx,
						actor.organizationId,
						assignment,
						change.kind === "receive_individual" ? (change.accessories ?? []) : [],
					);
		if (!accessories.ok) return accessories;
		const [receipt] = await tx
			.insert(equipmentHandover)
			.values({
				organizationId: actor.organizationId,
				assignmentId: assignment.id,
				kind: "receipt",
				exceptionId: exception?.id ?? null,
				quantity,
				actualDate: change.actualDate,
				condition: change.condition,
				notes: change.notes || null,
				actorId: actor.userId,
				recordedAt,
			})
			.returning({ id: equipmentHandover.id });
		await recordAccessoryReceipt(tx, actor.organizationId, assignment.id, accessories, {
			handoverId: receipt.id,
			actualDate: change.actualDate,
			condition: change.condition,
			notes: change.notes || null,
			actorId: actor.userId,
			recordedAt: now,
		});
		if (exception && settled.recovery)
			await tx
				.update(equipmentException)
				.set({ receivedQuantity: settled.recovery.recovered })
				.where(
					and(
						eq(equipmentException.organizationId, actor.organizationId),
						eq(equipmentException.id, exception.id),
					),
				);
		const [updated] = await tx
			.update(equipmentAssignment)
			.set({
				...settlementColumns(settled.settlement),
				revision: assignment.revision + 1,
			})
			.where(assignmentScope(actor.organizationId, assignment.id))
			.returning();
		if (item)
			await tx
				.update(equipmentItem)
				.set({
					inCustody: false,
					lastHandoverDate: change.actualDate,
					status:
						change.condition === "damaged" && item.status !== "retired"
							? "unavailable"
							: item.status,
					revision: item.revision + 1,
					updatedBy: actor.userId,
					updatedAt: recordedAt,
				})
				.where(scoped(actor.organizationId, item.id));
		result = updated;
	}
	const outcome = {
		ok: true,
		id: result.id,
		revision: result.revision,
	} as const;
	return outcome;
}

/**
 * Transfer links touching these handovers, grouped by assignment. A receipt that
 * started a transfer is `out`, an issue a transfer created is `in`; the counterpart
 * is named only while its holder is in the reader's employee scope.
 */
async function readTransferLinks(
	tx: EquipmentTransaction,
	organizationId: string,
	handovers: { id: string; assignmentId: string; kind: string }[],
	employees: Map<string, { name: string }>,
) {
	const grouped = new Map<
		string,
		NonNullable<EquipmentAssignmentView["transfers"]>
	>();
	const receipts = handovers.filter((h) => h.kind === "receipt");
	const issues = handovers.filter((h) => h.kind === "issue");
	if (!receipts.length && !issues.length) return grouped;
	const links = await tx
		.select()
		.from(equipmentTransfer)
		.where(
			and(
				eq(equipmentTransfer.organizationId, organizationId),
				or(
					receipts.length
						? inArray(
								equipmentTransfer.receiptId,
								receipts.map((h) => h.id),
							)
						: sql`false`,
					issues.length
						? inArray(
								equipmentTransfer.issueId,
								issues.map((h) => h.id),
							)
						: sql`false`,
				),
			),
		);
	if (!links.length) return grouped;
	const peers = await tx
		.select({
			id: equipmentHandover.id,
			employeeId: equipmentAssignment.employeeId,
		})
		.from(equipmentHandover)
		.innerJoin(
			equipmentAssignment,
			and(
				eq(equipmentAssignment.id, equipmentHandover.assignmentId),
				eq(
					equipmentAssignment.organizationId,
					equipmentHandover.organizationId,
				),
			),
		)
		.where(
			and(
				eq(equipmentHandover.organizationId, organizationId),
				inArray(
					equipmentHandover.id,
					links.flatMap((link) => [link.receiptId, link.issueId]),
				),
			),
		);
	const holderOf = new Map(peers.map((peer) => [peer.id, peer.employeeId]));
	const counterpart = (handoverId: string) =>
		employees.get(holderOf.get(handoverId) ?? "")?.name ?? null;
	const byId = new Map(handovers.map((h) => [h.id, h]));
	for (const link of links) {
		for (const [own, other, direction] of [
			[link.receiptId, link.issueId, "out"],
			[link.issueId, link.receiptId, "in"],
		] as const) {
			const handover = byId.get(own);
			if (!handover) continue;
			const list = grouped.get(handover.assignmentId) ?? [];
			list.push({
				direction,
				handoverId: own,
				counterpartName: counterpart(other),
			});
			grouped.set(handover.assignmentId, list);
		}
	}
	return grouped;
}

const unreadable = () =>
	new AuthorizationError({
		message: "You cannot read these equipment records.",
		resource: "equipment",
		action: "read",
	});

/** The reader holds the item but has no authority over it: their own assignment is the answer. */
class HeldByReader extends Error {
	constructor(readonly assignmentId: string) {
		super("The reader holds this item.");
	}
}

/**
 * One item's page (#2103). Its availability authority decides; the current
 * holder without it is pointed to their assignment. Another organization's, an
 * out-of-scope or a missing item, and equipment switched off, are unauthorized.
 */
export async function readEquipmentItem(
	db: typeof database,
	actor: EquipmentActor,
	itemId: string,
): Promise<EquipmentItemRead> {
	try {
		const view = await readEquipment(db, actor, { kind: "item", itemId });
		const [item] = view.readinessItems;
		if (!item) throw unreadable();
		const typeOptions =
			item.typeFixed || item.archived
				? []
				: await db
						.select({ id: equipmentType.id, name: equipmentType.name })
						.from(equipmentType)
						.where(
							and(
								eq(equipmentType.organizationId, actor.organizationId),
								eq(equipmentType.trackingMode, "individual"),
								sql`${equipmentType.archivedAt} is null`,
							),
						)
						.orderBy(asc(equipmentType.name), asc(equipmentType.id));
		return { kind: "item", item, view, typeOptions };
	} catch (error) {
		if (error instanceof HeldByReader)
			return { kind: "holder", assignmentId: error.assignmentId };
		throw error;
	}
}

/**
 * Staff overview, scoped employee history, self history, one assignment and one
 * item share one permission/read model. An assignment or item outside the
 * organization or the reader's scope reads as unauthorized, never as an empty view.
 */
export async function readEquipment(
	db: typeof database,
	actor: EquipmentActor,
	scope:
		| { kind: "overview"; filters: EquipmentFilters }
		| { kind: "employee"; employeeId: string }
		| { kind: "assignment"; assignmentId: string }
		| { kind: "item"; itemId: string }
		| { kind: "personal" },
): Promise<EquipmentView> {
	return db.transaction(async (tx) => {
		await lockEquipmentContext(tx, actor);
		const access = await equipmentAccess(tx, actor);
		const [target] =
			scope.kind === "assignment"
				? await tx
						.select({ employeeId: equipmentAssignment.employeeId })
						.from(equipmentAssignment)
						.where(assignmentScope(actor.organizationId, scope.assignmentId))
				: [];
		if (scope.kind === "assignment" && !target?.employeeId) throw unreadable();
		const employeeId =
			scope.kind === "personal"
				? access.employeeId
				: scope.kind === "employee"
					? scope.employeeId
					: scope.kind === "assignment"
						? (target?.employeeId ?? undefined)
						: undefined;
		const itemId = scope.kind === "item" ? scope.itemId : undefined;
		const coversSubject =
			scope.kind === "assignment"
				? access.canManage &&
					(await equipmentCoversAssignment(
						tx,
						actor,
						access,
						scope.assignmentId,
					))
				: itemId
					? access.canManage &&
						(await equipmentCoversItem(tx, actor, access, itemId))
					: employeeId
						? access.canManage &&
							(await equipmentCoversEmployee(tx, actor, access, employeeId))
						: false;
		if (itemId && !coversSubject) {
			const [holding] = access.employeeId
				? await tx
						.select({ id: equipmentAssignment.id })
						.from(equipmentAssignment)
						.where(
							and(
								eq(equipmentAssignment.organizationId, actor.organizationId),
								eq(equipmentAssignment.itemId, itemId),
								eq(equipmentAssignment.employeeId, access.employeeId),
								eq(equipmentAssignment.received, false),
							),
						)
				: [];
			throw holding ? new HeldByReader(holding.id) : unreadable();
		}
		if (
			(scope.kind === "overview" && !access.canManage) ||
			(scope.kind === "assignment" &&
				!coversSubject &&
				employeeId !== access.employeeId) ||
			(scope.kind === "employee" &&
				!access.canAdminister &&
				!coversSubject &&
				employeeId !== access.employeeId) ||
			(scope.kind === "overview" &&
				!access.canAdminister &&
				scope.filters.holderId &&
				!(await equipmentCoversEmployee(
					tx,
					actor,
					access,
					scope.filters.holderId,
				)))
		)
			throw new AuthorizationError({
				message: "You cannot read these equipment records.",
				resource: "equipment",
				action: "read",
			});
		const calendar = await organizationCalendar(tx, actor.organizationId);
		const { timezone, today, policyConfigured } = calendar;
		const staffView =
			scope.kind !== "personal" &&
			(scope.kind === "overview" ? access.canManage : coversSubject);
		// One assignment's page offers no issuance and no item availability.
		const detail = scope.kind === "assignment";
		// One item's page offers that item alone: no other issuance, no historical entry.
		const lists = !detail && !itemId;
		const employees = await tx
			.select({
				...equipmentPickerColumns,
				id: employee.id,
				firstName: user.firstName,
				lastName: user.lastName,
				name: user.name,
				current: employeeHasOrganizationAccess(calendar.now),
				currentScope: equipmentSubjectScope(access, calendar.now, false),
				deactivatedAt: employee.deactivatedAt,
				locale: userSettings.locale,
			})
			.from(employee)
			.innerJoin(user, eq(user.id, employee.userId))
			.leftJoin(userSettings, eq(userSettings.userId, employee.userId))
			.leftJoin(team, equipmentPickerTeamJoin)
			.where(
				and(
					eq(employee.organizationId, actor.organizationId),
					staffView
						? equipmentSubjectScope(access)
						: eq(
								employee.id,
								employeeId ?? "00000000-0000-0000-0000-000000000000",
							),
				),
			)
			.orderBy(asc(user.name), asc(employee.id));
		// The language a handout PDF is preselected in: the employee's own UI language.
		const handoutLanguageOf = new Map(
			employees.map((e) => [e.id, equipmentHandoutPdfLanguage(e.locale)]),
		);
		const employeeMap = new Map(
			employees.map((e) => [
				e.id,
				{
					...equipmentPickerPerson({ ...e, name: buildAuthUserDisplayName(e) }),
					former: !e.current,
					canIssue: staffView && e.current && e.currentScope,
				},
			]),
		);
		const rows =
			employeeId === null
				? []
				: await tx
						.select({
							assignment: equipmentAssignment,
							item: equipmentItem,
							type: equipmentType,
						})
						.from(equipmentAssignment)
						.leftJoin(
							equipmentItem,
							and(
								eq(equipmentItem.id, equipmentAssignment.itemId),
								eq(
									equipmentItem.organizationId,
									equipmentAssignment.organizationId,
								),
							),
						)
						.innerJoin(
							equipmentType,
							and(
								eq(equipmentType.id, equipmentAssignment.typeId),
								eq(
									equipmentType.organizationId,
									equipmentAssignment.organizationId,
								),
							),
						)
						.where(
							and(
								eq(equipmentAssignment.organizationId, actor.organizationId),
								staffView ? equipmentAssignmentScope(access) : undefined,
								inArray(equipmentAssignment.employeeId, [
									...employeeMap.keys(),
								]),
								employeeId
									? eq(equipmentAssignment.employeeId, employeeId)
									: undefined,
								scope.kind === "assignment"
									? eq(equipmentAssignment.id, scope.assignmentId)
									: undefined,
								itemId ? eq(equipmentAssignment.itemId, itemId) : undefined,
							),
						)
						.orderBy(
							asc(equipmentItem.identifier),
							asc(equipmentAssignment.id),
						);
		const handovers = rows.length
			? await tx
					.select({ record: equipmentHandover, actorName: user.name })
					.from(equipmentHandover)
					.leftJoin(user, eq(user.id, equipmentHandover.actorId))
					.where(
						and(
							eq(equipmentHandover.organizationId, actor.organizationId),
							inArray(
								equipmentHandover.assignmentId,
								rows.map((r) => r.assignment.id),
							),
						),
					)
					.orderBy(asc(equipmentHandover.sequence))
			: [];
		const exceptionRows = rows.length
			? await tx
					.select({ record: equipmentException, actorName: user.name })
					.from(equipmentException)
					.leftJoin(user, eq(user.id, equipmentException.actorId))
					.where(
						and(
							eq(equipmentException.organizationId, actor.organizationId),
							inArray(
								equipmentException.assignmentId,
								rows.map((r) => r.assignment.id),
							),
						),
					)
					.orderBy(
						asc(equipmentException.recordedAt),
						asc(equipmentException.id),
					)
			: [];
		const exceptionEvidence = new Map<
			string,
			Omit<EquipmentExceptionView, "canReceive" | "receivableQuantity">[]
		>();
		for (const { record: original, actorName } of exceptionRows) {
			const record = effectiveException(original);
			const list = exceptionEvidence.get(record.assignmentId) ?? [];
			list.push({
				...record,
				receivedQuantity: record.receivedQuantity,
				actorName,
				recordedAt: instantFromDate(record.recordedAt).toString(),
			});
			exceptionEvidence.set(record.assignmentId, list);
		}
		const evidence = new Map<string, EquipmentHandoverView[]>();
		for (const { record: original, actorName } of handovers) {
			const record = effectiveHandover(original);
			const key = `${record.assignmentId}:${record.kind}`;
			const records = evidence.get(key) ?? [];
			records.push({
				id: record.id,
				exceptionId: record.exceptionId,
				quantity: record.quantity,
				actualDate: record.actualDate,
				historical: record.historical,
				condition: record.condition,
				notes: record.notes,
				actorId: record.actorId,
				actorName,
				recordedAt: instantFromDate(record.recordedAt).toString(),
			});
			evidence.set(key, records);
		}
		for (const records of evidence.values()) {
			records.sort((a, b) => {
				const dayOrder =
					a.actualDate === null
						? b.actualDate === null
							? 0
							: -1
						: b.actualDate === null
							? 1
							: Temporal.PlainDate.compare(
									parsePlainDate(a.actualDate),
									parsePlainDate(b.actualDate),
								);
				return (
					dayOrder ||
					Temporal.Instant.compare(
						Temporal.Instant.from(a.recordedAt),
						Temporal.Instant.from(b.recordedAt),
					)
				);
			});
		}
		const correctionRows = rows.length
			? await tx
					.select({ record: equipmentCorrection, actorName: user.name })
					.from(equipmentCorrection)
					.leftJoin(user, eq(user.id, equipmentCorrection.actorId))
					.where(
						and(
							eq(equipmentCorrection.organizationId, actor.organizationId),
							inArray(
								equipmentCorrection.assignmentId,
								rows.map((r) => r.assignment.id),
							),
						),
					)
					.orderBy(asc(equipmentCorrection.expectedRevision))
			: [];
		const holdRows = rows.length
			? await tx
					.select({ record: equipmentCaseHoldEvent, actorName: user.name })
					.from(equipmentCaseHoldEvent)
					.leftJoin(user, eq(user.id, equipmentCaseHoldEvent.actorId))
					.where(
						and(
							eq(equipmentCaseHoldEvent.organizationId, actor.organizationId),
							inArray(
								equipmentCaseHoldEvent.assignmentId,
								rows.map((r) => r.assignment.id),
							),
						),
					)
					.orderBy(asc(equipmentCaseHoldEvent.revision))
			: [];
		const transfers = staffView
			? await readTransferLinks(
					tx,
					actor.organizationId,
					handovers.map(({ record }) => record),
					employeeMap,
				)
			: new Map<string, NonNullable<EquipmentAssignmentView["transfers"]>>();
		const accessoryRecords = await readAssignmentAccessories(
			tx,
			actor.organizationId,
			rows.map((r) => r.assignment),
		);
		const filters = scope.kind === "overview" ? scope.filters : {};
		const assignments: EquipmentAssignmentView[] = [];
		for (const { assignment, item, type } of rows) {
			const holder = employeeMap.get(assignment.employeeId ?? "");
			const issue = evidence.get(`${assignment.id}:issue`)?.[0];
			const receipts = evidence.get(`${assignment.id}:receipt`) ?? [];
			if (!holder || !issue) continue;
			// Exception closure settles the obligation without pretending physical receipt.
			const settlement = assignmentSettlement(assignment);
			const outstandingReturn = outstandingQuantity(settlement);
			// Accessories wait for their item (#2192): the same rule as the receive command.
			const accessoriesReceivable =
				staffView && holder.userId !== actor.userId && itemIsBack(settlement);
			const accessoryLines = accessoryRecords.lines.get(assignment.id) ?? [];
			// Owed accessories keep the assignment outstanding after the item is back (ADR 0016).
			const outstanding = owesReturn(
				settlement,
				accessoryLines.map((line) => line.settlement),
			);
			const receivable = receivableQuantity(settlement);
			const effectiveDeadline = effectiveEquipmentDeadline(
				assignment.explicitDeadline,
				assignment.departureDeadline,
			);
			const overdue =
				outstanding &&
				!!effectiveDeadline &&
				Temporal.PlainDate.compare(parsePlainDate(effectiveDeadline), today) <
					0;
			if (
				(filters.holderId && holder.id !== filters.holderId) ||
				(filters.typeId && type.id !== filters.typeId) ||
				(filters.outstanding !== undefined &&
					filters.outstanding !== outstanding) ||
				(filters.overdue !== undefined && filters.overdue !== overdue) ||
				(filters.former !== undefined && filters.former !== holder.former)
			)
				continue;
			const correctionAllowed =
				staffView &&
				(await canCorrectEquipmentHistory(tx, actor, access, assignment.id));
			const correctionTransfers: NonNullable<
				EquipmentAssignmentView["correctionTransfers"]
			> = [];
			if (
				correctionAllowed &&
				holder.userId !== actor.userId &&
				receipts.length
			) {
				const links = await tx
					.select()
					.from(equipmentTransfer)
					.where(
						and(
							eq(equipmentTransfer.organizationId, actor.organizationId),
							inArray(
								equipmentTransfer.receiptId,
								receipts.map((h) => h.id),
							),
						),
					);
				for (const link of links) {
					const [peer] = await tx
						.select({
							handover: equipmentHandover,
							assignment: equipmentAssignment,
							actorName: user.name,
						})
						.from(equipmentHandover)
						.innerJoin(
							equipmentAssignment,
							and(
								eq(equipmentAssignment.id, equipmentHandover.assignmentId),
								eq(
									equipmentAssignment.organizationId,
									equipmentHandover.organizationId,
								),
							),
						)
						.leftJoin(user, eq(user.id, equipmentHandover.actorId))
						.where(
							and(
								eq(equipmentHandover.organizationId, actor.organizationId),
								eq(equipmentHandover.id, link.issueId),
							),
						);
					if (peer) {
						const h = effectiveHandover(peer.handover);
						const peerAccessories = await readAssignmentAccessories(
							tx,
							actor.organizationId,
							[peer.assignment],
						);
						correctionTransfers.push({
							destinationAssignmentId: peer.assignment.id,
							expectedDestinationRevision: peer.assignment.revision,
							receiptId: link.receiptId,
							accessories: (
								peerAccessories.lines.get(peer.assignment.id) ?? []
							).map((line) => line.view),
							issue: {
								id: h.id,
								exceptionId: h.exceptionId,
								quantity: h.quantity,
								actualDate: h.actualDate,
								condition: h.condition,
								notes: h.notes,
								historical: h.historical,
								actorId: h.actorId,
								actorName: peer.actorName,
								recordedAt: instantFromDate(h.recordedAt).toString(),
							},
						});
					}
				}
			}
			assignments.push({
				retention: equipmentRetentionStatus(
					assignment,
					accessoryLines.map((line) => line.settlement),
					calendar.retentionMonths,
					timezone,
					calendar.now,
				),
				caseHolds: holdRows
					.filter((h) => h.record.assignmentId === assignment.id)
					.map(({ record, actorName }) => ({
						id: record.id,
						kind: record.kind,
						reason: record.reason,
						actorName,
						recordedAt: instantFromDate(record.recordedAt).toString(),
					})),
				correctionTransfers,
				canCorrect: correctionAllowed,
				canCorrectReceipt: correctionAllowed && holder.userId !== actor.userId,
				canCorrectException:
					correctionAllowed &&
					access.canAdminister &&
					holder.userId !== actor.userId,
				corrections: correctionRows
					.filter((c) => c.record.assignmentId === assignment.id)
					.map(({ record, actorName }) => ({
						...record,
						actorName,
						recordedAt: instantFromDate(record.recordedAt).toString(),
					})),
				lostQuantity: settlement.lost,
				waivedQuantity: settlement.waived,
				recoveredQuantity: settlement.recovered,
				exceptions: (exceptionEvidence.get(assignment.id) ?? []).map((e) => {
					const recoverable = recoverableQuantity(exceptionRecovery(e));
					return {
						...e,
						receivableQuantity: recoverable,
						canReceive:
							staffView && holder.userId !== actor.userId && recoverable > 0,
					};
				}),
				accessories: accessoryLines.map((line) => line.view),
				accessoryReceipts: accessoryRecords.receipts.get(assignment.id) ?? [],
				accessoryExceptions: (accessoryRecords.exceptions.get(assignment.id) ?? []).map(
					(decision) => ({
						...decision,
						canReceive: accessoriesReceivable && decision.receivableQuantity > 0,
					}),
				),
				canReceiveAccessories:
					accessoriesReceivable &&
					accessoryLines.some((line) => line.view.receivableQuantity > 0),
				// Closing covers the item or quantity and owed accessories (#2171).
				canCloseException:
					staffView && access.canAdminister && outstanding && holder.userId !== actor.userId,
				id: assignment.id,
				itemId: item?.id ?? null,
				trackingMode: type.trackingMode,
				quantity: assignment.quantity,
				physicallyReceivedQuantity: settlement.received,
				outstandingQuantity: outstandingReturn,
				receivableQuantity: receivable,
				typeId: type.id,
				typeName: type.name,
				identifier: item?.identifier ?? type.name,
				employeeId: holder.id,
				holderName: holder.name,
				holderImage: holder.image,
				serialNumber: item?.serialNumber ?? null,
				usableUntilDate: item?.usableUntilDate ?? null,
				pastUsableUntil: isPastUsableUntil(item?.usableUntilDate, today),
				...(staffView ? { transfers: transfers.get(assignment.id) ?? [] } : {}),
				former: holder.former,
				returnRequired: assignment.returnRequired,
				explicitDeadline: assignment.explicitDeadline,
				departureDeadline: assignment.departureDeadline,
				effectiveDeadline,
				employmentPeriodId: assignment.employmentPeriodId,
				departureId: assignment.departureId,
				deactivationId: assignment.deactivationId,
				handoutId: assignment.handoutId,
				handoutLanguage: handoutLanguageOf.get(holder.id) ?? "en",
				outstanding,
				overdue,
				held: !isFullyReceived(settlement),
				revision: assignment.revision,
				canReceive:
					staffView && receivable > 0 && holder.userId !== actor.userId,
				transfer:
					staffView &&
					policyConfigured &&
					receivable > 0 &&
					holder.userId !== actor.userId &&
					!type.archivedAt &&
					(!item ||
						(!item.archivedAt &&
							item.inCustody &&
							item.status === "available" &&
							!isPastUsableUntil(item.usableUntilDate, today)))
						? {
								expectedIssuanceRevision: item?.revision ?? type.revision,
								defaultReturnRequired: type.defaultReturnRequired,
							}
						: undefined,
				issue,
				receipt: receipts.filter((h) => h.quantity > 0).at(-1) ?? null,
				receipts,
			});
		}
		if (detail && !assignments.length) throw unreadable();
		const types = staffView
			? await tx
					.select({ id: equipmentType.id, name: equipmentType.name })
					.from(equipmentType)
					.where(eq(equipmentType.organizationId, actor.organizationId))
					.orderBy(asc(equipmentType.name))
			: [];
		const unheldItems =
			staffView && policyConfigured && !detail
				? await tx
						.select({
							id: equipmentItem.id,
							identifier: equipmentItem.identifier,
							typeId: equipmentType.id,
							typeName: equipmentType.name,
							defaultReturnRequired: equipmentType.defaultReturnRequired,
							revision: equipmentItem.revision,
							usableUntilDate: equipmentItem.usableUntilDate,
							accessories: equipmentItem.accessories,
						})
						.from(equipmentItem)
						.innerJoin(
							equipmentType,
							and(
								eq(equipmentType.id, equipmentItem.typeId),
								eq(equipmentType.organizationId, equipmentItem.organizationId),
							),
						)
						.where(
							and(
								eq(equipmentItem.organizationId, actor.organizationId),
								itemId ? eq(equipmentItem.id, itemId) : undefined,
								eq(equipmentItem.inCustody, false),
								eq(equipmentItem.status, "available"),
								sql`${equipmentItem.archivedAt} is null`,
								sql`${equipmentType.archivedAt} is null`,
								eq(equipmentType.trackingMode, "individual"),
							),
						)
						.orderBy(asc(equipmentItem.identifier))
				: [];
		const availableItems = unheldItems.filter(
			(item) => !isPastUsableUntil(item.usableUntilDate, today),
		);
		const historicalItems = lists ? unheldItems : undefined;
		const availableQuantityTypes =
			staffView && policyConfigured && lists
				? await tx
						.select({
							id: equipmentType.id,
							name: equipmentType.name,
							defaultReturnRequired: equipmentType.defaultReturnRequired,
							revision: equipmentType.revision,
						})
						.from(equipmentType)
						.where(
							and(
								eq(equipmentType.organizationId, actor.organizationId),
								eq(equipmentType.trackingMode, "quantity"),
								sql`${equipmentType.archivedAt} is null`,
							),
						)
						.orderBy(asc(equipmentType.name), asc(equipmentType.id))
				: [];
		const employmentPeriods =
			staffView && employeeMap.size && lists
				? await tx
						.select()
						.from(employeeEmploymentPeriod)
						.where(
							and(
								eq(
									employeeEmploymentPeriod.organizationId,
									actor.organizationId,
								),
								inArray(employeeEmploymentPeriod.employeeId, [
									...employeeMap.keys(),
								]),
							),
						)
				: [];
		const historicalContexts: Awaited<
			ReturnType<typeof readEquipmentEndingContexts>
		> = [];
		for (const period of employmentPeriods) {
			for (const context of await readEquipmentEndingContexts(
				tx,
				actor.organizationId,
				period.employeeId,
				period,
				timezone,
			)) {
				if (
					await equipmentCoversContext(
						tx,
						actor.organizationId,
						access,
						context,
					)
				)
					historicalContexts.push(context);
			}
		}

		if (staffView && lists)
			for (const person of employees.filter(
				(person) => !employmentPeriods.some((p) => p.employeeId === person.id),
			)) {
				for (const context of await readEquipmentEndingContexts(
					tx,
					actor.organizationId,
					person.id,
					undefined,
					timezone,
					person.deactivatedAt,
				)) {
					if (
						await equipmentCoversContext(
							tx,
							actor.organizationId,
							access,
							context,
						)
					)
						historicalContexts.push(context);
				}
			}

		const rawRegistrationTypes =
			staffView && policyConfigured && lists
				? await tx
						.select({
							id: equipmentType.id,
							name: equipmentType.name,
							defaultReturnRequired: equipmentType.defaultReturnRequired,
							identifierPrefix: equipmentType.identifierPrefix,
							defaultLifespanValue: equipmentType.defaultLifespanValue,
							defaultLifespanUnit: equipmentType.defaultLifespanUnit,
							accessories: equipmentType.accessoryDefaults,
						})
						.from(equipmentType)
						.where(
							and(
								eq(equipmentType.organizationId, actor.organizationId),
								eq(equipmentType.trackingMode, "individual"),
								sql`${equipmentType.archivedAt} is null`,
							),
						)
						.orderBy(asc(equipmentType.name))
				: [];
		const registrationPreviews =
			rawRegistrationTypes.length > 0
				? await peekEquipmentIdentifierPreviews(
						tx,
						actor.organizationId,
						rawRegistrationTypes.map((type) =>
							resolveEquipmentIdentifierPrefix(type.identifierPrefix),
						),
					)
				: new Map<string, string>();
		const registrationTypes = rawRegistrationTypes.map(
			({ defaultLifespanValue, defaultLifespanUnit, ...type }) => ({
				...type,
				defaultLifespan: defaultLifespanFromColumns(
					defaultLifespanValue,
					defaultLifespanUnit,
				),
				nextIdentifierPreview:
					registrationPreviews.get(
						resolveEquipmentIdentifierPrefix(type.identifierPrefix),
					) ?? null,
			}),
		);
		return withEquipmentPhotos(tx, actor.organizationId, access, {
			historicalContexts: historicalContexts.map(
				({ id, employeeId, employmentPeriodId, startedOn, endedOn }) => ({
					id,
					employeeId,
					employmentPeriodId,
					startedOn,
					endedOn,
				}),
			),
			employmentPeriods: employmentPeriods
				.filter((period) =>
					historicalContexts.some((c) => c.employmentPeriodId === period.id),
				)
				.map((period) => {
					const contexts = historicalContexts.filter(
						(c) => c.employmentPeriodId === period.id,
					);
					return {
						id: period.id,
						employeeId: period.employeeId,
						startedOn: contexts[0]?.startedOn ?? null,
						endedOn: contexts.at(-1)?.endedOn ?? null,
					};
				}),
			readinessItems:
				staffView && !detail
					? await readItemReadiness(
							tx,
							actor.organizationId,
							today,
							itemId
								? sql<boolean>`(${equipmentItemScope(access)}) and ${equipmentItem.id} = ${itemId}`
								: equipmentItemScope(access),
							actor.userId,
							access.all,
						)
					: [],
			availableQuantityTypes,
			canManage: staffView,
			canAdminister: access.canAdminister && scope.kind !== "personal",
			registrationTypes,
			policyConfigured,
			timezone,
			today: today.toString(),
			assignments,
			availableItems,
			...(historicalItems ? { historicalItems } : {}),
			employees: staffView ? [...employeeMap.values()] : [],
			types,
		}, itemId);
	});
}
