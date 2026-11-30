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
	/**
	 * The viewer holds the severe disability permission, the only right to read the days HR stated
	 * were already granted (#2140). The employee without it learns only that part is included.
	 */
	seesAlreadyGrantedAmount?: boolean;
	/** The employee's additional leave of the year, when they have any. */
	additionalLeave?: Pick<AdditionalLeave, "days" | "rule" | "alreadyGrantedDays">;
};

/**
 * The § 208 line for a viewer who sees components: a line fully offset by already granted days
 * (#2140) stays at 0 days; the stated amount only for a permission holder, otherwise just
 * `partlyAlreadyGranted`.
 */
export function additionalLeaveView(
	leave: Pick<AdditionalLeave, "days" | "rule" | "alreadyGrantedDays">,
	input: { seesAlreadyGrantedAmount?: boolean },
): AdditionalLeave {
	const { days, rule, alreadyGrantedDays } = leave;
	if (!alreadyGrantedDays) return { days, rule };
	return input.seesAlreadyGrantedAmount
		? { days, rule, alreadyGrantedDays }
		: { days, rule, partlyAlreadyGranted: true };
}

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
	return { ...balance, additionalLeave: additionalLeaveView(additionalLeave, input) };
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
