import { loadCurrentRosterIds } from "../../employee-scope";
import type { SundayRestReader } from "../facts";
import type { SundayRestFinding } from "../monitor";
import { judgeSundayRestReviewList } from "../views";
import type { Instant } from "@/lib/datetime/temporal-core";

/**
 * The full findings behind the review list, earliest first, for the monitor suites: what the inbox's
 * items leave out (the admin detail, the summary) is asserted on them. The current roster's, or only
 * `employeeIds`.
 */
export async function reviewedSundayRestFindings(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly employeeIds?: readonly string[];
	},
): Promise<SundayRestFinding[]> {
	const judged = await judgeSundayRestReviewList(db, {
		...input,
		employeeIds:
			input.employeeIds ?? (await loadCurrentRosterIds(db, input.organizationId, input.now)),
	});
	return judged
		.map(({ finding }) => finding)
		.toSorted((a, b) => a.periodStart.localeCompare(b.periodStart) || a.id.localeCompare(b.id));
}
