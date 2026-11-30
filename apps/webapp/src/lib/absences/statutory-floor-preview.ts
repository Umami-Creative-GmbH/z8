import "server-only";

import type { db } from "@/db";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { StatutoryFloor } from "./prorated-allowance";
import { loadVacationBalances } from "./vacation-balance-store";
import {
	VacationPolicyConfigurationError,
	writeVacationPolicyAssignment,
} from "./vacation-policy-assignment-write";
import { isAccrualPolicy } from "./vacation-policy-settings";

export interface StatutoryFloorPreview {
	/** The statutory floor of the year after the change; null when none applies. */
	floor: StatutoryFloor | null;
	/** The policy in effect at year-end grants its allowance through accrual (#1106). */
	accrualPolicy: boolean;
}

/** Undoes the previewed assignment write. */
class PreviewRollback extends Error {}

/**
 * The statutory floor (#2137) an employee's custom allowance would have for a year after HR saves
 * an employee policy assignment, for the save warning. It runs the same write as saving (effective
 * from the organization's today) inside a transaction, reads the balance with the normal dated,
 * team and organization default resolution, and rolls the write back. `policyId` null previews
 * clearing the employee's assignment. Null when saving would refuse the assignment.
 */
export async function loadStatutoryFloorPreview(
	database: typeof db,
	input: {
		organizationId: string;
		employeeId: string;
		year: number;
		policyId: string | null;
		/** The user who would save the assignment. */
		createdBy: string;
	},
): Promise<StatutoryFloorPreview | null> {
	const { organizationId, employeeId, year } = input;
	let preview: StatutoryFloorPreview | null = null;
	try {
		await database.transaction(async (tx) => {
			// The same write as saving; nested, so it runs in a savepoint of this transaction.
			await writeVacationPolicyAssignment(tx as unknown as typeof db, {
				organizationId,
				createdBy: input.createdBy,
				policyId: input.policyId,
				employeeId,
				assignmentType: "employee",
			});
			const { balances, policies } = await loadVacationBalances(tx, {
				organizationId,
				employeeIds: [employeeId],
				year,
				timezone: await loadOrganizationTimezone(tx, organizationId),
			});
			const policy = policies.get(employeeId);
			preview = {
				floor: balances.get(employeeId)?.allowance?.statutoryFloor ?? null,
				accrualPolicy: policy ? isAccrualPolicy(policy) : false,
			};
			throw new PreviewRollback();
		});
	} catch (error) {
		if (error instanceof PreviewRollback) return preview;
		// A write saving would refuse has no floor to preview; saving reports the error itself.
		if (error instanceof VacationPolicyConfigurationError) return null;
		throw error;
	}
	return preview;
}
