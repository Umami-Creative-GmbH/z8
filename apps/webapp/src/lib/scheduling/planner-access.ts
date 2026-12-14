import type { employee } from "@/db/schema";

type EmployeeRole = (typeof employee.$inferSelect)["role"];

const PLANNER_ROLES: ReadonlySet<EmployeeRole | undefined> = new Set(["manager", "admin"]);

/** Whether the role plans shifts and so sees other employees' shifts in the schedule. */
export function isPlannerRole(role: EmployeeRole | undefined): boolean {
	return PLANNER_ROLES.has(role);
}

/** The schedule opened on one employee's shift, for viewers who plan shifts; null for others. */
export function plannerShiftHref(
	viewer: { role?: EmployeeRole },
	shift: { employeeId: string; date: string },
): string | null {
	if (!isPlannerRole(viewer.role)) return null;
	return `/scheduling?${new URLSearchParams({ employeeId: shift.employeeId, date: shift.date })}`;
}
