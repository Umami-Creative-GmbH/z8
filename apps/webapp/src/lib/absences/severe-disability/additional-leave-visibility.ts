import "server-only";

import { and, eq } from "drizzle-orm";
import { employee } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { VacationBalance } from "../types";
import { holdsSevereDisabilityPermission } from "./access";
import type { AdditionalLeave } from "./additional-leave";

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
 * The balance with its additional leave line for a viewer allowed to see it; the balance
 * unchanged otherwise, or when the employee has none. Only an allowed viewer's balance ever
 * carries `additionalLeave`.
 */
export async function revealAdditionalLeave(
	db: Reader,
	input: {
		organizationId: string;
		viewerUserId: string;
		employeeId: string;
		balance: VacationBalance | null;
		/** `VacationBalances.additionalLeave.get(employeeId)`. */
		additionalLeave: AdditionalLeave | undefined;
	},
): Promise<VacationBalance | null> {
	if (!input.balance || !input.additionalLeave) return input.balance;
	if (!(await mayViewAdditionalLeave(db, input))) return input.balance;
	return { ...input.balance, additionalLeave: input.additionalLeave };
}
