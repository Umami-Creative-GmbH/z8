/**
 * Carryover Automation Job
 *
 * Scheduled job for processing vacation carryover and expiry.
 * Designed to run via cron (Vercel Cron, external scheduler, etc.)
 */

import { Temporal } from "temporal-polyfill";
import { db } from "@/db";
import type { VacationBalanceConfiguration } from "@/lib/absences/types";
import {
	type CarryoverSummary,
	calculateAnnualCarryover,
	type ExpiryResult,
	expireCarryoverDays,
} from "@/lib/absences/vacation.service";
import { VACATION_AUTOMATION_ACTOR } from "@/lib/absences/vacation-automation-actor";
import {
	hasVacationCarryoverRun,
	recordVacationCarryoverRun,
	withScheduledCarryoverLock,
} from "@/lib/absences/vacation-carryover-run";
import {
	accrueDueVacationPeriods,
	accrueVacationPeriods,
} from "@/lib/absences/vacation-accrual";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";

const logger = createLogger("carryover-automation");

export interface CarryoverJobResult {
	success: boolean;
	startedAt: Date;
	completedAt: Date;
	organizationsProcessed: number;
	results: {
		organizationId: string;
		organizationName: string;
		carryover?: CarryoverSummary;
		expiry?: ExpiryResult;
		error?: string;
	}[];
	errors: string[];
}

export interface AccrualJobResult {
	success: boolean;
	startedAt: Date;
	completedAt: Date;
	month: number;
	year: number;
	organizationsProcessed: number;
	totalEmployeesProcessed: number;
	totalDaysAccrued: number;
	skippedEmployees: Array<{
		organizationId: string;
		employeeId: string;
		configuration: VacationBalanceConfiguration;
	}>;
	errors: string[];
}

/**
 * Whether the scheduled carryover from last year is still to run for an organization (#2412): in
 * January of its local calendar, until a finished run is recorded. A year still missing after January
 * is only reported, because HR has worked with the new balances by then.
 *
 * An organization created during the current year has no carryover from last year. Running it would
 * overwrite the carryover HR enters while setting the organization up.
 */
async function isScheduledCarryoverDue(
	org: { id: string; createdAt: Date },
	localDate: Temporal.PlainDate,
	timezone: string,
): Promise<boolean> {
	const yearStart = localDate.with({ month: 1, day: 1 }).toZonedDateTime(timezone).toInstant();
	if (Temporal.Instant.compare(instantFromDate(org.createdAt), yearStart) >= 0) return false;

	const fromYear = localDate.year - 1;
	if (await hasVacationCarryoverRun(org.id, fromYear)) return false;
	if (localDate.month === 1) return true;

	logger.error(
		{ organizationId: org.id, fromYear },
		"Annual carryover was missed: no finished run is recorded and January is over",
	);
	return false;
}

/**
 * Run annual carryover for all organizations.
 *
 * The scheduled run (no argument) runs daily and carries last year over once per organization, on
 * January 1 or, when that run was missed or failed, on a later day in January. An explicit
 * `targetYear` always runs, without reading or writing the record of finished runs.
 *
 * A scheduled run that overlaps another one leaves the carryover to it.
 */
export async function runAnnualCarryover(
	targetYear?: number,
): Promise<CarryoverJobResult> {
	if (targetYear) return carryOverOrganizations(targetYear);

	const startedAt = new Date();
	const withoutResults = (errors: string[]): CarryoverJobResult => ({
		success: errors.length === 0,
		startedAt,
		completedAt: new Date(),
		organizationsProcessed: 0,
		results: [],
		errors,
	});
	try {
		const result = await withScheduledCarryoverLock(() => carryOverOrganizations());
		if (result) return result;
		logger.info("Annual carryover left to a scheduled run that is still working");
		return withoutResults([]);
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : "Unknown error";
		logger.error({ error: errorMessage }, "Annual carryover job failed");
		return withoutResults([errorMessage]);
	}
}

async function carryOverOrganizations(targetYear?: number): Promise<CarryoverJobResult> {
	const startedAt = new Date();
	const currentDate = instantFromDate(startedAt);
	const fromYear = targetYear;

	logger.info({ fromYear }, "Starting annual carryover job");

	const results: CarryoverJobResult["results"] = [];
	const errors: string[] = [];

	try {
		// Get all organizations
		const organizations = await db.query.organization.findMany();

		const organizationResults = await Promise.all(
			organizations.map(async (org) => {
				try {
					const timezone = org.timezone || "UTC";
					const zonedCurrentDate = currentDate.toZonedDateTimeISO(timezone);
					const organizationFromYear = fromYear ?? zonedCurrentDate.year - 1;
					logger.info(
						{ organizationId: org.id, organizationName: org.name },
						"Processing organization",
					);

					if (
						!fromYear &&
						!(await isScheduledCarryoverDue(org, zonedCurrentDate.toPlainDate(), timezone))
					) {
						logger.info(
							{ organizationId: org.id },
							"Carryover not due for organization",
						);
						return null;
					}

					// Resolve carryover terms independently for each employee in the service.
					// Run carryover calculation
					const carryoverResult = await calculateAnnualCarryover(
						org.id,
						organizationFromYear,
						VACATION_AUTOMATION_ACTOR,
						timezone,
					);
					// Only a finished calculation counts; after an error the next daily run tries again.
					if (!fromYear) await recordVacationCarryoverRun(org.id, organizationFromYear);

					return {
						result: {
							organizationId: org.id,
							organizationName: org.name,
							carryover: carryoverResult,
						},
					};
				} catch (error) {
					const errorMessage =
						error instanceof Error ? error.message : "Unknown error";
					logger.error(
						{ organizationId: org.id, error: errorMessage },
						"Failed to process organization",
					);
					return {
						error: `${org.name}: ${errorMessage}`,
						result: {
							organizationId: org.id,
							organizationName: org.name,
							error: errorMessage,
						},
					};
				}
			}),
		);

		for (const organizationResult of organizationResults) {
			if (!organizationResult) continue;
			if (organizationResult.error) {
				errors.push(organizationResult.error);
			}
			results.push(organizationResult.result);
		}

		const completedAt = new Date();

		logger.info(
			{
				jobType: "annual_carryover",
				fromYear: fromYear ?? null,
				organizationsProcessed: organizations.length,
				successCount: results.filter((r) => !r.error).length,
				errorCount: errors.length,
				duration: completedAt.getTime() - startedAt.getTime(),
			},
			"Annual carryover job completed",
		);

		return {
			success: errors.length === 0,
			startedAt,
			completedAt,
			organizationsProcessed: organizations.length,
			results,
			errors,
		};
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : "Unknown error";
		logger.error({ error: errorMessage }, "Annual carryover job failed");

		return {
			success: false,
			startedAt,
			completedAt: new Date(),
			organizationsProcessed: 0,
			results,
			errors: [errorMessage],
		};
	}
}

/**
 * Run carryover expiry check for all organizations
 * Should be scheduled to run daily or weekly
 */
export async function runCarryoverExpiry(): Promise<CarryoverJobResult> {
	const startedAt = new Date();
	const currentDate = new Date();

	logger.info("Starting carryover expiry job");

	const results: CarryoverJobResult["results"] = [];
	const errors: string[] = [];

	try {
		const organizations = await db.query.organization.findMany();

		const organizationResults = await Promise.all(
			organizations.map(async (org) => {
				try {
					const timezone = org.timezone || "UTC";
					const orgCurrentDate = currentDate;
					const expiryResult = await expireCarryoverDays(
						org.id,
						VACATION_AUTOMATION_ACTOR,
						orgCurrentDate,
						timezone,
					);

					if (expiryResult.employeesAffected > 0) {
						return {
							result: {
								organizationId: org.id,
								organizationName: org.name,
								expiry: expiryResult,
							},
						};
					}

					return null;
				} catch (error) {
					const errorMessage =
						error instanceof Error ? error.message : "Unknown error";
					logger.error(
						{ organizationId: org.id, error: errorMessage },
						"Failed to process expiry",
					);
					return { error: `${org.name}: ${errorMessage}` };
				}
			}),
		);

		for (const organizationResult of organizationResults) {
			if (!organizationResult) continue;
			if (organizationResult.error) {
				errors.push(organizationResult.error);
			}
			if (organizationResult.result) {
				results.push(organizationResult.result);
			}
		}

		const completedAt = new Date();

		return {
			success: errors.length === 0,
			startedAt,
			completedAt,
			organizationsProcessed: organizations.length,
			results,
			errors,
		};
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : "Unknown error";
		logger.error({ error: errorMessage }, "Carryover expiry job failed");

		return {
			success: false,
			startedAt,
			completedAt: new Date(),
			organizationsProcessed: 0,
			results,
			errors: [errorMessage],
		};
	}
}

/**
 * Run monthly or biweekly accrual using each employee's effective vacation policy.
 *
 * The scheduled run (no arguments) runs daily and accrues every month of each organization's
 * current year up to and including the current month in its timezone. Months already accrued are
 * skipped, so it accrues a new month on its first day and catches up any month an earlier run
 * missed, from 2026 on (#1106). An explicit month and year accrue just that month, also only once.
 */
export async function runMonthlyAccrual(
	month?: number,
	year?: number,
): Promise<AccrualJobResult> {
	const startedAt = new Date();
	const fallbackDate = instantFromDate(startedAt).toZonedDateTimeISO("UTC");
	let resultMonth = month ?? fallbackDate.month;
	let resultYear = year ?? fallbackDate.year;

	logger.info(
		{ month: month ?? null, year: year ?? null },
		"Starting monthly accrual job",
	);

	const errors: string[] = [];
	const skippedEmployees: AccrualJobResult["skippedEmployees"] = [];
	let totalEmployeesProcessed = 0;
	let totalDaysAccrued = 0;
	let organizationsProcessed = 0;

	try {
		const organizations = await db.query.organization.findMany();

		for (const org of organizations) {
			try {
				const timezone = org.timezone || "UTC";
				const zonedDate =
					instantFromDate(startedAt).toZonedDateTimeISO(timezone);
				const targetMonth = month ?? zonedDate.month;
				const targetYear = year ?? zonedDate.year;
				const isImplicitScheduledRun =
					month === undefined && year === undefined;

				// For implicit per-organization dates, report the first organization as the job summary.
				if (organizationsProcessed === 0 && errors.length === 0) {
					resultMonth = targetMonth;
					resultYear = targetYear;
				}

				// Employee-effective policies determine posting eligibility inside the accrual service.
				// Accrual rows are system rows without an adjusting employee, one per month (#1106).
				const result = isImplicitScheduledRun
					? await accrueDueVacationPeriods(org.id, {
							timezone,
							now: instantFromDate(startedAt),
						})
					: await accrueVacationPeriods(org.id, {
							year: targetYear,
							months: [targetMonth],
						});

				skippedEmployees.push(
					...result.skippedEmployees.map((employee) => ({
						organizationId: org.id,
						...employee,
					})),
				);
				totalEmployeesProcessed += result.employeesProcessed;
				totalDaysAccrued += result.totalDaysAccrued;
				organizationsProcessed++;
			} catch (error) {
				const errorMessage =
					error instanceof Error ? error.message : "Unknown error";
				logger.error(
					{ organizationId: org.id, error: errorMessage },
					"Failed to process accrual",
				);
				errors.push(`${org.name}: ${errorMessage}`);
			}
		}

		const completedAt = new Date();

		return {
			success: errors.length === 0,
			startedAt,
			completedAt,
			month: resultMonth,
			year: resultYear,
			organizationsProcessed,
			totalEmployeesProcessed,
			totalDaysAccrued,
			skippedEmployees,
			errors,
		};
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : "Unknown error";
		logger.error({ error: errorMessage }, "Monthly accrual job failed");

		return {
			success: false,
			startedAt,
			completedAt: new Date(),
			month: resultMonth,
			year: resultYear,
			organizationsProcessed: 0,
			totalEmployeesProcessed: 0,
			totalDaysAccrued: 0,
			skippedEmployees,
			errors: [errorMessage],
		};
	}
}

/**
 * Combined job that runs all vacation-related automations
 * Can be called from a single cron endpoint
 */
export async function runVacationAutomation(): Promise<{
	carryover?: CarryoverJobResult;
	expiry?: CarryoverJobResult;
	accrual?: AccrualJobResult;
}> {
	const results: {
		carryover?: CarryoverJobResult;
		expiry?: CarryoverJobResult;
		accrual?: AccrualJobResult;
	} = {};

	// Run annual carryover daily; the record of finished runs decides which organizations are due.
	results.carryover = await runAnnualCarryover();

	// Run expiry check daily
	results.expiry = await runCarryoverExpiry();

	// Run daily; runMonthlyAccrual gates implicit scheduled work per organization timezone.
	results.accrual = await runMonthlyAccrual();

	return results;
}
