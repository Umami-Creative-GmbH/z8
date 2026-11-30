import "server-only";

import { severeDisabilityCommittedLeave } from "@/db/schema/severe-disability";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import { dateFromInstant } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { leaveYearEnd } from "../earning-year-leave";
import { FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import { loadVacationBalances } from "../vacation-balance-store";
import type { AdditionalLeaveEntitlement } from "./additional-leave";

/**
 * When a year-end reads the committed-year predicate (#2141): now, never before the source year's
 * last instant. A year already closed with accrual postings then counts its baseline at the close
 * (`loadCommittedYears`), never a status entered after it, which goes to review.
 */
export function committedYearsAsOf(sourceYearEnd: Date): Date {
	const now = currentTimestamp();
	return now > sourceYearEnd ? now : sourceYearEnd;
}

/**
 * The additional leave for severe disability of a leave year about to be committed, read before
 * the year's carryover transfer exists (afterwards the year reads as committed), for a year-end
 * that does not read the source balance itself.
 */
export async function uncommittedAdditionalLeave(
	tx: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; year: number; timezone: string },
): Promise<AdditionalLeaveEntitlement | null> {
	if (input.year < FIRST_WORKING_WEEK_YEAR) return null;
	const yearEnd = dateFromInstant(leaveYearEnd(input.year, input.timezone));
	const balances = await loadVacationBalances(tx, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		year: input.year,
		timezone: input.timezone,
		currentDate: yearEnd,
		committedYearsAsOf: committedYearsAsOf(yearEnd),
	});
	return balances.additionalLeave.get(input.employeeId) ?? null;
}

/**
 * Records, with the year-end carryover transfer that commits a leave year (#2141), the additional
 * leave for severe disability the year counted, in the transfer's transaction. From then on the
 * year keeps that amount (`loadCommittedYears`); a record entered later only raises a historical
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
