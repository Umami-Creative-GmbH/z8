import "server-only";
import { and, desc, eq, getTableColumns } from "drizzle-orm";
import { employee, employeeVacationAllowance } from "@/db/schema";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";

/**
 * Sorts an employee's allowance rows for a year, the canonical one first: legacy duplicates can
 * exist, and the most recently updated one counts, the greater id on a tie.
 */
export const canonicalVacationAllowanceOrder = () => [
	desc(employeeVacationAllowance.updatedAt),
	desc(employeeVacationAllowance.id),
];

/**
 * The employee's canonical allowance row for the year. Takes no lock; a writer locks the employee
 * row first.
 */
export async function loadCanonicalVacationAllowance(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; year: number },
): Promise<typeof employeeVacationAllowance.$inferSelect | undefined> {
	// `employee_vacation_allowance` has no organization column: scope through the employee.
	const [canonical] = await database
		.select(getTableColumns(employeeVacationAllowance))
		.from(employeeVacationAllowance)
		.innerJoin(employee, eq(employee.id, employeeVacationAllowance.employeeId))
		.where(
			and(
				eq(employee.organizationId, input.organizationId),
				eq(employeeVacationAllowance.employeeId, input.employeeId),
				eq(employeeVacationAllowance.year, input.year),
			),
		)
		.orderBy(...canonicalVacationAllowanceOrder())
		.limit(1);
	return canonical;
}
