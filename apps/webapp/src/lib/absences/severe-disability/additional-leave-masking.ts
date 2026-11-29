/**
 * The balance a viewer without sight of the additional leave for severe disability gets (#2139):
 * "everyone else sees only totals". The days stay in the totals, so every component such a
 * viewer receives must add up to them without a gap: the days are folded into the entitlement
 * figure they are shown. On an annual policy that is the vacation allowance; on an accrual
 * policy, whose allowance days are 0, the accrual to date. The allowance explanation's full and
 * prorated amounts take the days as well.
 *
 * The balance store returns folded balances and adjustment sums by default; only
 * `revealAdditionalLeave` hands the employee and holders of the severe disability permission the
 * split balance with its own line.
 *
 * Pure and client-safe.
 */

import type { VacationBalance } from "../types";
import type { VacationAdjustmentSums } from "../vacation-adjustments";
import type { AdditionalLeave } from "./additional-leave";

/**
 * What the balance store keeps for a viewer allowed to see an employee's additional leave: the
 * split balance with its line, and the adjustment sums without the fold.
 */
export interface RevealableAdditionalLeave {
	leave: AdditionalLeave;
	balance: VacationBalance;
	adjustments: VacationAdjustmentSums;
}

type Fold = { days: number; accrual: boolean };

const round2 = (value: number) => Math.round(value * 100) / 100;

export function foldAdditionalLeave(balance: VacationBalance, fold: Fold): VacationBalance {
	if (fold.days <= 0) return balance;
	const { allowance } = balance;
	return {
		...balance,
		allowanceDays: fold.accrual ? balance.allowanceDays : round2(balance.allowanceDays + fold.days),
		...(allowance
			? {
					allowance: {
						...allowance,
						fullAllowance: round2(allowance.fullAllowance + fold.days),
						days: round2(allowance.days + fold.days),
						reason:
							allowance.reason.kind === "prorated" && allowance.reason.employments.length
								? {
										...allowance.reason,
										// The latest employment's share, so the shares still add up to the days.
										employments: allowance.reason.employments.map((employment, index, all) =>
											index === all.length - 1
												? { ...employment, days: round2(employment.days + fold.days) }
												: employment,
										),
									}
								: allowance.reason,
					},
				}
			: {}),
	};
}

/** The adjustment sums such a viewer gets: on an accrual policy, the accrual takes the days. */
export function foldAdditionalLeaveIntoAdjustments<Sums extends VacationAdjustmentSums>(
	sums: Sums,
	fold: Fold,
): Sums {
	if (!fold.accrual || fold.days <= 0) return sums;
	return { ...sums, accrual: round2((sums.accrual ?? 0) + fold.days) };
}
