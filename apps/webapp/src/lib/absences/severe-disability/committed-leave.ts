import "server-only";

import { severeDisabilityCommittedLeave } from "@/db/schema/severe-disability";
import { dateFromInstant } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { leaveYearEnd } from "../earning-year-leave";
import { FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import { loadVacationBalances } from "../vacation-balance-store";
import type { AdditionalLeaveEntitlement } from "./additional-leave";

/**
 * The additional leave for severe disability of a leave year about to be committed, read from its
 * balance at its last instant. Read it before the year's carryover transfer exists: afterwards the
 * year reads as committed.
 */
export async function uncommittedAdditionalLeave(
	tx: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; year: number; timezone: string },
): Promise<AdditionalLeaveEntitlement | null> {
	if (input.year < FIRST_WORKING_WEEK_YEAR) return null;
	const balances = await loadVacationBalances(tx, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		year: input.year,
		timezone: input.timezone,
		currentDate: dateFromInstant(leaveYearEnd(input.year, input.timezone)),
	});
	return balances.additionalLeave.get(input.employeeId) ?? null;
}

/**
 * Records, with the year-end carryover transfer that commits a leave year (#2141), the additional
 * leave for severe disability the year counted, in the transfer's transaction. From then on the
 * year keeps that amount (`loadAdditionalLeave`); a record entered later only raises a historical
 * difference for HR review. Nothing is written when the year counted none.
 */
export async function recordCommittedAdditionalLeave(
	tx: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		year: number;
		transferId: string;
		/** The source year's, read before the transfer existed. */
		entitlement: AdditionalLeaveEntitlement | null;
	},
): Promise<void> {
	const { entitlement } = input;
	if (input.year < FIRST_WORKING_WEEK_YEAR || !entitlement || entitlement.days <= 0) return;
	await tx.insert(severeDisabilityCommittedLeave).values({
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		year: input.year,
		transferId: input.transferId,
		days: String(entitlement.days),
		rule: entitlement.rule,
		earningPolicyId: entitlement.earningPolicyId,
	});
}
