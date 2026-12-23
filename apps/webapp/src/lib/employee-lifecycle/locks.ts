import { and, eq, sql } from "drizzle-orm";
import { employee } from "@/db/schema";
import { AuthorizationScopeChanged } from "@/lib/authorization/authorization-mutation";
import {
	employeeCoordinationGuard,
	holdGuard,
	userConfigurationAccessGuard,
} from "@/lib/time-tracking/work-transaction/ranks";
import type { LifecycleClient } from "./types";
import { sqlRows } from "@/db/sql-rows";

/**
 * Lifecycle transitions take their guards in the acquisition protocol's rank
 * order (#264, #477): exclusive configuration/access protection of the employee's user
 * (#313: transitions change access and active state, which manual creation
 * reads under the shared counterpart), then the employee key (the canonical
 * clocking key), then the organization row, then scoped rows. A departure runs
 * as a work transaction (`departure-transaction.ts`) whose coordinator takes
 * these after the shared adoption gate. The other lifecycle commands keep their
 * own transactions and take the same guards here, recorded in the transaction's
 * ledger. Member/owner mutations and the owner-invariant triggers take the same
 * organization row lock, so owner checks still serialize with them.
 */
export async function lockLifecycleScope(
	tx: LifecycleClient,
	organizationId: string,
	employeeId: string,
): Promise<void> {
	const userIds = await lifecycleUserIds(tx, organizationId, employeeId);
	for (const userId of userIds) {
		await holdGuard(tx, userConfigurationAccessGuard(userId, "exclusive"));
	}
	const held = new Set(userIds);
	const confirmed = await lifecycleUserIds(tx, organizationId, employeeId);
	if (confirmed.some((userId) => !held.has(userId))) {
		throw new AuthorizationScopeChanged();
	}
	await holdGuard(tx, employeeCoordinationGuard(employeeId));
	await lockLifecycleOrganization(tx, organizationId);
}

/** The users (at most one) whose configuration and access the employee's transition changes. */
export async function lifecycleUserIds(
	tx: Pick<LifecycleClient, "select">,
	organizationId: string,
	employeeId: string,
): Promise<string[]> {
	const rows = await tx
		.select({ userId: employee.userId })
		.from(employee)
		.where(and(eq(employee.organizationId, organizationId), eq(employee.id, employeeId)));
	return rows.map(({ userId }) => userId);
}

export async function lockLifecycleOrganization(
	tx: Pick<LifecycleClient, "execute">,
	organizationId: string,
): Promise<void> {
	if (!(await tryLockLifecycleOrganization(tx, organizationId))) {
		throw new Error("organization_not_found");
	}
}

/**
 * The organization row lock every lifecycle mutation takes, serializing owner
 * safety checks; false when the organization does not exist.
 */
export async function tryLockLifecycleOrganization(
	tx: Pick<LifecycleClient, "execute">,
	organizationId: string,
): Promise<boolean> {
	const result = await tx.execute(sql`
		SELECT id FROM organization WHERE id = ${organizationId} FOR UPDATE
	`);
	return sqlRows(result).length === 1;
}

/**
 * For a write that locks an employee row and then audits it: call this before the first row lock.
 * Lifecycle mutations lock the organization and then the employee, and the audit entry's foreign key
 * locks the organization too, so taking it last would deadlock. `FOR KEY SHARE` waits only for them.
 */
export async function shareLifecycleOrganization(
	tx: Pick<LifecycleClient, "execute">,
	organizationId: string,
): Promise<void> {
	await tx.execute(sql`SELECT id FROM organization WHERE id = ${organizationId} FOR KEY SHARE`);
}

/**
 * The employee row FOR UPDATE, which every cause takes after its lifecycle
 * locks and before Employment ending (spec #1590): a concurrent registration
 * (a kiosk fob) either committed before or is refused.
 */
export async function lockEmployeeRow(
	tx: Pick<LifecycleClient, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<void> {
	await tx
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.organizationId, scope.organizationId), eq(employee.id, scope.employeeId)),
		)
		.for("update");
}

/**
 * The executor reads after taking locks and relies on each statement seeing
 * rows committed by transactions it waited for.
 */
export async function assertReadCommitted(tx: Pick<LifecycleClient, "execute">): Promise<void> {
	const result = await tx.execute<{ level: string }>(
		sql`SELECT current_setting('transaction_isolation') AS level`,
	);
	if (sqlRows(result)[0]?.level !== "read committed") {
		throw new Error("lifecycle_transition_requires_read_committed");
	}
}
