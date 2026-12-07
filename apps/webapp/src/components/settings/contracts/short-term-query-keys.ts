/**
 * The Employee Detail monitor, scoped to the organization: org admins' monitors carry EUR
 * earnings. `year` null is the organization's current year; without `year` the key is the prefix
 * that invalidates every year of the employee.
 */
export function shortTermMonitorQueryKey(
	organizationId: string,
	employeeId: string,
	year?: number | null,
) {
	const prefix = ["contracts", "short-term", organizationId, employeeId] as const;
	return year === undefined ? prefix : ([...prefix, year] as const);
}
