/**
 * Vacation Queries
 *
 * Database query functions for vacation allowance, balance, and carryover management.
 */

import { and, asc, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { db } from "@/db";
import { organization, user } from "@/db/auth-schema";
import {
	absenceCategory,
	absenceEntry,
	employee,
	employeeVacationAllowance,
	type VacationAdjustmentKind,
	vacationAdjustment,
	vacationAllowance,
} from "@/db/schema";
import {
	clipAbsenceDayRange,
	countAbsenceDays,
	type IsWorkingDay,
	mondayToFriday,
} from "@/lib/absences/absence-days";
import { getAbsenceDaysByAbsenceId, loadWorkingDays } from "@/lib/absences/absence-days-resolver";
import { calculateCarryoverExpiryDate } from "@/lib/absences/date-utils";
import type { DayPeriod } from "@/lib/absences/types";
import { establishedExpiry } from "@/lib/absences/earning-year-leave";
import {
	loadCarriedEarningYearLeave,
	legacyCarryoverFollowsPolicyTerms,
	type StoredEarningYearLeave,
} from "@/lib/absences/earning-year-leave-store";
import { loadFrozenCarryoverTerms } from "@/lib/absences/vacation-carryover-terms";
import { loadCompanyDefaultVacationPolicy } from "@/lib/absences/vacation-policy-store";
import { dateFromInstant, instantFromDate } from "@/lib/datetime/temporal-core";

export interface VacationAllowanceRecord {
	id: string;
	organizationId: string;
	name: string;
	startDate: string; // YYYY-MM-DD
	validUntil: string | null; // YYYY-MM-DD or null if active
	isCompanyDefault: boolean;
	isActive: boolean;
	defaultAnnualDays: string;
	allowCarryover: boolean;
	maxCarryoverDays: string | null;
	carryoverExpiryMonths: number | null;
	accrualType: "annual" | "monthly" | "biweekly";
	accrualStartMonth: number;
	prorateInStartAndExitYear: boolean;
	statutoryMinimumDays: string;
	createdAt: Date;
	updatedAt: Date;
	createdBy: string;
}

export interface EmployeeVacationAllowanceRecord {
	id: string;
	employeeId: string;
	year: number;
	customAnnualDays: string | null;
	customCarryoverDays: string | null;
	createdAt: Date;
	updatedAt: Date;
}

export interface VacationTakenResult {
	/** The employee's working days in the year. */
	isWorkingDay: IsWorkingDay;
	totalDays: number;
	entries: Array<{
		id: string;
		startDate: string; // YYYY-MM-DD
		startPeriod: DayPeriod;
		endDate: string; // YYYY-MM-DD
		endPeriod: DayPeriod;
		status: string;
		days: number;
	}>;
}

export interface CarryoverBalanceResult {
	balance: number;
	expiresAt: Date | null;
	isExpired: boolean;
}

export interface PendingVacationRequest {
	id: string;
	employeeId: string;
	employeeName: string;
	startDate: string; // YYYY-MM-DD
	startPeriod: DayPeriod;
	endDate: string; // YYYY-MM-DD
	endPeriod: DayPeriod;
	days: number;
	notes: string | null;
	createdAt: Date;
}

// ============================================
// Date-Based Policy Queries
// ============================================

/**
 * Get all vacation policies for an organization, ordered by startDate descending
 */
export async function getAllVacationPolicies(
	organizationId: string,
): Promise<VacationAllowanceRecord[]> {
	const results = await db.query.vacationAllowance.findMany({
		where: and(
			eq(vacationAllowance.organizationId, organizationId),
			eq(vacationAllowance.isActive, true),
		),
		orderBy: desc(vacationAllowance.startDate),
	});

	return results as VacationAllowanceRecord[];
}

/**
 * Get the current company default policy for an organization
 * Returns the active policy where isCompanyDefault=true and validUntil is null or in the future
 */
export async function getCompanyDefaultPolicy(
	organizationId: string,
	asOfDate: string = new Date().toISOString().split("T")[0],
): Promise<VacationAllowanceRecord | null> {
	const result = await db.query.vacationAllowance.findFirst({
		where: and(
			eq(vacationAllowance.organizationId, organizationId),
			eq(vacationAllowance.isCompanyDefault, true),
			eq(vacationAllowance.isActive, true),
			lte(vacationAllowance.startDate, asOfDate),
			or(isNull(vacationAllowance.validUntil), gte(vacationAllowance.validUntil, asOfDate)),
		),
		orderBy: desc(vacationAllowance.startDate),
	});

	return result as VacationAllowanceRecord | null;
}

/**
 * Get the next scheduled company default policy (starts in the future)
 */
export async function getNextCompanyDefaultPolicy(
	organizationId: string,
	asOfDate: string = new Date().toISOString().split("T")[0],
): Promise<VacationAllowanceRecord | null> {
	const result = await db.query.vacationAllowance.findFirst({
		where: and(
			eq(vacationAllowance.organizationId, organizationId),
			eq(vacationAllowance.isCompanyDefault, true),
			eq(vacationAllowance.isActive, true),
			// Starts after today
			sql`${vacationAllowance.startDate} > ${asOfDate}`,
		),
		orderBy: asc(vacationAllowance.startDate),
	});

	return result as VacationAllowanceRecord | null;
}

/**
 * Get a policy that is active at a specific date
 */
export async function getActivePolicyForDate(
	organizationId: string,
	date: string, // YYYY-MM-DD
): Promise<VacationAllowanceRecord | null> {
	const result = await db.query.vacationAllowance.findFirst({
		where: and(
			eq(vacationAllowance.organizationId, organizationId),
			eq(vacationAllowance.isActive, true),
			lte(vacationAllowance.startDate, date),
			or(isNull(vacationAllowance.validUntil), gte(vacationAllowance.validUntil, date)),
		),
		orderBy: desc(vacationAllowance.startDate),
	});

	return result as VacationAllowanceRecord | null;
}

/**
 * Get all policies that were active at any point in a date range
 * Used for calculating balance across policy changes
 */
export async function getPoliciesInDateRange(
	organizationId: string,
	startDate: string, // YYYY-MM-DD
	endDate: string, // YYYY-MM-DD
): Promise<VacationAllowanceRecord[]> {
	const results = await db.query.vacationAllowance.findMany({
		where: and(
			eq(vacationAllowance.organizationId, organizationId),
			eq(vacationAllowance.isActive, true),
			// Policy started before range ended
			lte(vacationAllowance.startDate, endDate),
			// Policy ended after range started (or hasn't ended)
			or(isNull(vacationAllowance.validUntil), gte(vacationAllowance.validUntil, startDate)),
		),
		orderBy: asc(vacationAllowance.startDate),
	});

	return results as VacationAllowanceRecord[];
}

/**
 * Get a policy by ID
 */
export async function getVacationPolicyById(
	policyId: string,
): Promise<VacationAllowanceRecord | null> {
	const result = await db.query.vacationAllowance.findFirst({
		where: eq(vacationAllowance.id, policyId),
	});

	return result as VacationAllowanceRecord | null;
}

/**
 * The organization's vacation policy for a calendar year, as every vacation balance reader
 * resolves it (`loadCompanyDefaultVacationPolicy`): the company default in effect during the
 * year with the newest start.
 */
export async function getVacationAllowance(
	organizationId: string,
	year: number,
): Promise<VacationAllowanceRecord | null> {
	const policy = await loadCompanyDefaultVacationPolicy(db, {
		organizationId,
		year,
	});
	return (policy as VacationAllowanceRecord | undefined) ?? null;
}

/**
 * @deprecated Use getPoliciesInDateRange instead
 * Get vacation allowance for multiple years (for carryover calculations)
 */
export async function getVacationAllowanceRange(
	organizationId: string,
	startYear: number,
	endYear: number,
): Promise<VacationAllowanceRecord[]> {
	const startDate = `${startYear}-01-01`;
	const endDate = `${endYear}-12-31`;
	return getPoliciesInDateRange(organizationId, startDate, endDate);
}

/**
 * Get employee-specific vacation allowance override
 */
export async function getEmployeeVacationAllowance(
	employeeId: string,
	year: number,
): Promise<EmployeeVacationAllowanceRecord | null> {
	const result = await db.query.employeeVacationAllowance.findFirst({
		where: and(
			eq(employeeVacationAllowance.employeeId, employeeId),
			eq(employeeVacationAllowance.year, year),
		),
		orderBy: [desc(employeeVacationAllowance.updatedAt), desc(employeeVacationAllowance.id)],
	});

	return result as EmployeeVacationAllowanceRecord | null;
}

/**
 * Get all employee vacation allowances for an organization and year
 */
export async function getAllEmployeeVacationAllowances(
	organizationId: string,
	year: number,
): Promise<
	(EmployeeVacationAllowanceRecord & {
		employeeName: string | null;
		employeeFirstName: string | null;
		employeeLastName: string | null;
	})[]
> {
	const results = await db
		.select({
			id: employeeVacationAllowance.id,
			employeeId: employeeVacationAllowance.employeeId,
			year: employeeVacationAllowance.year,
			customAnnualDays: employeeVacationAllowance.customAnnualDays,
			customCarryoverDays: employeeVacationAllowance.customCarryoverDays,
			createdAt: employeeVacationAllowance.createdAt,
			updatedAt: employeeVacationAllowance.updatedAt,
			employeeName: sql<
				string | null
			>`COALESCE(NULLIF(concat_ws(' ', ${user.firstName}, ${user.lastName}), ''), ${user.name}, ${user.email})`,
			employeeFirstName: user.firstName,
			employeeLastName: user.lastName,
		})
		.from(employeeVacationAllowance)
		.innerJoin(employee, eq(employeeVacationAllowance.employeeId, employee.id))
		.innerJoin(user, eq(employee.userId, user.id))
		.where(
			and(eq(employee.organizationId, organizationId), eq(employeeVacationAllowance.year, year)),
		);

	return results as (EmployeeVacationAllowanceRecord & {
		employeeName: string | null;
		employeeFirstName: string | null;
		employeeLastName: string | null;
	})[];
}

/**
 * Writes the given amounts to the employee's canonical allowance row for the year, or inserts one.
 *
 * Serialises with every other allowance writer on the organization-scoped `employee` row lock,
 * then re-reads the canonical row (`updated_at desc, id desc`) under it. Only the given fields
 * change, so a concurrent editor's amount is never copied back from an earlier read. Given no
 * amount, it writes nothing and returns the canonical row as stored, or null without one.
 */
export async function upsertEmployeeVacationAllowance(input: {
	organizationId: string;
	employeeId: string;
	year: number;
	customAnnualDays?: number | null;
	customCarryoverDays?: number | null;
}): Promise<EmployeeVacationAllowanceRecord | null> {
	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select({ id: employee.id })
			.from(employee)
			.where(
				and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
			)
			.for("update");
		if (!locked) throw new Error("Employee not found");

		const [existing] = await tx
			.select()
			.from(employeeVacationAllowance)
			.where(
				and(
					eq(employeeVacationAllowance.employeeId, input.employeeId),
					eq(employeeVacationAllowance.year, input.year),
				),
			)
			.orderBy(desc(employeeVacationAllowance.updatedAt), desc(employeeVacationAllowance.id))
			.limit(1);

		const given = {
			...(input.customAnnualDays != null && {
				customAnnualDays: input.customAnnualDays.toString(),
			}),
			...(input.customCarryoverDays != null && {
				customCarryoverDays: input.customCarryoverDays.toString(),
			}),
		};
		// An empty update would still bump `updated_at` and so reorder the canonical row.
		if (Object.keys(given).length === 0) return existing ?? null;

		if (existing) {
			const [updated] = await tx
				.update(employeeVacationAllowance)
				.set(given)
				.where(eq(employeeVacationAllowance.id, existing.id))
				.returning();
			return updated as EmployeeVacationAllowanceRecord;
		}

		const [created] = await tx
			.insert(employeeVacationAllowance)
			.values({ employeeId: input.employeeId, year: input.year, ...given })
			.returning();
		return created as EmployeeVacationAllowanceRecord;
	});
}

/**
 * Get vacation days taken by an employee in a specific year
 */
export async function getVacationTakenInYear(
	employeeId: string,
	year: number,
	options: { includePending?: boolean } = {},
): Promise<VacationTakenResult> {
	const startOfYear = `${year}-01-01`;
	const endOfYear = `${year}-12-31`;

	const emp = await db.query.employee.findFirst({
		where: eq(employee.id, employeeId),
	});
	if (!emp) return { totalDays: 0, entries: [], isWorkingDay: mondayToFriday };
	const [entries, isWorkingDay] = await Promise.all([
		db
			.select({
				id: absenceEntry.id,
				startDate: absenceEntry.startDate,
				startPeriod: absenceEntry.startPeriod,
				endDate: absenceEntry.endDate,
				endPeriod: absenceEntry.endPeriod,
				status: absenceEntry.status,
				countsAgainstVacation: absenceCategory.countsAgainstVacation,
			})
			.from(absenceEntry)
			.innerJoin(absenceCategory, eq(absenceEntry.categoryId, absenceCategory.id))
			.where(
				and(
					eq(absenceEntry.employeeId, employeeId),
					or(
						isNull(absenceEntry.organizationId),
						eq(absenceEntry.organizationId, emp.organizationId),
					),
					eq(absenceCategory.organizationId, emp.organizationId),
					options.includePending
						? or(eq(absenceEntry.status, "approved"), eq(absenceEntry.status, "pending"))
						: eq(absenceEntry.status, "approved"),
					eq(absenceCategory.countsAgainstVacation, true),
					lte(absenceEntry.startDate, endOfYear),
					gte(absenceEntry.endDate, startOfYear),
				),
			),
		loadWorkingDays(db, {
			organizationId: emp.organizationId,
			employeeId,
			startDate: startOfYear,
			endDate: endOfYear,
		}),
	]);

	const result = entries.map((entry) => {
		const clipped = clipAbsenceDayRange(entry, {
			startDate: startOfYear,
			endDate: endOfYear,
		});
		const days = clipped ? countAbsenceDays(clipped, isWorkingDay) : 0;
		return {
			id: entry.id,
			startDate: entry.startDate,
			startPeriod: entry.startPeriod,
			endDate: entry.endDate,
			endPeriod: entry.endPeriod,
			status: entry.status,
			days,
		};
	});

	return {
		isWorkingDay,
		totalDays: result.reduce((sum, e) => sum + e.days, 0),
		entries: result,
	};
}

/**
 * Get carryover balance for an employee
 */
export async function getCarryoverBalance(
	employeeId: string,
	year: number,
	currentDate: Date = new Date(),
	timezone = "UTC",
): Promise<CarryoverBalanceResult> {
	const allowance = await getEmployeeVacationAllowance(employeeId, year);

	if (!allowance?.customCarryoverDays) {
		return { balance: 0, expiresAt: null, isExpired: false };
	}

	// Get organization policy for expiry
	const emp = await db.query.employee.findFirst({
		where: eq(employee.id, employeeId),
	});

	if (!emp) {
		return { balance: 0, expiresAt: null, isExpired: false };
	}

	const frozen = (
		await loadFrozenCarryoverTerms(db, {
			organizationId: emp.organizationId,
			employeeIds: [employeeId],
			year,
		})
	).get(employeeId);
	if (frozen && frozen.allowanceId === allowance.id) {
		const leave =
			(
				await loadCarriedEarningYearLeave(db, {
					organizationId: emp.organizationId,
					employeeIds: [employeeId],
					receivingYear: year,
				})
			).get(employeeId) ?? [];
		if (leave.length)
			return carriedLeaveCarryoverBalance(
				leave,
				Number(allowance.customCarryoverDays),
				currentDate,
			);
		const expiresAt = frozen.expiryDate;
		const isExpired =
			Boolean(frozen.expiredAt) ||
			(expiresAt !== null &&
				Temporal.Instant.compare(
					Temporal.Instant.from(currentDate.toISOString()),
					Temporal.Instant.from(expiresAt.toISOString()),
				) > 0);
		return {
			balance: isExpired ? 0 : Number(allowance.customCarryoverDays),
			expiresAt,
			isExpired,
		};
	}
	const policy = await getVacationAllowance(emp.organizationId, year);
	const carryoverDays = parseFloat(allowance.customCarryoverDays);

	if (
		!policy?.carryoverExpiryMonths ||
		!(await legacyCarryoverFollowsPolicyTerms(db, {
			organizationId: emp.organizationId,
			receivingYear: year,
		}))
	) {
		// No expiry, or leave not designated to lapse by the policy's terms (#2080)
		return { balance: carryoverDays, expiresAt: null, isExpired: false };
	}

	const expiresAt = calculateCarryoverExpiryDate(
		year,
		policy.carryoverExpiryMonths,
		timezone,
	).toJSDate();

	const isExpired = currentDate > expiresAt;

	return {
		balance: isExpired ? 0 : carryoverDays,
		expiresAt,
		isExpired,
	};
}

/**
 * The carryover of earning-year leave (#2080): leave past its established deadline counts only the
 * days the expiry job left (used by the deadline); protected leave never expires here. A later
 * manual amount is final.
 */
function carriedLeaveCarryoverBalance(
	leave: readonly StoredEarningYearLeave[],
	liveDays: number,
	currentDate: Date,
): CarryoverBalanceResult {
	const now = Temporal.Instant.from(currentDate.toISOString());
	const deadlines = leave
		.map((item) => establishedExpiry(item))
		.filter((expiry) => expiry !== null)
		.toSorted(Temporal.Instant.compare);
	const expiresAt = deadlines[0] ? new Date(deadlines[0].epochMilliseconds) : null;
	const isExpired = deadlines[0] ? Temporal.Instant.compare(now, deadlines[0]) > 0 : false;
	const stored = leave.reduce((sum, item) => sum + item.capacity, 0);
	if (Math.round(stored * 100) !== Math.round(liveDays * 100))
		return { balance: liveDays, expiresAt, isExpired };
	const balance = leave.reduce((sum, item) => {
		const expiry = establishedExpiry(item);
		const passed = expiry !== null && Temporal.Instant.compare(now, expiry) > 0;
		return sum + (passed && !item.expiredAt ? 0 : item.capacity);
	}, 0);
	return { balance: Math.round(balance * 100) / 100, expiresAt, isExpired };
}

/**
 * Get pending vacation requests for an organization
 */
export async function getPendingVacationRequests(
	organizationId: string,
): Promise<PendingVacationRequest[]> {
	const results = await db
		.select({
			id: absenceEntry.id,
			employeeId: absenceEntry.employeeId,
			employeeFirstName: user.firstName,
			employeeLastName: user.lastName,
			startDate: absenceEntry.startDate,
			startPeriod: absenceEntry.startPeriod,
			endDate: absenceEntry.endDate,
			endPeriod: absenceEntry.endPeriod,
			notes: absenceEntry.notes,
			createdAt: absenceEntry.createdAt,
		})
		.from(absenceEntry)
		.innerJoin(employee, eq(absenceEntry.employeeId, employee.id))
		.innerJoin(user, eq(employee.userId, user.id))
		.innerJoin(absenceCategory, eq(absenceEntry.categoryId, absenceCategory.id))
		.where(
			and(
				eq(employee.organizationId, organizationId),
				eq(absenceEntry.status, "pending"),
				eq(absenceCategory.countsAgainstVacation, true),
			),
		)
		.orderBy(absenceEntry.startDate);

	const absenceDays = await getAbsenceDaysByAbsenceId(db, {
		organizationId,
		absences: results,
	});

	return results.map((r) => ({
		id: r.id,
		employeeId: r.employeeId,
		employeeName: [r.employeeFirstName, r.employeeLastName].filter(Boolean).join(" ") || "Unknown",
		startDate: r.startDate,
		startPeriod: r.startPeriod,
		endDate: r.endDate,
		endPeriod: r.endPeriod,
		days: absenceDays.get(r.id) ?? 0,
		notes: r.notes,
		createdAt: r.createdAt,
	}));
}

/**
 * Get all employees in an organization with their vacation data
 */
export async function getEmployeesWithVacationData(
	organizationId: string,
	year: number,
): Promise<
	Array<{
		id: string;
		name: string;
		startDate: Date | null;
		isActive: boolean;
		allowance: EmployeeVacationAllowanceRecord | null;
	}>
> {
	const [employees, allowances] = await Promise.all([
		db.query.employee.findMany({
			where: and(eq(employee.organizationId, organizationId), eq(employee.isActive, true)),
			with: {
				user: {
					columns: { firstName: true, lastName: true, name: true, email: true },
				},
			},
		}),
		getAllEmployeeVacationAllowances(organizationId, year),
	]);
	const allowanceMap = new Map(allowances.map((a) => [a.employeeId, a]));

	return employees.map((emp) => ({
		id: emp.id,
		name:
			[emp.user?.firstName, emp.user?.lastName].filter(Boolean).join(" ") ||
			emp.user?.name ||
			emp.user?.email ||
			"Unknown",
		startDate: emp.startDate,
		isActive: emp.isActive,
		allowance: allowanceMap.get(emp.id) || null,
	}));
}

/**
 * Get employees with expiring carryover
 */
export async function getEmployeesWithExpiringCarryover(
	organizationId: string,
	year: number,
	daysUntilExpiry: number = 30,
	currentDate: Date = new Date(),
): Promise<
	Array<{
		employeeId: string;
		employeeName: string;
		carryoverDays: number;
		expiresAt: Date;
		timezone: string;
		daysUntilExpiry: number;
	}>
> {
	const [policy, org, allowances] = await Promise.all([
		getVacationAllowance(organizationId, year),
		db.query.organization.findFirst({
			where: eq(organization.id, organizationId),
			columns: { timezone: true },
		}),
		getAllEmployeeVacationAllowances(organizationId, year),
	]);
	const timezone = org?.timezone || "UTC";
	const canonical = new Map<string, (typeof allowances)[number]>();
	for (const allowance of allowances.toSorted(
		(a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
	))
		if (!canonical.has(allowance.employeeId)) canonical.set(allowance.employeeId, allowance);
	const frozen = await loadFrozenCarryoverTerms(db, {
		organizationId,
		employeeIds: [...canonical.keys()],
		year,
	});
	const now = Temporal.Instant.from(currentDate.toISOString());
	const end = now.toZonedDateTimeISO(timezone).add({ days: daysUntilExpiry }).toInstant();
	const carriedLeave = await loadCarriedEarningYearLeave(db, {
		organizationId,
		employeeIds: [...canonical.keys()],
		receivingYear: year,
	});
	const legacyExpires =
		policy !== null &&
		(await legacyCarryoverFollowsPolicyTerms(db, { organizationId, receivingYear: year }));
	return [...canonical.values()].flatMap((allowance) => {
		const terms = frozen.get(allowance.employeeId);
		const selected = terms?.allowanceId === allowance.id ? terms : undefined;
		const leave = selected ? (carriedLeave.get(allowance.employeeId) ?? []) : [];
		// Only leave whose earning policy establishes the deadline is reported as expiring (#2080).
		const dated = leave
			.filter((item) => !item.expiredAt && !item.carriedForward && item.capacity > 0)
			.flatMap((item) => {
				const expiry = establishedExpiry(item);
				return expiry && Temporal.Instant.compare(expiry, now) >= 0 ? [{ item, expiry }] : [];
			})
			.toSorted((a, b) => Temporal.Instant.compare(a.expiry, b.expiry));
		const expiry: Temporal.Instant | null = leave.length
			? (dated[0]?.expiry ?? null)
			: selected
				? selected.expiryDate
					? instantFromDate(selected.expiryDate)
					: null
				: legacyExpires && policy?.allowCarryover && policy.carryoverExpiryMonths
					? instantFromDate(
							calculateCarryoverExpiryDate(year, policy.carryoverExpiryMonths, timezone).toJSDate(),
						)
					: null;
		const days = leave.length
			? dated
					.filter((row) => Temporal.Instant.compare(row.expiry, dated[0].expiry) === 0)
					.reduce((sum, row) => sum + row.item.capacity, 0)
			: Number(allowance.customCarryoverDays ?? 0);
		if (!expiry || selected?.expiredAt || days <= 0) return [];
		if (Temporal.Instant.compare(expiry, now) < 0 || Temporal.Instant.compare(expiry, end) > 0)
			return [];
		// The report's output keeps a Date at its boundary.
		const expiresAt = dateFromInstant(expiry);
		return [
			{
				employeeId: allowance.employeeId,
				employeeName: allowance.employeeName || "Unknown",
				carryoverDays: days,
				expiresAt,
				timezone: selected?.timezone ?? timezone,
				daysUntilExpiry: Math.ceil(
					now
						.toZonedDateTimeISO(selected?.timezone ?? timezone)
						.until(expiry.toZonedDateTimeISO(selected?.timezone ?? timezone))
						.total({
							unit: "days",
							relativeTo: now.toZonedDateTimeISO(selected?.timezone ?? timezone),
						}),
				),
			},
		];
	});
}

/**
 * Get vacation audit trail for an employee
 */
export async function getVacationAuditTrail(
	employeeId: string,
	limit: number = 50,
): Promise<
	Array<{
		type: "request" | "approval" | "rejection" | "cancellation" | "adjustment";
		date: Date;
		details: string;
		performedBy: string | null;
	}>
> {
	// Get absence entries
	const absences = await db
		.select({
			id: absenceEntry.id,
			status: absenceEntry.status,
			startDate: absenceEntry.startDate,
			endDate: absenceEntry.endDate,
			createdAt: absenceEntry.createdAt,
			approvedAt: absenceEntry.approvedAt,
			approvedBy: absenceEntry.approvedBy,
			rejectionReason: absenceEntry.rejectionReason,
		})
		.from(absenceEntry)
		.innerJoin(absenceCategory, eq(absenceEntry.categoryId, absenceCategory.id))
		.where(
			and(eq(absenceEntry.employeeId, employeeId), eq(absenceCategory.countsAgainstVacation, true)),
		)
		.orderBy(desc(absenceEntry.createdAt))
		.limit(limit);

	const trail: Array<{
		type: "request" | "approval" | "rejection" | "cancellation" | "adjustment";
		date: Date;
		details: string;
		performedBy: string | null;
	}> = [];

	for (const absence of absences) {
		// startDate and endDate are now YYYY-MM-DD strings
		// Request event
		trail.push({
			type: "request",
			date: absence.createdAt,
			details: `Vacation requested: ${absence.startDate} to ${absence.endDate}`,
			performedBy: null,
		});

		// Approval/rejection event
		if (absence.status === "approved" && absence.approvedAt) {
			trail.push({
				type: "approval",
				date: absence.approvedAt,
				details: `Vacation approved: ${absence.startDate} to ${absence.endDate}`,
				performedBy: absence.approvedBy,
			});
		} else if (absence.status === "rejected") {
			trail.push({
				type: "rejection",
				date: absence.approvedAt || absence.createdAt,
				details: `Vacation rejected: ${absence.rejectionReason || "No reason provided"}`,
				performedBy: absence.approvedBy,
			});
		}
	}

	// Sort by date descending
	return trail.sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, limit);
}

// ============================================
// Vacation Adjustment Functions
// ============================================

export interface VacationAdjustmentRecord {
	id: string;
	employeeId: string;
	year: number;
	days: string; // decimal from DB
	reason: string;
	kind: VacationAdjustmentKind;
	/** The adjusting employee; null on accrual rows, which the system writes (#1106). */
	adjustedBy: string | null;
	createdAt: Date;
}

/**
 * Create a new vacation adjustment event. The history of manual adjustments is read with
 * `loadManualVacationAdjustments` (`lib/absences/vacation-adjustments.ts`).
 */
export async function createVacationAdjustment(input: {
	employeeId: string;
	year: number;
	days: string;
	reason: string;
	kind: VacationAdjustmentKind;
	adjustedBy: string | null;
}): Promise<VacationAdjustmentRecord> {
	const [created] = await db
		.insert(vacationAdjustment)
		.values({
			employeeId: input.employeeId,
			year: input.year,
			days: input.days,
			reason: input.reason,
			kind: input.kind,
			adjustedBy: input.adjustedBy,
		})
		.returning();

	return created as VacationAdjustmentRecord;
}
