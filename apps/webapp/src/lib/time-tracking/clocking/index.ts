import "server-only";

import { systemClock } from "@/lib/datetime/temporal-core";
import { markEmployeeWorkBalanceDirty } from "@/lib/work-balance/service";
import {
	checkComplianceAfterClockOut,
	checkProjectBudgetAfterClockOut,
	checkWorkRestrictionsAfterClockOut,
	enforceBreaksAfterClockOut,
	reconcileImmediateSurcharges,
} from "../clock-out-effects";
import { createClocking } from "./clocking";
import { afterCommitFollowUps, type ClockOutFollowUpEffects } from "./follow-ups";
import { coordinatedTransactions } from "./transactions";

export type {
	BreakExpectation,
	BreakInProgressCommand,
	ResumeBreakCommand,
	ResumeBreakOutcome,
	StartBreakOutcome,
	StartBreakRefusal,
	StartBreakResult,
} from "./break-in-progress";
export {
	type Clocking,
	type ClockLookup,
	type ClockLookupQuery,
	type ClockReceipt,
	createClocking,
} from "./clocking";
export {
	afterCommitFollowUps,
	type ClockFollowUps,
	type ClockOutAdvice,
	type ClosedLiveWork,
	durableFollowUps,
	recordingFollowUps,
} from "./follow-ups";
export { workPeriodOwner } from "./on-behalf";
export {
	type ClockTransactions,
	coordinatedTransactions,
	type DepartureEnlistment,
	enlistedTransactions,
} from "./transactions";
export * from "./types";

/**
 * The production follow-up effects (`../clock-out-effects`); the module owns
 * when and how they run.
 */
export const clockOutFollowUpEffects: ClockOutFollowUpEffects = {
	checkCompliance: checkComplianceAfterClockOut,
	// The adjustment reads the work's own minutes and the zone of its clock-out (#1220).
	enforceBreaks: ({ employeeId, organizationId, workPeriodId, createdBy }) =>
		enforceBreaksAfterClockOut({ employeeId, organizationId, workPeriodId, createdBy }),
	checkWorkRestrictions: checkWorkRestrictionsAfterClockOut,
	reconcileSurcharges: reconcileImmediateSurcharges,
	markBalanceDirty: markEmployeeWorkBalanceDirty,
	checkProjectBudget: checkProjectBudgetAfterClockOut,
};

/** The production instance: coordinated work transactions, follow-ups after commit. */
export const clocking = createClocking({
	clock: systemClock,
	transactions: coordinatedTransactions(),
	followUps: afterCommitFollowUps(clockOutFollowUpEffects),
});
