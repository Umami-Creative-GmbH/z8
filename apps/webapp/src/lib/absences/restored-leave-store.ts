import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { vacationLeaveLossReview } from "@/db/schema";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { leaveProtection, RESTORED_LEAVE_KEY_PREFIX } from "./earning-year-leave";
import { loadLeaveExpiryClassifications } from "./earning-year-leave-store";
import type { CarriedEarningYearLeave } from "./vacation-calculator";

/**
 * Historical leave HR restored into `year` (#2087): each restoration is leave of its original
 * earning year and earning policy, without a deadline, so it is requestable at once and later
 * year-ends carry it like any other earning-year leave.
 */
export async function loadRestoredEarningYearLeave(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[]; year: number },
): Promise<Map<string, CarriedEarningYearLeave[]>> {
	if (!input.employeeIds.length) return new Map();
	const rows = await database
		.select({
			id: vacationLeaveLossReview.id,
			employeeId: vacationLeaveLossReview.employeeId,
			earningYear: vacationLeaveLossReview.earningYear,
			earningPolicyId: vacationLeaveLossReview.earningPolicyId,
			portion: vacationLeaveLossReview.portion,
			restoredDays: vacationLeaveLossReview.restoredDays,
		})
		.from(vacationLeaveLossReview)
		.where(
			and(
				eq(vacationLeaveLossReview.organizationId, input.organizationId),
				inArray(vacationLeaveLossReview.employeeId, [...input.employeeIds]),
				eq(vacationLeaveLossReview.decision, "restored"),
				eq(vacationLeaveLossReview.restoredIntoYear, input.year),
			),
		);
	if (!rows.length) return new Map();
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds: rows.map((row) => row.earningPolicyId),
	});
	const result = new Map<string, CarriedEarningYearLeave[]>();
	for (const row of rows) {
		const restored: CarriedEarningYearLeave = {
			key: `${RESTORED_LEAVE_KEY_PREFIX}${row.id}`,
			earningYear: row.earningYear,
			earningPolicyId: row.earningPolicyId,
			portion: row.portion,
			protection: leaveProtection(
				row.portion,
				row.earningPolicyId ? classifications.get(row.earningPolicyId) : undefined,
			),
			capacity: Number(row.restoredDays),
			configuredExpiry: null,
			debited: false,
		};
		result.set(row.employeeId, [...(result.get(row.employeeId) ?? []), restored]);
	}
	return result;
}
