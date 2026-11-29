import "server-only";

import { parsePlainDate } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { loadLeaveExpiryClassifications } from "../earning-year-leave-store";
import { type EmploymentStint, FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import type { EmployeeVacationPolicyPeriod } from "../vacation-policy-history";
import type { WeightedVacationPolicy } from "../weighted-vacation-policy";
import {
	type AdditionalLeaveEntitlement,
	additionalLeaveForYear,
	type DateSpan,
} from "./additional-leave";
import { loadEmployeesPeriodsBetween } from "./store";

/**
 * Each employee's additional leave for severe disability of the year (#2139), derived at read
 * time from the severe disability records, the employments and the vacation policy periods. Only
 * behind the vacation policy calculation rollout gate and from 2026; only employees with any
 * additional leave are keys. Server-side and without an actor: callers show the component only to
 * the employee and to holders of the severe disability permission (`revealAdditionalLeave`).
 *
 * The German designation is read from the policies' expiry classification (#2057, #2080), the
 * same designation #2135 carries on each allowance rate as `germanStatutoryEntitlement`.
 *
 * Seams for later tickets: days HR states were already granted (#2140) are subtracted from
 * `days` per year; committed years (#2141) never recompute from here, they are reviewed.
 */
export async function loadAdditionalLeave(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		year: number;
		/** `vacationPolicyCalculationsEnabled` for the organization and year. */
		policyCalculationsEnabled: boolean;
		periods: ReadonlyMap<string, readonly EmployeeVacationPolicyPeriod[]>;
		policies: ReadonlyMap<string, WeightedVacationPolicy>;
		employments: ReadonlyMap<string, { employments: readonly EmploymentStint[] }>;
	},
): Promise<Map<string, AdditionalLeaveEntitlement>> {
	const result = new Map<string, AdditionalLeaveEntitlement>();
	if (!input.policyCalculationsEnabled || input.year < FIRST_WORKING_WEEK_YEAR) return result;
	const employeeIds = [...input.policies.keys()];
	const rows = await loadEmployeesPeriodsBetween(database, {
		organizationId: input.organizationId,
		employeeIds,
		from: `${input.year}-01-01`,
		until: `${input.year}-12-31`,
	});
	if (rows.length === 0) return result;
	const statusByEmployee = Map.groupBy(rows, (row) => row.employeeId);
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds: [...statusByEmployee.keys()].flatMap((employeeId) =>
			(input.periods.get(employeeId) ?? []).map((period) => policyIdOf(period)),
		),
	});
	for (const [employeeId, status] of statusByEmployee) {
		const germanPeriods = (input.periods.get(employeeId) ?? []).filter((period) => {
			const policyId = policyIdOf(period);
			return policyId !== undefined && classifications.get(policyId)?.expiryRules === "german";
		});
		const germanDates: DateSpan[] = germanPeriods.map(({ startDate, endDate }) => ({
			startDate,
			endDate,
		}));
		const leave = additionalLeaveForYear({
			year: input.year,
			statusPeriods: status.map((row) => ({
				validFrom: parsePlainDate(row.validFrom),
				validUntil: row.validUntil === null ? null : parsePlainDate(row.validUntil),
			})),
			employments: input.employments.get(employeeId)?.employments ?? [],
			germanDates,
			workingWeeks: input.policies.get(employeeId)?.allowanceRates,
		});
		if (leave && leave.days > 0) {
			const earningPolicy = germanPeriods
				.toSorted((a, b) => a.endDate.localeCompare(b.endDate))
				.at(-1);
			result.set(employeeId, {
				...leave,
				earningPolicyId: earningPolicy ? (policyIdOf(earningPolicy) ?? null) : null,
			});
		}
	}
	return result;
}

/** The resolved policy of a period; none while the period is missing or conflicting. */
function policyIdOf(period: EmployeeVacationPolicyPeriod): string | undefined {
	return period.resolution.status === "resolved" ? period.resolution.policy.id : undefined;
}
