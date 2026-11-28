import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { vacationLeaveLossReview, vacationLeaveNoticeExpiryReversal } from "@/db/schema";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { leaveProtection } from "./earning-year-leave";
import { leaveItemKey } from "./leave-item-key";
import { loadLeaveExpiryClassifications } from "./earning-year-leave-store";
import type { CarriedEarningYearLeave } from "./vacation-calculator";

/**
 * Leave HR restored into `year`: historical losses (#2087) and the days an incorrect leave notice
 * expired from a row that was already carried on (#2086). Each restoration is leave of its original
 * earning year and earning policy, without a deadline, so it is requestable at once and later
 * year-ends carry it like any other earning-year leave.
 */
export async function loadRestoredEarningYearLeave(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[]; year: number },
): Promise<Map<string, CarriedEarningYearLeave[]>> {
	if (!input.employeeIds.length) return new Map();
	const historical = await database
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
	// Days an incorrect notice expired from a row already carried on (#2086) come back the same way.
	const reversed = await database
		.select({
			id: vacationLeaveNoticeExpiryReversal.id,
			employeeId: vacationLeaveNoticeExpiryReversal.employeeId,
			earningYear: vacationLeaveNoticeExpiryReversal.earningYear,
			earningPolicyId: vacationLeaveNoticeExpiryReversal.earningPolicyId,
			portion: vacationLeaveNoticeExpiryReversal.portion,
			restoredDays: vacationLeaveNoticeExpiryReversal.restoredDays,
		})
		.from(vacationLeaveNoticeExpiryReversal)
		.where(
			and(
				eq(vacationLeaveNoticeExpiryReversal.organizationId, input.organizationId),
				inArray(vacationLeaveNoticeExpiryReversal.employeeId, [...input.employeeIds]),
				eq(vacationLeaveNoticeExpiryReversal.restoredInPlace, false),
				eq(vacationLeaveNoticeExpiryReversal.restoredIntoYear, input.year),
			),
		);
	const rows = [...historical, ...reversed];
	if (!rows.length) return new Map();
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds: rows.map((row) => row.earningPolicyId),
	});
	const result = new Map<string, CarriedEarningYearLeave[]>();
	for (const row of rows) {
		const restored: CarriedEarningYearLeave = {
			key: leaveItemKey({ kind: "restored", id: row.id }),
			earningYear: row.earningYear,
			earningPolicyId: row.earningPolicyId,
			portion: row.portion,
			protection: leaveProtection(
				row.portion,
				row.earningPolicyId ? classifications.get(row.earningPolicyId) : undefined,
			),
			capacity: Number(row.restoredDays),
			configuredExpiry: null,
			undated: true,
			debited: false,
		};
		result.set(row.employeeId, [...(result.get(row.employeeId) ?? []), restored]);
	}
	return result;
}
