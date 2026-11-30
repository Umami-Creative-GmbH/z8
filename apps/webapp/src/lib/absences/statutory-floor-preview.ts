import "server-only";

import { and, eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { vacationAllowance } from "@/db/schema";
import {
	type AbsenceDaysDatabase,
	loadWorkingWeekPeriodsForEmployees,
} from "./absence-days-resolver";
import { loadLeaveExpiryClassifications } from "./earning-year-leave-store";
import type { StatutoryFloor } from "./prorated-allowance";
import { loadProratedVacationAllowances } from "./prorated-allowance-store";
import { vacationPolicyCalculationsEnabled } from "./vacation-policy-rollout";
import { isAccrualPolicy } from "./vacation-policy-settings";
import { loadCompanyDefaultVacationPolicy } from "./vacation-policy-store";
import { resolveWeightedVacationPolicy } from "./weighted-vacation-policy";

export interface StatutoryFloorPreview {
	/** The statutory floor of the year under the policy; null when none applies. */
	floor: StatutoryFloor | null;
	/** The policy grants its allowance monthly or biweekly through accrual (#1106). */
	accrualPolicy: boolean;
}

/**
 * The statutory floor (#2137) an employee's custom allowance would have under a vacation policy
 * for the whole year, before HR saves an assignment: the policy's statutory minimum and German
 * designation, the employee's birthday, employments and working weeks, behind the rollout gate.
 * `policyId` null previews the company default policy; team defaults are not considered. For the
 * save warning only: the balance always resolves the stored assignments.
 */
export async function loadStatutoryFloorPreview(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; year: number; policyId: string | null },
): Promise<StatutoryFloorPreview | null> {
	const { organizationId, employeeId, year } = input;
	// One after another: `database` may be one connection.
	const policy = input.policyId
		? await database.query.vacationAllowance.findFirst({
				where: and(
					eq(vacationAllowance.id, input.policyId),
					eq(vacationAllowance.organizationId, organizationId),
					eq(vacationAllowance.isActive, true),
				),
			})
		: await loadCompanyDefaultVacationPolicy(database, { organizationId, year });
	if (!policy) return null;
	const accrualPolicy = isAccrualPolicy(policy);
	if (!(await vacationPolicyCalculationsEnabled(database, organizationId, year)))
		return { floor: null, accrualPolicy };

	const startDate = Temporal.PlainDate.from({ year, month: 1, day: 1 }).toString();
	const endDate = Temporal.PlainDate.from({ year, month: 12, day: 31 }).toString();
	const classification = (
		await loadLeaveExpiryClassifications(database, { organizationId, policyIds: [policy.id] })
	).get(policy.id);
	const workingWeeks = await loadWorkingWeekPeriodsForEmployees(database, {
		organizationId,
		employeeIds: [employeeId],
		startDate,
		endDate,
	});
	const { policy: weighted } = resolveWeightedVacationPolicy(
		[{ startDate, endDate, resolution: { status: "resolved", policy, source: "employee" } }],
		{
			year,
			workingWeeks: workingWeeks.get(employeeId),
			germanStatutoryPolicyIds: new Set(
				classification?.expiryRules === "german" ? [policy.id] : [],
			),
		},
	);
	if (!weighted) return { floor: null, accrualPolicy };
	const allowances = await loadProratedVacationAllowances(database, {
		organizationId,
		employeeIds: [employeeId],
		year,
		policies: new Map([[employeeId, weighted]]),
		overrides: new Map(),
	});
	return { floor: allowances.get(employeeId)?.statutoryFloor ?? null, accrualPolicy };
}
