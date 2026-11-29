import "server-only";

import { and, eq } from "drizzle-orm";
import { employee } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import type { VacationBalance } from "../types";
import type { VacationAdjustmentSums } from "../vacation-adjustments";
import { loadVacationBalances } from "../vacation-balance-store";
import { holdsSevereDisabilityPermission } from "./access";
import type { RevealableAdditionalLeave } from "./additional-leave-masking";

type Reader = Pick<DatabaseClient, "select">;

/**
 * Whether the viewer may see an employee's "Additional leave (§ 208 SGB IX)" line (#2139): the
 * employee themselves and holders of the severe disability permission. Everyone else sees only
 * the balance's totals, which already include it.
 */
export async function mayViewAdditionalLeave(
	db: Reader,
	input: { organizationId: string; viewerUserId: string; employeeId: string },
): Promise<boolean> {
	const [row] = await db
		.select({ userId: employee.userId })
		.from(employee)
		.where(
			and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
		)
		.limit(1);
	if (!row) return false;
	if (row.userId === input.viewerUserId) return true;
	return holdsSevereDisabilityPermission(db, {
		organizationId: input.organizationId,
		userId: input.viewerUserId,
	});
}

/**
 * The balance and adjustment sums the viewer gets. The balance store folds the additional leave
 * into the entitlement figure (`foldAdditionalLeave`); a viewer allowed to see it gets the split
 * balance with its own line and the unfolded sums instead.
 */
export async function revealAdditionalLeave(
	db: Reader,
	input: {
		organizationId: string;
		viewerUserId: string;
		employeeId: string;
		/** `VacationBalances.balances.get(employeeId)`: folded. */
		balance: VacationBalance | null;
		/** `VacationBalances.adjustments.get(employeeId)`: folded. */
		adjustments?: VacationAdjustmentSums | null;
		/** `VacationBalances.additionalLeave.get(employeeId)`. */
		additionalLeave: RevealableAdditionalLeave | undefined;
	},
): Promise<{ balance: VacationBalance | null; adjustments: VacationAdjustmentSums | null }> {
	const folded = { balance: input.balance, adjustments: input.adjustments ?? null };
	if (!input.balance || !input.additionalLeave) return folded;
	if (!(await mayViewAdditionalLeave(db, input))) return folded;
	return {
		balance: input.additionalLeave.balance,
		adjustments: input.adjustments ? input.additionalLeave.adjustments : null,
	};
}

/**
 * An employee's adjustment sums of a year as the viewer may see them beside the balance: read
 * from the balance store, so on an accrual policy the accrual takes the additional leave unless
 * the viewer may see it. `sums` stands when the employee has no balance or no additional leave.
 */
export async function shownAdjustmentSums(
	db: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		viewerUserId: string;
		employeeId: string;
		year: number;
		sums: VacationAdjustmentSums;
	},
): Promise<VacationAdjustmentSums> {
	const result = await loadVacationBalances(db, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		year: input.year,
		timezone: await loadOrganizationTimezone(db, input.organizationId),
	});
	const additionalLeave = result.additionalLeave.get(input.employeeId);
	const folded = result.adjustments.get(input.employeeId);
	if (!additionalLeave || !folded) return input.sums;
	const shown = await revealAdditionalLeave(db, {
		...input,
		balance: result.balances.get(input.employeeId) ?? null,
		adjustments: folded,
		additionalLeave,
	});
	return shown.adjustments ?? input.sums;
}
