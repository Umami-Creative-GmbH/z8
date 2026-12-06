import "server-only";
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import type { db } from "@/db";
import { user } from "@/db/auth-schema";
import {
	employee,
	employeeVacationAllowance,
	vacationAdjustment,
	vacationPolicyAssignment,
} from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { type AuditTrail, withAuditTrail } from "@/lib/audit-trail";
import { NotFoundError } from "@/lib/effect/errors";
import { createLogger } from "@/lib/logger";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { loadVacationBalances } from "./vacation-balance-store";
import {
	loadVacationPolicyHistoryContext,
	vacationPolicyRefusalText,
	writeVacationPolicyAssignmentInTx,
} from "./vacation-policy-assignment-write";

const logger = createLogger("EmployeeAllowanceSave");

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type EmployeeAllowanceSave = {
	organizationId: string;
	employeeId: string;
	year: number;
	actor: {
		userId: string;
		/** Looked up before the transaction when left out. */
		email?: string;
		employeeId: string | null;
	};
	/** The direct policy from the organization's today on; null ends the direct assignment. */
	policy?: { policyId: string | null };
	/** Omitted or blank amounts stay unchanged. */
	customAllowance?: { annualDays?: string; carryoverDays?: string };
	/** `id` is the client's UUID for this adjustment, so a resent save never records it twice. */
	adjustment?: { id: string; days: string; reason: string };
};

export type EmployeeAllowanceSaveSection = "policy" | "adjustment";

const REFUSALS = {
	policy_configuration: {
		section: "policy",
		message: "This vacation policy cannot apply from today",
	},
	adjustment_replay_mismatch: {
		section: "adjustment",
		message: "This adjustment was already recorded with different details",
	},
	adjustment_needs_employee_profile: {
		section: "adjustment",
		message: "Recording an adjustment needs an employee profile",
	},
} as const satisfies Record<string, { section: EmployeeAllowanceSaveSection; message: string }>;

export type EmployeeAllowanceSaveRefusalCode = keyof typeof REFUSALS;

/** Nothing was saved; `details.section` is the part of the save that was refused. */
export class EmployeeAllowanceSaveRefusal extends Error {
	readonly details: { section: EmployeeAllowanceSaveSection };
	constructor(readonly code: EmployeeAllowanceSaveRefusalCode) {
		super(REFUSALS[code].message);
		this.name = "EmployeeAllowanceSaveRefusal";
		this.details = { section: REFUSALS[code].section };
	}
}

/**
 * Saves the given sections of an employee's allowance and their audit entries in one transaction,
 * or nothing (spec #2198).
 *
 * An adjustment id that already exists with the same content means the earlier save committed in
 * full: a resent save then writes nothing and answers null. Otherwise the answer is whether the
 * saved custom allowance is below the statutory floor after the commit, or null when that could
 * not be checked. The floor itself never leaves the server: it would reveal the age band or
 * additional leave (#2137).
 */
export async function saveEmployeeAllowance(
	database: Database,
	save: EmployeeAllowanceSave,
): Promise<{ belowStatutoryMinimum: boolean | null }> {
	if (save.adjustment && !save.actor.employeeId)
		throw new EmployeeAllowanceSaveRefusal("adjustment_needs_employee_profile");
	const actorEmail = save.actor.email ?? (await loadActorEmail(database, save.actor.userId));
	const saved = await withAuditTrail((audit) =>
		database.transaction(async (tx) => {
			const record = recorder(tx, audit, save, actorEmail);
			// The lock order of the year-end carryover: the organization's policy lock, then the employee.
			if (save.policy)
				await tx.execute(
					sql`select pg_advisory_xact_lock(hashtextextended(${`vacation-policy:${save.organizationId}`},0))`,
				);
			await lockEmployee(tx, save);
			if (save.adjustment && (await isReplay(tx, save, save.adjustment)))
				return { replayed: true as const };
			if (save.policy) await writePolicy(tx, save, save.policy.policyId, record);
			const allowance =
				save.customAllowance &&
				(await writeCustomAllowance(tx, save, save.customAllowance, record));
			if (save.adjustment) await insertAdjustment(tx, save, save.adjustment, record);
			return { replayed: false as const, customAnnualDays: allowance?.customAnnualDays ?? null };
		}),
	).catch((error: unknown) => {
		throw policyRefusal(save, error) ?? error;
	});
	return {
		belowStatutoryMinimum: saved.replayed
			? null
			: await isBelowStatutoryFloor(database, save, saved.customAnnualDays),
	};
}

/** Runs after the commit, so a failed lookup leaves the save standing and answers null. */
async function isBelowStatutoryFloor(
	database: Database,
	{ organizationId, employeeId, year }: EmployeeAllowanceSave,
	customAnnualDays: string | null,
): Promise<boolean | null> {
	const customDays = Number.parseFloat(customAnnualDays ?? "");
	if (!Number.isFinite(customDays)) return false;
	try {
		const { balances } = await loadVacationBalances(database, {
			organizationId,
			employeeIds: [employeeId],
			year,
			timezone: await loadOrganizationTimezone(database, organizationId),
		});
		const floor = balances.get(employeeId)?.allowance?.statutoryFloor;
		return floor !== undefined && customDays < floor.days;
	} catch (error) {
		logger.warn(
			{ error, organizationId, employeeId, year },
			"Custom allowance saved; its statutory floor could not be checked",
		);
		return null;
	}
}

/**
 * The deferred transition check refuses at commit, after every section was written. Its text can
 * name another employee and a date, so only the log gets it.
 */
function policyRefusal(save: EmployeeAllowanceSave, error: unknown) {
	const reason = save.policy && vacationPolicyRefusalText(error);
	if (!reason) return undefined;
	logger.warn(
		{ organizationId: save.organizationId, employeeId: save.employeeId, reason },
		"Vacation policy refused; the employee allowance was not saved",
	);
	return new EmployeeAllowanceSaveRefusal("policy_configuration");
}

async function loadActorEmail(database: Database, userId: string) {
	const [actor] = await database
		.select({ email: user.email })
		.from(user)
		.where(eq(user.id, userId))
		.limit(1);
	return actor?.email;
}

type RecordAudit = (
	action: AuditAction,
	changes: Record<string, unknown>,
	metadata?: Record<string, unknown>,
) => Promise<void>;

function recorder(
	tx: Transaction,
	audit: AuditTrail,
	save: EmployeeAllowanceSave,
	actorEmail: string | undefined,
): RecordAudit {
	return (action, changes, metadata) =>
		audit.record(tx, {
			organizationId: save.organizationId,
			action,
			actorUserId: save.actor.userId,
			actorEmail,
			targetType: "vacation",
			targetId: save.employeeId,
			employeeId: save.employeeId,
			changes,
			metadata: { ...metadata, employeeId: save.employeeId },
		});
}

/**
 * Serialises with every allowance writer, whose `for update` conflicts with this lock too. It leaves
 * key share locks free: an adjustment's `adjusted_by` check takes one on the actor's row, so two
 * people adjusting each other would deadlock under `for update`.
 */
async function lockEmployee(tx: Transaction, save: EmployeeAllowanceSave) {
	const [locked] = await tx
		.select({ id: employee.id })
		.from(employee)
		.where(and(eq(employee.id, save.employeeId), eq(employee.organizationId, save.organizationId)))
		.for("no key update");
	if (!locked)
		throw new NotFoundError({
			message: "Employee not found",
			entityType: "employee",
			entityId: save.employeeId,
		});
}

/**
 * Whether this adjustment was already recorded by the same save. Days compare as numbers, so "2"
 * matches "2.00". An id used for anything else is refused; of another employee's or year's
 * adjustment only its existence is read.
 */
async function isReplay(
	tx: Transaction,
	save: EmployeeAllowanceSave,
	adjustment: NonNullable<EmployeeAllowanceSave["adjustment"]>,
) {
	const [recorded] = await tx
		.select({
			sameDays: sql<boolean>`${vacationAdjustment.days} = ${adjustment.days}::numeric`,
			reason: vacationAdjustment.reason,
			adjustedBy: vacationAdjustment.adjustedBy,
		})
		.from(vacationAdjustment)
		.innerJoin(
			employee,
			and(
				eq(employee.id, vacationAdjustment.employeeId),
				eq(employee.organizationId, save.organizationId),
			),
		)
		.where(
			and(
				eq(vacationAdjustment.id, adjustment.id),
				eq(vacationAdjustment.employeeId, save.employeeId),
				eq(vacationAdjustment.year, save.year),
				eq(vacationAdjustment.kind, "manual"),
			),
		);
	if (
		recorded?.sameDays &&
		recorded.reason === adjustment.reason &&
		recorded.adjustedBy === save.actor.employeeId
	)
		return true;
	const [taken] = await tx
		.select({ exists: sql`1` })
		.from(vacationAdjustment)
		.where(eq(vacationAdjustment.id, adjustment.id));
	if (taken) throw new EmployeeAllowanceSaveRefusal("adjustment_replay_mismatch");
	return false;
}

/** Writes nothing when the employee's direct assignment today already is this one. */
async function writePolicy(
	tx: Transaction,
	save: EmployeeAllowanceSave,
	policyId: string | null,
	record: RecordAudit,
) {
	const { today } = await loadVacationPolicyHistoryContext(tx, save.organizationId);
	const [current] = await tx
		.select({ policyId: vacationPolicyAssignment.policyId })
		.from(vacationPolicyAssignment)
		.where(
			and(
				eq(vacationPolicyAssignment.organizationId, save.organizationId),
				eq(vacationPolicyAssignment.assignmentType, "employee"),
				eq(vacationPolicyAssignment.employeeId, save.employeeId),
				eq(vacationPolicyAssignment.isActive, true),
				lte(vacationPolicyAssignment.effectiveStartDate, today),
				or(
					isNull(vacationPolicyAssignment.effectiveEndDate),
					gt(vacationPolicyAssignment.effectiveEndDate, today),
				),
			),
		)
		.limit(1);
	const from = current?.policyId ?? null;
	if (from === policyId) return;
	await writeVacationPolicyAssignmentInTx(tx, {
		organizationId: save.organizationId,
		createdBy: save.actor.userId,
		policyId,
		assignmentType: "employee",
		employeeId: save.employeeId,
		effectiveFrom: today,
	});
	await record(AuditAction.VACATION_POLICY_ASSIGNMENT_UPDATED, {
		policyId: { from, to: policyId },
		effectiveStartDate: today,
	});
}

/** Updates only the given amounts of the canonical row, or inserts it; nothing without an amount. */
async function writeCustomAllowance(
	tx: Transaction,
	save: EmployeeAllowanceSave,
	amounts: NonNullable<EmployeeAllowanceSave["customAllowance"]>,
	record: RecordAudit,
) {
	const customAnnualDays = amounts.annualDays?.trim();
	const customCarryoverDays = amounts.carryoverDays?.trim();
	const given = {
		...(customAnnualDays && { customAnnualDays }),
		...(customCarryoverDays && { customCarryoverDays }),
	};
	if (Object.keys(given).length === 0) return undefined;
	const [canonical] = await tx
		.select({ id: employeeVacationAllowance.id })
		.from(employeeVacationAllowance)
		.where(
			and(
				eq(employeeVacationAllowance.employeeId, save.employeeId),
				eq(employeeVacationAllowance.year, save.year),
			),
		)
		.orderBy(desc(employeeVacationAllowance.updatedAt), desc(employeeVacationAllowance.id))
		.limit(1);
	const [written] = canonical
		? await tx
				.update(employeeVacationAllowance)
				.set(given)
				.where(eq(employeeVacationAllowance.id, canonical.id))
				.returning()
		: await tx
				.insert(employeeVacationAllowance)
				.values({ employeeId: save.employeeId, year: save.year, ...given })
				.returning();
	// What was written, never the floor (#2137).
	await record(
		AuditAction.VACATION_ALLOWANCE_UPDATED,
		{
			customAnnualDays: written.customAnnualDays,
			customCarryoverDays: written.customCarryoverDays,
		},
		{ year: save.year },
	);
	return written;
}

async function insertAdjustment(
	tx: Transaction,
	save: EmployeeAllowanceSave,
	adjustment: NonNullable<EmployeeAllowanceSave["adjustment"]>,
	record: RecordAudit,
) {
	const [inserted] = await tx
		.insert(vacationAdjustment)
		.values({
			id: adjustment.id,
			employeeId: save.employeeId,
			year: save.year,
			days: adjustment.days,
			reason: adjustment.reason,
			kind: "manual",
			adjustedBy: save.actor.employeeId,
		})
		.onConflictDoNothing({ target: vacationAdjustment.id })
		.returning({ id: vacationAdjustment.id });
	// Another employee's save, which this employee's lock does not hold back, took the id meanwhile.
	if (!inserted) throw new EmployeeAllowanceSaveRefusal("adjustment_replay_mismatch");
	await record(
		AuditAction.VACATION_ALLOWANCE_UPDATED,
		{ adjustmentDays: adjustment.days },
		{ year: save.year, reason: adjustment.reason, adjustmentId: adjustment.id },
	);
}
