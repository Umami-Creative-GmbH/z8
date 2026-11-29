import { describe, expect, it } from "vitest";
import type { ProratedAllowance } from "@/lib/absences/prorated-allowance";
import { calculateVacationBalance } from "@/lib/absences/vacation-calculator";
import { workingDaysFrom } from "@/lib/absences/working-days";
import {
	getManagerAbsenceCalendar,
	getManagerAbsenceEmployees,
	recordAbsenceForEmployee,
} from "./actions";
import {
	buildCanonicalAbsenceRecordValues,
	buildInaccessibleTeamAbsenceListResult,
	buildManagerAbsenceCalendarDays,
	buildManagerAbsenceRowAbsences,
	clampManagerAbsencePage,
	getAbsenceOverlapConflictMessage,
	isManagerAbsenceMetricSort,
	managerAbsenceAdvisoryLockKey,
	normalizeManagerAbsenceListParams,
	validateManagerAbsenceSickDetail,
	validateRecordAbsenceDateRange,
} from "./manager-absence-action-helpers";
import { calculateManagerAbsenceMetrics } from "./manager-absence-metrics";
import {
	canActorManageTarget,
	canUseManagerAbsencePage,
} from "./manager-absence-permissions";
import type { ManagerAbsenceListParams } from "./manager-absence-types";

/** The manager row metrics over the balance every reader computes (`calculateVacationBalance`). */
function managerMetricsFor(
	input: Omit<
		Parameters<typeof calculateManagerAbsenceMetrics>[0],
		"balance"
	> & {
		allowance:
			| Parameters<typeof calculateVacationBalance>[0]["organizationAllowance"]
			| null;
		employeeAllowance: Parameters<
			typeof calculateVacationBalance
		>[0]["employeeAllowance"];
		proratedAllowance?: ProratedAllowance;
		adjustmentTotal?: number;
	},
) {
	return calculateManagerAbsenceMetrics({
		year: input.year,
		absences: input.absences,
		isWorkingDay: input.isWorkingDay,
		balance: input.allowance
			? calculateVacationBalance({
					organizationAllowance: input.allowance,
					employeeAllowance: input.employeeAllowance,
					allowance: input.proratedAllowance,
					absences: input.absences,
					isWorkingDay: input.isWorkingDay,
					currentDate: new Date("2026-06-01T00:00:00.000Z"),
					year: input.year,
					adjustmentTotal: input.adjustmentTotal,
				})
			: undefined,
	});
}

describe("manager absence server action contracts", () => {
	it("exports the list, calendar, and record actions", () => {
		expect(typeof getManagerAbsenceEmployees).toBe("function");
		expect(typeof getManagerAbsenceCalendar).toBe("function");
		expect(typeof recordAbsenceForEmployee).toBe("function");
	});
});

describe("manager absence server action helpers", () => {
	it("builds visible year-overlapping absence row payloads with sick detail", () => {
		const rows = buildManagerAbsenceRowAbsences(
			[
				{
					id: "absence-sick",
					employeeId: "employee-1",
					startDate: "2026-05-18",
					startPeriod: "full_day",
					endDate: "2026-05-18",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					sickDetail: "child_sick",
					approvedBy: "manager-1",
					approvedAt: new Date("2026-05-18T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-05-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: "#f97316",
						countsAgainstVacation: false,
					},
				},
				{
					id: "absence-old",
					employeeId: "employee-1",
					startDate: "2025-05-18",
					startPeriod: "full_day",
					endDate: "2025-05-18",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					sickDetail: "with_certificate",
					approvedBy: "manager-1",
					approvedAt: new Date("2025-05-18T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2025-05-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Old Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
			],
			2026,
		);

		expect(rows).toEqual([
			{
				id: "absence-sick",
				category: { name: "Sick Leave", type: "sick", color: "#f97316" },
				sickDetail: "child_sick",
			},
		]);
	});

	it("redacts stale sick detail from non-sick absence row payloads", () => {
		const rows = buildManagerAbsenceRowAbsences(
			[
				{
					id: "absence-vacation",
					employeeId: "employee-1",
					startDate: "2026-06-01",
					startPeriod: "full_day",
					endDate: "2026-06-01",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					sickDetail: "with_certificate",
					approvedBy: "manager-1",
					approvedAt: new Date("2026-06-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-05-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
			],
			2026,
		);

		expect(rows[0]?.sickDetail).toBeNull();
	});

	it("groups team calendar absences by selected-year date and clips overlapping ranges", () => {
		const days = buildManagerAbsenceCalendarDays(
			[
				{
					id: "absence-overlap",
					employeeId: "employee-1",
					employeeName: "Ada Lovelace",
					startDate: "2025-12-30",
					startPeriod: "full_day",
					endDate: "2026-01-02",
					endPeriod: "full_day",
					status: "approved",
					category: { name: "Vacation", type: "vacation", color: "#3b82f6" },
				},
			],
			2026,
		);

		expect(days.map((day) => day.date)).toEqual(["2026-01-01", "2026-01-02"]);
		expect(days[0]).toMatchObject({
			date: "2026-01-01",
			approvedCount: 1,
			pendingCount: 0,
			totalCount: 1,
		});
		expect(days[0]?.entries[0]).toMatchObject({
			employeeName: "Ada Lovelace",
			status: "approved",
			category: { name: "Vacation" },
		});
	});

	it("groups approved and pending absences on the same team calendar day", () => {
		const days = buildManagerAbsenceCalendarDays(
			[
				{
					id: "absence-approved",
					employeeId: "employee-1",
					employeeName: "Ada Lovelace",
					startDate: "2026-06-10",
					startPeriod: "full_day",
					endDate: "2026-06-10",
					endPeriod: "full_day",
					status: "approved",
					category: { name: "Vacation", type: "vacation", color: null },
				},
				{
					id: "absence-pending",
					employeeId: "employee-2",
					employeeName: "Grace Hopper",
					startDate: "2026-06-10",
					startPeriod: "full_day",
					endDate: "2026-06-10",
					endPeriod: "full_day",
					status: "pending",
					category: { name: "Training", type: "other", color: "#f59e0b" },
				},
			],
			2026,
		);

		expect(days).toHaveLength(1);
		expect(days[0]).toMatchObject({
			date: "2026-06-10",
			approvedCount: 1,
			pendingCount: 1,
			totalCount: 2,
		});
		expect(days[0]?.entries.map((entry) => entry.employeeName)).toEqual([
			"Ada Lovelace",
			"Grace Hopper",
		]);
	});

	it("normalizes list params to safe server-backed pagination defaults", () => {
		expect(
			normalizeManagerAbsenceListParams({
				search: "  E-123  ",
				page: -2,
				pageSize: 999,
				year: 1999,
			}),
		).toMatchObject({
			search: "E-123",
			page: 1,
			pageSize: 25,
			year: 1999,
		});

		expect(
			normalizeManagerAbsenceListParams({ page: 2, pageSize: 50 }),
		).toMatchObject({
			page: 2,
			pageSize: 50,
		});

		expect(
			normalizeManagerAbsenceListParams({
				teamId: "  team-1  ",
				sort: "usedVacationDays",
				direction: "desc",
			}),
		).toMatchObject({
			teamId: "team-1",
			sort: "usedVacationDays",
			direction: "desc",
		});

		expect(
			normalizeManagerAbsenceListParams({
				teamId: "   ",
				sort: "not-a-sort-key",
				direction: "sideways",
			} as Partial<ManagerAbsenceListParams>),
		).toMatchObject({
			teamId: null,
			sort: "employee",
			direction: "asc",
		});
	});

	it("validates record absence duration ranges", () => {
		expect(
			validateRecordAbsenceDateRange({
				startDate: "2026-04-10",
				startPeriod: "full_day",
				endDate: "2026-04-09",
				endPeriod: "full_day",
			}),
		).toBe("Start date must be before end date");

		expect(
			validateRecordAbsenceDateRange({
				startDate: "2026-04-10",
				startPeriod: "full_day",
				endDate: "",
				endPeriod: "full_day",
				durationKind: "full_day",
			}),
		).toBeNull();

		expect(
			validateRecordAbsenceDateRange({
				startDate: "2026-04-10",
				startPeriod: "am",
				endDate: "2026-04-10",
				endPeriod: "am",
				durationKind: "partial_day",
				startTime: "13:00",
				endTime: "09:00",
			}),
		).toBe(
			"Enter an end time after the start time, or choose the next end date for an overnight absence.",
		);
	});

	it("keeps legacy period-only partial-day ranges valid without explicit times", () => {
		expect(
			validateRecordAbsenceDateRange({
				categoryId: "category-1",
				startDate: "2026-04-10",
				startPeriod: "pm",
				endDate: "2026-04-10",
				endPeriod: "pm",
				durationKind: undefined,
				startTime: "",
				endTime: "",
			}),
		).toBeNull();
	});

	it("rejects same-day legacy pm to am manager ranges", () => {
		expect(
			validateRecordAbsenceDateRange({
				categoryId: "category-1",
				startDate: "2026-04-10",
				startPeriod: "pm",
				endDate: "2026-04-10",
				endPeriod: "am",
				durationKind: undefined,
				startTime: "",
				endTime: "",
			}),
		).toBe(
			"Cannot end in the morning if starting in the afternoon on the same day",
		);
	});

	it("builds approved canonical absence record values", () => {
		const values = buildCanonicalAbsenceRecordValues({
			organizationId: "org-1",
			employeeId: "employee-1",
			categoryId: "category-1",
			startDate: "2026-04-10",
			startPeriod: "pm",
			endDate: "2026-04-10",
			endPeriod: "pm",
			countsAgainstVacation: true,
			createdBy: "user-1",
		});

		expect(values.timeRecord).toMatchObject({
			organizationId: "org-1",
			employeeId: "employee-1",
			recordKind: "absence",
			approvalState: "approved",
			origin: "manual",
			createdBy: "user-1",
			updatedBy: "user-1",
		});
		expect(values.timeRecord.durationMinutes).toBe(719);
		expect(values.timeRecordAbsence).toEqual({
			organizationId: "org-1",
			recordKind: "absence",
			absenceCategoryId: "category-1",
			startPeriod: "pm",
			endPeriod: "pm",
			countsAgainstVacation: true,
		});
	});

	it("builds approved canonical absence record values for explicit overnight partial-day times", () => {
		const values = buildCanonicalAbsenceRecordValues({
			organizationId: "org-1",
			employeeId: "employee-1",
			categoryId: "category-1",
			startDate: "2026-05-15",
			startPeriod: "am",
			endDate: "2026-05-16",
			endPeriod: "am",
			durationKind: "partial_day",
			startTime: "22:00",
			endTime: "02:00",
			countsAgainstVacation: true,
			createdBy: "user-1",
		});

		expect(values.timeRecord.startAt.toISOString()).toBe(
			"2026-05-15T22:00:00.000Z",
		);
		expect(values.timeRecord.endAt.toISOString()).toBe(
			"2026-05-16T02:00:00.000Z",
		);
		expect(values.timeRecord.durationMinutes).toBe(240);
		expect(values.timeRecordAbsence).toMatchObject({
			startPeriod: "am",
			endPeriod: "am",
		});
	});

	it("uses deterministic employee advisory lock keys and conflict messages", () => {
		expect(managerAbsenceAdvisoryLockKey("employee-1")).toBe(
			"manager_absence:employee-1",
		);
		expect(getAbsenceOverlapConflictMessage("pending")).toBe(
			"Absence request overlaps with an existing pending request",
		);
		expect(getAbsenceOverlapConflictMessage("approved")).toBe(
			"Absence request overlaps with an existing approved absence",
		);
	});

	it("clamps requested pages after total rows are known", () => {
		expect(
			clampManagerAbsencePage({ requestedPage: 4, pageSize: 10, total: 21 }),
		).toBe(3);
		expect(
			clampManagerAbsencePage({ requestedPage: 2, pageSize: 10, total: 0 }),
		).toBe(1);
	});

	it("clears inaccessible team selections while preserving visible metadata", () => {
		const normalized = normalizeManagerAbsenceListParams({
			page: 3,
			pageSize: 10,
			year: 2026,
			teamId: "hidden-team",
			sort: "sickDays",
			direction: "desc",
		});

		expect(
			buildInaccessibleTeamAbsenceListResult(normalized, [
				{ id: "team-ops", name: "Operations" },
			]),
		).toEqual({
			rows: [],
			teams: [{ id: "team-ops", name: "Operations" }],
			total: 0,
			page: 1,
			pageSize: 10,
			year: 2026,
			teamId: null,
			sort: "sickDays",
			direction: "desc",
			pageCount: 0,
		});
	});

	it("classifies metric sorts separately from database-pageable sorts", () => {
		expect(isManagerAbsenceMetricSort("vacationAllowance")).toBe(true);
		expect(isManagerAbsenceMetricSort("usedVacationDays")).toBe(true);
		expect(isManagerAbsenceMetricSort("pendingVacationDays")).toBe(true);
		expect(isManagerAbsenceMetricSort("remainingVacationDays")).toBe(true);
		expect(isManagerAbsenceMetricSort("sickDays")).toBe(true);
		expect(isManagerAbsenceMetricSort("employee")).toBe(false);
		expect(isManagerAbsenceMetricSort("team")).toBe(false);
	});
});

describe("manager sick absence detail validation", () => {
	it("requires sick detail for manager-recorded sick absence", () => {
		expect(
			validateManagerAbsenceSickDetail({
				categoryType: "sick",
				sickDetail: undefined,
			}),
		).toBe("Sick detail is required for sick absences");
	});

	it("rejects sick detail for manager-recorded vacation", () => {
		expect(
			validateManagerAbsenceSickDetail({
				categoryType: "vacation",
				sickDetail: "with_certificate",
			}),
		).toBe("Sick detail can only be used for sick absences");
	});
});

describe("manager absence permissions", () => {
	it("allows managers to manage assigned employees", () => {
		expect(
			canActorManageTarget({
				actor: { id: "manager-1", role: "manager", organizationId: "org-1" },
				target: { id: "employee-1", organizationId: "org-1", isActive: true },
				managerIdsForTarget: ["manager-1"],
			}),
		).toBe(true);
	});

	it("blocks managers from unmanaged employees", () => {
		expect(
			canActorManageTarget({
				actor: { id: "manager-1", role: "manager", organizationId: "org-1" },
				target: { id: "employee-1", organizationId: "org-1", isActive: true },
				managerIdsForTarget: ["manager-2"],
			}),
		).toBe(false);
	});

	it("allows admins to manage active employees in the same organization", () => {
		expect(
			canActorManageTarget({
				actor: { id: "admin-1", role: "admin", organizationId: "org-1" },
				target: { id: "employee-1", organizationId: "org-1", isActive: true },
				managerIdsForTarget: [],
			}),
		).toBe(true);
	});

	it("blocks employees from managing active same-organization targets", () => {
		expect(
			canActorManageTarget({
				actor: { id: "employee-1", role: "employee", organizationId: "org-1" },
				target: { id: "employee-2", organizationId: "org-1", isActive: true },
				managerIdsForTarget: [],
			}),
		).toBe(false);
	});

	it("blocks cross-organization and inactive targets", () => {
		expect(
			canActorManageTarget({
				actor: { id: "admin-1", role: "admin", organizationId: "org-1" },
				target: { id: "employee-1", organizationId: "org-2", isActive: true },
				managerIdsForTarget: [],
			}),
		).toBe(false);

		expect(
			canActorManageTarget({
				actor: { id: "admin-1", role: "admin", organizationId: "org-1" },
				target: { id: "employee-1", organizationId: "org-1", isActive: false },
				managerIdsForTarget: [],
			}),
		).toBe(false);
	});

	it("allows only managers and admins to open the page", () => {
		expect(canUseManagerAbsencePage("admin")).toBe(true);
		expect(canUseManagerAbsencePage("manager")).toBe(true);
		expect(canUseManagerAbsencePage("employee")).toBe(false);
	});
});

describe("manager absence metrics", () => {
	it("includes vacation adjustments in the allowance and remaining days (#1105)", () => {
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			adjustmentTotal: -5,
			absences: [
				{
					id: "vacation-approved",
					employeeId: "employee-1",
					startDate: "2026-02-02",
					startPeriod: "full_day",
					endDate: "2026-02-03",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
			],
		});

		expect(metrics).toMatchObject({
			vacationAllowance: 25,
			usedVacationDays: 2,
			remainingVacationDays: 23,
		});
	});

	it("clips vacation and sick metrics to absences overlapping the selected year", () => {
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			absences: [
				{
					id: "vacation-approved-from-previous-year",
					employeeId: "employee-1",
					startDate: "2025-12-29",
					startPeriod: "full_day",
					endDate: "2026-01-02",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
				{
					id: "vacation-pending-into-next-year",
					employeeId: "employee-1",
					startDate: "2026-12-31",
					startPeriod: "full_day",
					endDate: "2027-01-04",
					endPeriod: "full_day",
					status: "pending",
					notes: null,
					approvedBy: null,
					approvedAt: null,
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
				{
					id: "sick-approved-from-previous-year",
					employeeId: "employee-1",
					startDate: "2025-12-30",
					startPeriod: "full_day",
					endDate: "2026-01-05",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
				{
					id: "sick-approved-into-next-year",
					employeeId: "employee-1",
					startDate: "2026-12-30",
					startPeriod: "full_day",
					endDate: "2027-01-05",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
			],
		});

		expect(metrics).toEqual({
			vacationAllowance: 30,
			usedVacationDays: 2,
			pendingVacationDays: 1,
			remainingVacationDays: 27,
			overdrawnVacationDays: 0,
			sickDays: 5,
		});
	});

	it("calculates vacation and sick metrics for the selected year", () => {
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			absences: [
				{
					id: "vacation-approved",
					employeeId: "employee-1",
					startDate: "2026-02-02",
					startPeriod: "full_day",
					endDate: "2026-02-03",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
				{
					id: "vacation-pending",
					employeeId: "employee-1",
					startDate: "2026-03-02",
					startPeriod: "full_day",
					endDate: "2026-03-02",
					endPeriod: "full_day",
					status: "pending",
					notes: null,
					approvedBy: null,
					approvedAt: null,
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
				{
					id: "sick-approved",
					employeeId: "employee-1",
					startDate: "2026-04-06",
					startPeriod: "full_day",
					endDate: "2026-04-06",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
				{
					id: "sick-approved-previous-year",
					employeeId: "employee-1",
					startDate: "2025-04-07",
					startPeriod: "full_day",
					endDate: "2025-04-07",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2025-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2025-01-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
			],
		});

		expect(metrics).toEqual({
			vacationAllowance: 30,
			usedVacationDays: 2,
			pendingVacationDays: 1,
			remainingVacationDays: 27,
			overdrawnVacationDays: 0,
			sickDays: 1,
		});
	});

	it("calculates half-day sick metrics", () => {
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			absences: [
				{
					id: "sick-half-day",
					employeeId: "employee-1",
					startDate: "2026-05-04",
					startPeriod: "am",
					endDate: "2026-05-04",
					endPeriod: "am",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
			],
		});

		expect(metrics).toEqual({
			vacationAllowance: 30,
			usedVacationDays: 0,
			pendingVacationDays: 0,
			remainingVacationDays: 30,
			overdrawnVacationDays: 0,
			sickDays: 0.5,
		});
	});

	it("calculates legacy-compatible explicit overnight partial-day metrics as a half day", () => {
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			absences: [
				{
					id: "vacation-overnight-partial",
					employeeId: "employee-1",
					startDate: "2026-05-15",
					startPeriod: "am",
					endDate: "2026-05-15",
					endPeriod: "am",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
			],
		});

		expect(metrics).toEqual({
			vacationAllowance: 30,
			usedVacationDays: 0.5,
			pendingVacationDays: 0,
			remainingVacationDays: 29.5,
			overdrawnVacationDays: 0,
			sickDays: 0,
		});
	});

	it("returns unavailable vacation metrics without an allowance while retaining sick metrics", () => {
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: null,
			employeeAllowance: null,
			absences: [
				{
					id: "sick-without-allowance",
					employeeId: "employee-1",
					startDate: "2026-06-01",
					startPeriod: "full_day",
					endDate: "2026-06-01",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						countsAgainstVacation: false,
					},
				},
			],
		});

		expect(metrics).toEqual({
			vacationAllowance: null,
			usedVacationDays: null,
			pendingVacationDays: null,
			remainingVacationDays: null,
			overdrawnVacationDays: null,
			sickDays: 1,
		});
	});

	it("shows vacation taken beyond a prorated allowance as overdrawn, with the explanation (#1111)", () => {
		const proratedAllowance = {
			fullAllowance: 30,
			days: 2,
			reason: {
				kind: "prorated" as const,
				cappedAtFullAllowance: false,
				employments: [
					{
						kind: "start" as const,
						startDate: "2026-11-15",
						lastWorkingDay: null,
						employmentMonths: 1,
						days: 2.5,
						floorApplied: false,
						floorEligible: false,
						statutoryDays: 2.5,
					},
				],
			},
		};
		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			proratedAllowance,
			absences: [
				{
					id: "vacation-beyond-allowance",
					employeeId: "employee-1",
					// Mon 30 Nov to Thu 3 Dec 2026: 4 working days.
					startDate: "2026-11-30",
					startPeriod: "full_day",
					endDate: "2026-12-03",
					endPeriod: "full_day",
					status: "approved",
					notes: null,
					approvedBy: "manager-1",
					approvedAt: new Date("2026-01-01T00:00:00.000Z"),
					rejectionReason: null,
					createdAt: new Date("2026-01-01T00:00:00.000Z"),
					category: {
						id: "category-vacation",
						name: "Vacation",
						type: "vacation",
						color: null,
						countsAgainstVacation: true,
					},
				},
			],
		});

		expect(metrics).toMatchObject({
			vacationAllowance: 2,
			usedVacationDays: 4,
			remainingVacationDays: 0,
			overdrawnVacationDays: 2,
			proratedAllowance,
		});
	});
});

describe("manager vacation holiday recovery", () => {
	it.each(["approved", "pending"] as const)(
		"excludes Silvester from existing %s requests",
		(status) => {
			const metrics = managerMetricsFor({
				year: 2026,
				allowance: {
					defaultAnnualDays: "30",
					accrualType: "annual",
					allowCarryover: false,
					maxCarryoverDays: null,
					carryoverExpiryMonths: null,
				},
				employeeAllowance: null,
				absences: [
					{
						id: "existing",
						employeeId: "employee-1",
						startDate: "2026-12-28",
						startPeriod: "full_day",
						endDate: "2026-12-31",
						endPeriod: "full_day",
						status,
						notes: null,
						sickDetail: null,
						approvedBy: null,
						approvedAt: null,
						rejectionReason: null,
						createdAt: new Date("2026-10-05T00:00:00Z"),
						category: {
							id: "vacation",
							name: "Vacation",
							type: "vacation",
							color: null,
							countsAgainstVacation: true,
						},
					},
				],
				isWorkingDay: workingDaysFrom({
					assignments: [],
					holidays: [
						{
							id: "silvester",
							name: "Silvester",
							categoryId: "company",
							startDate: new Date("2026-12-31T00:00:00Z"),
							endDate: new Date("2026-12-31T00:00:00Z"),
						},
					],
				}),
			});
			expect(metrics.remainingVacationDays).toBe(27);
			expect(metrics.usedVacationDays + metrics.pendingVacationDays).toBe(3);
		},
	);
});

describe("manager absence metrics on working days (#979)", () => {
	it("counts vacation and sick days on the employee's working days", () => {
		const absence = (id: string, type: "vacation" | "sick") => ({
			id,
			employeeId: "employee-1",
			// Monday 12 to Sunday 18 October 2026.
			startDate: type === "vacation" ? "2026-10-12" : "2026-10-19",
			startPeriod: "full_day" as const,
			endDate: type === "vacation" ? "2026-10-18" : "2026-10-25",
			endPeriod: "full_day" as const,
			status: "approved" as const,
			notes: null,
			sickDetail: null,
			approvedBy: null,
			approvedAt: null,
			rejectionReason: null,
			createdAt: new Date("2026-10-05T00:00:00Z"),
			category: {
				id: type,
				name: type,
				type,
				color: null,
				countsAgainstVacation: type === "vacation",
			},
		});

		const metrics = managerMetricsFor({
			year: 2026,
			allowance: {
				defaultAnnualDays: "30",
				accrualType: "annual",
				allowCarryover: false,
				maxCarryoverDays: null,
				carryoverExpiryMonths: null,
			},
			employeeAllowance: null,
			absences: [absence("vacation", "vacation"), absence("sick", "sick")],
			isWorkingDay: (day) => day.dayOfWeek <= 4,
		});

		expect(metrics.usedVacationDays).toBe(4);
		expect(metrics.sickDays).toBe(4);
		expect(metrics.remainingVacationDays).toBe(26);
	});
});
