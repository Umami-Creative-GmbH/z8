import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { employee } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { holdsSevereDisabilityPermission } from "./access";

type Reader = Pick<DatabaseClient, "select">;

/**
 * Whether the viewer sees an employee's whole vacation balance with its "Additional leave
 * (§ 208 SGB IX)" line (#2139): the employee themselves and holders of the severe disability
 * permission. Everyone else gets totals only (`balanceView`).
 */
export async function mayViewAdditionalLeave(
	db: Reader,
	input: { organizationId: string; viewerUserId: string; employeeId: string },
): Promise<boolean> {
	const sees = await loadBalanceViewer(db, { ...input, employeeIds: [input.employeeId] });
	return sees(input.employeeId);
}

/**
 * Whether the viewer sees an employee's whole balance, and whether also the days HR stated were
 * already granted (#2140): only a holder of the severe disability permission reads that amount;
 * the employee sees the net line alone (`balanceView`'s `seesAlreadyGrantedAmount`).
 */
export async function additionalLeaveVisibility(
	db: Reader,
	input: { organizationId: string; viewerUserId: string; employeeId: string },
): Promise<{ seesComponents: boolean; seesAlreadyGrantedAmount: boolean }> {
	const sees = await loadBalanceViewer(db, { ...input, employeeIds: [input.employeeId] });
	return { seesComponents: sees(input.employeeId), seesAlreadyGrantedAmount: sees.holdsPermission };
}

/** Whether the viewer sees each employee's whole balance; `holdsPermission` for the stated days. */
export type BalanceViewer = ((employeeId: string) => boolean) & { holdsPermission: boolean };

/**
 * For one request, whether the viewer sees each employee's whole balance (`balanceView`): every
 * employee for a holder of the severe disability permission, otherwise only their own record.
 * Employees of other organizations are never theirs. `holdsPermission` also lets the viewer read
 * the already granted days (#2140).
 */
export async function loadBalanceViewer(
	db: Reader,
	input: { organizationId: string; viewerUserId: string; employeeIds: readonly string[] },
): Promise<BalanceViewer> {
	const viewer = (sees: (employeeId: string) => boolean, holdsPermission: boolean) =>
		Object.assign(sees, { holdsPermission });
	if (
		await holdsSevereDisabilityPermission(db, {
			organizationId: input.organizationId,
			userId: input.viewerUserId,
		})
	)
		return viewer(() => true, true);
	if (input.employeeIds.length === 0) return viewer(() => false, false);
	const own = await db
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(
				eq(employee.organizationId, input.organizationId),
				eq(employee.userId, input.viewerUserId),
				inArray(employee.id, [...new Set(input.employeeIds)]),
			),
		);
	const ownIds = new Set(own.map((row) => row.id));
	return viewer((employeeId) => ownIds.has(employeeId), false);
}
