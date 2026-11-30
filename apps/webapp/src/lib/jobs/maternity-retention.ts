import { db } from "@/db";
import {
	eraseExpiredMaternityProtection,
	loadOrganizationsWithMaternityProtection,
} from "@/lib/statutory/maternity/retention";

/** Counts only: the result is kept with the job's execution. */
export interface MaternityRetentionJobResult {
	readonly organizationsChecked: number;
	/** Employees whose data was erased. */
	readonly erasedCount: number;
	readonly errors: Array<{ organizationId: string; error: string; failedCount?: number }>;
}

/**
 * Erases the maternity protection data whose retention has expired (#2122), in each organization's
 * calendar. One that fails does not keep the others; a rerun takes up what is left.
 */
export async function runMaternityRetentionJob(): Promise<MaternityRetentionJobResult> {
	const organizations = await loadOrganizationsWithMaternityProtection(db);
	const error = "Maternity retention failed";
	const errors: MaternityRetentionJobResult["errors"] = [];
	let erasedCount = 0;
	for (const organizationId of organizations) {
		try {
			const result = await eraseExpiredMaternityProtection(db, { organizationId });
			erasedCount += result.erasedCount;
			if (result.failedCount > 0) {
				errors.push({ organizationId, error, failedCount: result.failedCount });
			}
		} catch {
			errors.push({ organizationId, error });
		}
	}
	return { organizationsChecked: organizations.length, erasedCount, errors };
}
