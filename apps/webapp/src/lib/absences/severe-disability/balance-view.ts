/**
 * What a vacation balance shows to whom (#2139): "totals only, everyone". The employee and holders
 * of the severe disability permission see the whole balance, with its additional leave for severe
 * disability as a line of its own. Anyone else sees, for every employee alike, only the totals:
 * total, used, pending, remaining and overdrawn days, and carryover as one figure. No allowance,
 * explanation, earning-year rows or other part that could be subtracted from the total, so the
 * additional leave can neither be read nor derived, nor stand out by a missing explanation.
 *
 * Pure and client-safe.
 */

import type { VacationBalance, VacationBalanceTotals, VacationBalanceView } from "../types";
import type { AdditionalLeave } from "./additional-leave";

type ViewInput<Sees extends boolean> = {
	/** The viewer is the employee or holds the severe disability permission. */
	seesComponents: Sees;
	/** The employee's additional leave of the year, when they have any. */
	additionalLeave?: Pick<AdditionalLeave, "days" | "rule" | "alreadyGrantedDays">;
};

export function balanceView(balance: VacationBalance, input: ViewInput<true>): VacationBalance;
export function balanceView(
	balance: VacationBalance,
	input: ViewInput<boolean>,
): VacationBalanceView;
export function balanceView(
	balance: VacationBalance,
	input: ViewInput<boolean>,
): VacationBalanceView {
	if (!input.seesComponents) return totalsOnly(balance);
	const { additionalLeave } = input;
	if (!additionalLeave) return balance;
	const { days, rule, alreadyGrantedDays } = additionalLeave;
	// A line fully offset by already granted days (#2140) stays, at 0 days.
	return {
		...balance,
		additionalLeave: { days, rule, ...(alreadyGrantedDays ? { alreadyGrantedDays } : {}) },
	};
}

export function isTotalsOnly(balance: VacationBalanceView): balance is VacationBalanceTotals {
	return "totalsOnly" in balance;
}

function totalsOnly(balance: VacationBalance): VacationBalanceTotals {
	return {
		totalsOnly: true,
		year: balance.year,
		totalDays: balance.totalDays,
		usedDays: balance.usedDays,
		...(balance.previouslyTakenDays !== undefined
			? { previouslyTakenDays: balance.previouslyTakenDays }
			: {}),
		pendingDays: balance.pendingDays,
		remainingDays: balance.remainingDays,
		overdrawnDays: balance.overdrawnDays,
		...(balance.carryoverDays !== undefined ? { carryoverDays: balance.carryoverDays } : {}),
		...(balance.carryoverExpiryDate ? { carryoverExpiryDate: balance.carryoverExpiryDate } : {}),
		...(balance.carryoverExpiryTimezone
			? { carryoverExpiryTimezone: balance.carryoverExpiryTimezone }
			: {}),
	};
}
