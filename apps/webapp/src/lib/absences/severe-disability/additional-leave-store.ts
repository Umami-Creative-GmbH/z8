import "server-only";

import { parsePlainDate } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { type EmploymentStint, FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import type { EmployeeVacationPolicyPeriod } from "../vacation-policy-history";
import type { WeightedVacationPolicy } from "../weighted-vacation-policy";
import { type AdditionalLeaveEntitlement, additionalLeaveForYear } from "./additional-leave";
import { loadEmployeesPeriodsBetween } from "./store";

/**
 * Each employee's additional leave for severe disability of the year (#2139), derived at read
 * time from the severe disability records, the employments and the vacation policy periods. Only
 * behind the vacation policy calculation rollout gate and from 2026; only employees with any
 * additional leave are keys. Server-side and without an actor: callers show the component only to
 * the employee and to holders of the severe disability permission (`revealAdditionalLeave`).
 *
 * The German designation is #2135's: the allowance rates flagged `germanStatutoryEntitlement`
 * give the designated dates, and the designated policies name the one the days were earned
 * under (the last in the year).
 *
 * Seams for later tickets: days HR states were already granted (#2140) are subtracted from
 * `days` per year; committed years (#2141) never recompute from here, they are reviewed.
 */
export async function loadAdditionalLeave(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		year: number;
		/**
		 * The policies designated for German leave rules, as the store passes them to the weighted
		 * policy; undefined outside the vacation policy calculation rollout gate.
		 */
		germanStatutoryPolicyIds: ReadonlySet<string> | undefined;
		periods: ReadonlyMap<string, readonly EmployeeVacationPolicyPeriod[]>;
		policies: ReadonlyMap<string, WeightedVacationPolicy>;
		employments: ReadonlyMap<string, { employments: readonly EmploymentStint[] }>;
	},
): Promise<Map<string, AdditionalLeaveEntitlement>> {
	const result = new Map<string, AdditionalLeaveEntitlement>();
	const german = input.germanStatutoryPolicyIds;
	if (!german?.size || input.year < FIRST_WORKING_WEEK_YEAR) return result;
	const rows = await loadEmployeesPeriodsBetween(database, {
		organizationId: input.organizationId,
		employeeIds: [...input.policies.keys()],
		from: `${input.year}-01-01`,
		until: `${input.year}-12-31`,
	});
	for (const [employeeId, status] of Map.groupBy(rows, (row) => row.employeeId)) {
		const rates = input.policies.get(employeeId)?.allowanceRates ?? [];
		const leave = additionalLeaveForYear({
			year: input.year,
			statusPeriods: status.map((row) => ({
				validFrom: parsePlainDate(row.validFrom),
				validUntil: row.validUntil === null ? null : parsePlainDate(row.validUntil),
			})),
			employments: input.employments.get(employeeId)?.employments ?? [],
			germanDates: rates
				.filter((rate) => rate.germanStatutoryEntitlement)
				.map(({ startDate, endDate }) => ({ startDate, endDate })),
			workingWeeks: rates,
		});
		if (!leave || leave.days <= 0) continue;
		const earningPolicyId =
			(input.periods.get(employeeId) ?? [])
				.toSorted((a, b) => a.endDate.localeCompare(b.endDate))
				.map((period) => policyIdOf(period))
				.findLast((policyId) => policyId !== undefined && german.has(policyId)) ?? null;
		result.set(employeeId, { ...leave, earningPolicyId });
	}
	return result;
}

/** The resolved policy of a period; none while the period is missing or conflicting. */
function policyIdOf(period: EmployeeVacationPolicyPeriod): string | undefined {
	return period.resolution.status === "resolved" ? period.resolution.policy.id : undefined;
}
