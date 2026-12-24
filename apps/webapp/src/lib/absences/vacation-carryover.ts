import "server-only";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import {
	auditLog,
	employee,
	employeeVacationAllowance,
	vacationCarryoverTransfer,
	vacationContinuousIncapacityReview,
	vacationEarningYearLeave,
	vacationLeaveNoticeExpiry,
} from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { createLogger } from "@/lib/logger";
import { canonicalVacationAllowanceOrder } from "./canonical-vacation-allowance";
import type { VacationBalanceConfiguration } from "./types";
import type { CarryoverResult, CarryoverSummary, ExpiryResult } from "./vacation.service";
import { outsideVacationInYear } from "./prorated-allowance";
import { loadEmployeeEmployments } from "./prorated-allowance-store";
import { dateFromInstant, instantFromDate } from "@/lib/datetime/temporal-core";
import {
	establishedExpiry,
	establishesExpiry,
	leaveProtection as leaveProtectionOf,
	leaveYearEnd,
	type NoticeDeadline,
	planYearEndCarryover,
} from "./earning-year-leave";
import {
	legacyCarryoverFollowsPolicyTerms,
	loadLeaveExpiryClassifications,
} from "./earning-year-leave-store";
import { isManualLeave, roundLeaveDays, storedLeaveRowId } from "./leave-item-key";
import { loadDueNoticeExpiryTargets } from "./notice-expiry-store";
import {
	committedYearsAsOf,
	recordCommittedAdditionalLeave,
	uncommittedAdditionalLeave,
} from "./severe-disability/committed-leave";
import { loadVacationBalances } from "./vacation-balance-store";
import type { CarriedEarningYearLeave } from "./vacation-calculator";
import {
	requireVacationCarryoverClaim,
	type VacationCarryoverClaim,
	VacationCarryoverClaimLostError,
} from "./vacation-carryover-run";
import { carryoverExpiryInstant } from "./vacation-carryover-terms";
import type { VacationPolicyResolution } from "./vacation-policy-history";
import { loadEmployeeVacationPolicy } from "./vacation-policy-history";
import { vacationPolicyCalculationsEnabled } from "./vacation-policy-rollout";
import { loadCompanyDefaultVacationPolicy } from "./vacation-policy-store";

const logger = createLogger("vacation-carryover");
class CarryoverConfigurationError extends Error {
	constructor(
		message: string,
		readonly configuration: VacationBalanceConfiguration,
	) {
		super(message);
	}
}

function boundaryConfiguration(
	resolution: VacationPolicyResolution,
	date: string,
): VacationBalanceConfiguration {
	return resolution.status === "conflict"
		? {
				status: "conflict",
				periods: [
					{
						startDate: date,
						endDate: date,
						policyIds: resolution.policyIds,
						reason: resolution.reason,
					},
				],
			}
		: { status: "missing", periods: [{ startDate: date, endDate: date }] };
}

/** A retry observes a committed decision before resolving mutable policy or usage again. */
export async function commitAnnualVacationCarryover(
	organizationId: string,
	fromYear: number,
	performedBy: string,
	timezone: string,
	/** The scheduled run's claim; transfers are only committed while the run still holds it (#2412). */
	claim?: VacationCarryoverClaim,
): Promise<CarryoverSummary> {
	const toYear = fromYear + 1;
	const results: CarryoverResult[] = [];
	const errors: CarryoverSummary["errors"] = [];
	const [employees, actor] = await Promise.all([
		db
			.select({ id: employee.id, userId: employee.userId, name: user.name })
			.from(employee)
			.innerJoin(user, eq(user.id, employee.userId))
			.where(and(eq(employee.organizationId, organizationId), eq(employee.isActive, true))),
		db.query.user.findFirst({
			where: eq(user.id, performedBy),
			columns: { id: true },
		}),
	]);
	for (const person of employees) {
		try {
			const result = await db.transaction(async (tx) => {
				await tx.execute(
					sql`select pg_advisory_xact_lock(hashtextextended(${`vacation-policy:${organizationId}`},0))`,
				);
				const [target] = await tx
					.select({ id: employee.id })
					.from(employee)
					.where(and(eq(employee.organizationId, organizationId), eq(employee.id, person.id)))
					.for("update");
				if (!target) return;
				if (claim) await requireVacationCarryoverClaim(tx, claim);
				// No carry-over leaves or enters a year outside vacation, such as one spent entirely
				// as an External Contractor (#1996).
				const employments = (
					await loadEmployeeEmployments(tx, { organizationId, employeeIds: [person.id] })
				).get(person.id);
				if (
					!employments ||
					outsideVacationInYear(employments, fromYear) ||
					outsideVacationInYear(employments, toYear)
				)
					return;
				const prior = await tx.query.vacationCarryoverTransfer.findFirst({
					where: and(
						eq(vacationCarryoverTransfer.organizationId, organizationId),
						eq(vacationCarryoverTransfer.employeeId, person.id),
						eq(vacationCarryoverTransfer.sourceYear, fromYear),
					),
				});
				if (prior) return;
				const receiving = await tx.query.employeeVacationAllowance.findMany({
					where: and(
						eq(employeeVacationAllowance.employeeId, person.id),
						eq(employeeVacationAllowance.year, toYear),
					),
					orderBy: canonicalVacationAllowanceOrder(),
				});
				// Never infer terms or replace even a zero-valued existing legacy carryover.
				if (receiving.some((row) => row.customCarryoverDays !== null)) {
					const stored = receiving[0];
					const additionalLeave = await uncommittedAdditionalLeave(tx, {
						organizationId,
						employeeId: person.id,
						year: fromYear,
						timezone,
					});
					const [preserved] = await tx
						.insert(vacationCarryoverTransfer)
						.values({
							organizationId,
							employeeId: person.id,
							sourceYear: fromYear,
							allowanceId: stored.id,
							outcome: "legacy_preserved",
							performedBy,
							days: stored.customCarryoverDays ?? "0",
							originalDays: stored.customCarryoverDays ?? "0",
							timezone,
						})
						.returning({ id: vacationCarryoverTransfer.id });
					// The committed year keeps its additional leave for severe disability (#2141).
					await recordCommittedAdditionalLeave(tx, {
						organizationId,
						employeeId: person.id,
						year: fromYear,
						transferId: preserved.id,
						entitlement: additionalLeave,
					});
					return;
				}
				const yearEnd = leaveYearEnd(fromYear, timezone);
				const currentDate = dateFromInstant(yearEnd);
				const source = await loadVacationBalances(tx, {
					organizationId,
					employeeIds: [person.id],
					year: fromYear,
					timezone,
					currentDate,
					// A year already closed with postings counts its § 208 baseline, not a later status (#2141).
					committedYearsAsOf: committedYearsAsOf(currentDate),
				});
				// The balance store decides the source year the same way (#1996).
				if (source.externalContractors.has(person.id)) return;
				const configuration = source.configurations.get(person.id);
				const balance = source.balances.get(person.id);
				if (!balance)
					throw new CarryoverConfigurationError(
						`Vacation policy ${configuration?.status ?? "missing"} for source year ${fromYear}; automatic carryover skipped`,
						configuration ?? {
							status: "missing",
							periods: [
								{
									startDate: `${fromYear}-01-01`,
									endDate: `${fromYear}-12-31`,
								},
							],
						},
					);
				const sourceResolution = await loadEmployeeVacationPolicy(tx, {
					organizationId,
					employeeId: person.id,
					date: `${fromYear}-12-31`,
				});
				const sourcePolicy =
					sourceResolution.status === "resolved" || sourceResolution.status === "legacy"
						? sourceResolution.policy
						: undefined;
				if (!sourcePolicy)
					throw new CarryoverConfigurationError(
						`Vacation policy ${sourceResolution.status} on ${fromYear}-12-31; automatic carryover skipped`,
						boundaryConfiguration(sourceResolution, `${fromYear}-12-31`),
					);
				const receivingEnabled = await vacationPolicyCalculationsEnabled(
					tx,
					organizationId,
					toYear,
				);
				const destination = receivingEnabled
					? await loadEmployeeVacationPolicy(tx, {
							organizationId,
							employeeId: person.id,
							date: `${toYear}-01-01`,
						})
					: {
							status: "legacy" as const,
							policy: await loadCompanyDefaultVacationPolicy(tx, {
								organizationId,
								year: toYear,
							}),
						};
				const destinationPolicy =
					destination.status === "resolved" || destination.status === "legacy"
						? destination.policy
						: undefined;
				if (!destinationPolicy)
					throw new CarryoverConfigurationError(
						`Vacation policy ${destination.status} on ${toYear}-01-01; automatic carryover skipped`,
						boundaryConfiguration(destination, `${toYear}-01-01`),
					);
				const yearLeave = source.yearLeave.get(person.id);
				if (!yearLeave)
					throw new CarryoverConfigurationError(
						`Vacation policy missing for source year ${fromYear}; automatic carryover skipped`,
						{
							status: "missing",
							periods: [{ startDate: `${fromYear}-01-01`, endDate: `${fromYear}-12-31` }],
						},
					);
				const expiryDate = carryoverExpiryInstant(
					toYear,
					destinationPolicy.carryoverExpiryMonths,
					timezone,
				);
				// Each earning year carries under its own earning policy's designation (#2080).
				const plan = planYearEndCarryover({
					sourceYear: fromYear,
					leave: yearLeave.leave,
					used: yearLeave.settledUsed,
					yearEnd,
					allowCarryover: sourcePolicy.allowCarryover,
					maxCarryoverDays:
						sourcePolicy.maxCarryoverDays === null ? null : Number(sourcePolicy.maxCarryoverDays),
					receivingExpiry: expiryDate ? instantFromDate(expiryDate) : null,
				});
				const { applied } = plan;
				const protectionOf = new Map(yearLeave.leave.map((item) => [item.key, item]));
				const establishedDeadline = plan.carried
					.filter((row) => row.days > 0)
					.flatMap((row) => {
						const item = protectionOf.get(row.key);
						return item && establishesExpiry(item.protection) && row.configuredExpiry
							? [row.configuredExpiry]
							: [];
					})
					.toSorted((a, b) => a.epochMilliseconds - b.epochMilliseconds)[0];
				const resultExpiry = establishedDeadline ? dateFromInstant(establishedDeadline) : null;
				const committedAt = new Date();
				let allowanceId: string | null = null;
				if (applied > 0) {
					if (receiving[0]) {
						allowanceId = receiving[0].id;
						await tx
							.update(employeeVacationAllowance)
							.set({
								customCarryoverDays: String(applied),
								updatedAt: committedAt,
							})
							.where(
								and(
									eq(employeeVacationAllowance.id, allowanceId),
									eq(employeeVacationAllowance.employeeId, person.id),
									eq(employeeVacationAllowance.year, toYear),
								),
							);
					} else {
						const [created] = await tx
							.insert(employeeVacationAllowance)
							.values({
								employeeId: person.id,
								year: toYear,
								customCarryoverDays: String(applied),
								updatedAt: committedAt,
							})
							.returning({ id: employeeVacationAllowance.id });
						allowanceId = created.id;
					}
				}
				const additionalLeave = source.additionalLeave.get(person.id) ?? null;
				const [transfer] = await tx
					.insert(vacationCarryoverTransfer)
					.values({
						organizationId,
						employeeId: person.id,
						sourceYear: fromYear,
						allowanceId,
						outcome: "generated",
						performedBy,
						days: String(applied),
						originalDays: String(applied),
						expiryDate,
						timezone,
						sourcePolicyId: sourcePolicy.id,
						receivingPolicyId: destinationPolicy.id,
						earningYearPlan: true,
						createdAt: committedAt,
					})
					.returning({ id: vacationCarryoverTransfer.id });
				// The committed year keeps its additional leave for severe disability (#2141).
				await recordCommittedAdditionalLeave(tx, {
					organizationId,
					employeeId: person.id,
					year: fromYear,
					transferId: transfer.id,
					entitlement: additionalLeave,
				});
				const storedKeys = new Set(yearLeave.carried.map((item) => item.key));
				if (plan.carried.length)
					await tx.insert(vacationEarningYearLeave).values(
						plan.carried.map((row) => ({
							organizationId,
							employeeId: person.id,
							transferId: transfer.id,
							receivingYear: toYear,
							earningYear: row.earningYear,
							earningPolicyId: row.earningPolicyId,
							portion: row.portion,
							days: String(row.days),
							forfeitedDays: String(row.forfeitedDays),
							undatedDays: String(row.undatedDays),
							neverExpiringDays: String(row.neverExpiringDays ?? 0),
							configuredExpiryDate: row.configuredExpiry
								? dateFromInstant(row.configuredExpiry)
								: null,
							timezone,
							// Days under HR review (#2081) carry as a successor of their row.
							carriedFromId: storedKeys.has(row.key) ? storedLeaveRowId(row.key) : null,
							createdAt: committedAt,
						})),
					);
				if (actor)
					await tx.insert(auditLog).values({
						organizationId,
						entityId: person.id,
						entityType: "employee",
						employeeId: person.id,
						performedBy: actor.id,
						action: AuditAction.VACATION_CARRYOVER_APPLIED,
						timestamp: committedAt,
						metadata: JSON.stringify({
							source: "annual_carryover",
							performedBy,
							fromYear,
							toYear,
							remaining: plan.remaining,
							carryoverApplied: applied,
							carryoverCapped: plan.capped,
							expiryDate: resultExpiry?.toISOString() ?? null,
							configuredExpiryDate: expiryDate?.toISOString() ?? null,
							earningYears: plan.carried.map((row) => ({
								earningYear: row.earningYear,
								earningPolicyId: row.earningPolicyId,
								portion: row.portion,
								days: row.days,
								forfeitedDays: row.forfeitedDays,
							})),
							timezone,
						}),
					});
				return {
					employeeId: person.id,
					employeeName: person.name,
					previousYearRemaining: plan.remaining,
					carryoverApplied: applied,
					carryoverCapped: plan.capped,
					expiryDate: resultExpiry,
				};
			});
			if (result) {
				results.push(result);
				logger.info(
					{
						organizationId,
						employeeId: person.id,
						performedBy,
						sourceYear: fromYear,
						days: result.carryoverApplied,
					},
					"Vacation carryover committed",
				);
			}
		} catch (error) {
			if (error instanceof VacationCarryoverClaimLostError) throw error;
			logger.error({ organizationId, employeeId: person.id, error }, "Vacation carryover skipped");
			errors.push({
				employeeId: person.id,
				error:
					error instanceof CarryoverConfigurationError
						? error.message
						: "Carryover could not be committed",
				...(error instanceof CarryoverConfigurationError
					? { configuration: error.configuration }
					: {}),
			});
		}
	}
	return {
		organizationId,
		fromYear,
		toYear,
		processedAt: new Date(),
		employeesProcessed: results.length,
		totalDaysCarriedOver: results.reduce((sum, row) => sum + row.carryoverApplied, 0),
		results,
		errors,
	};
}

/**
 * Expires carried leave whose established deadline has passed (#2080). Committed transfers expire
 * per earning year: only leave whose earning policy establishes the deadline (policy terms, or
 * extra days under separately recorded terms) loses its unused days; unclassified and
 * German-protected leave stays outstanding unless HR confirmed the employee's continuous
 * incapacity through the year's 15-month deadline (#2085). Each earning-year row expires once
 * (`expired_at`) under the employee row lock, whatever the retries or concurrent runs. Legacy
 * carryover without a
 * transfer keeps its company-default treatment, but only once that policy is designated for its own
 * terms.
 */
export async function expireCommittedVacationCarryover(
	organizationId: string,
	performedBy: string,
	currentDate: Date,
	timezone: string,
): Promise<ExpiryResult> {
	const instant = Temporal.Instant.from(currentDate.toISOString());
	const currentYear = instant.toZonedDateTimeISO(timezone).year;
	const [policy, people, actor, dueLeave] = await Promise.all([
		loadCompanyDefaultVacationPolicy(db, { organizationId, year: currentYear }),
		db
			.select({ id: employee.id, userId: employee.userId, name: user.name })
			.from(employee)
			.innerJoin(user, eq(user.id, employee.userId))
			.where(eq(employee.organizationId, organizationId)),
		db.query.user.findFirst({
			where: eq(user.id, performedBy),
			columns: { id: true },
		}),
		db
			.select({
				employeeId: vacationEarningYearLeave.employeeId,
				receivingYear: vacationEarningYearLeave.receivingYear,
				earningPolicyId: vacationEarningYearLeave.earningPolicyId,
				portion: vacationEarningYearLeave.portion,
			})
			.from(vacationEarningYearLeave)
			.where(
				and(
					eq(vacationEarningYearLeave.organizationId, organizationId),
					isNull(vacationEarningYearLeave.expiredAt),
					lt(vacationEarningYearLeave.configuredExpiryDate, currentDate),
				),
			),
	]);
	const classifications = await loadLeaveExpiryClassifications(db, {
		organizationId,
		policyIds: dueLeave.map((row) => row.earningPolicyId),
	});
	// Legacy carryover keeps the protection of the year it was earned in (#2080).
	const legacyExpiry =
		policy?.allowCarryover &&
		(await legacyCarryoverFollowsPolicyTerms(db, { organizationId, receivingYear: currentYear }))
			? carryoverExpiryInstant(currentYear, policy.carryoverExpiryMonths, timezone)
			: null;
	const legacyDue =
		legacyExpiry !== null && Temporal.Instant.compare(instant, instantFromDate(legacyExpiry)) > 0;
	const establishedDue = [
		...dueLeave.filter((row) =>
			establishesExpiry(
				leaveProtectionOf(
					row.portion,
					row.earningPolicyId ? classifications.get(row.earningPolicyId) : undefined,
				),
			),
		),
		...(await loadIncapacityDueLeave(organizationId, currentDate)),
	];
	// German-protected leave lapses under a notice with a documented opportunity (#2084).
	const noticeDue = await loadDueNoticeExpiryTargets(db, { organizationId, currentDate, timezone });
	const details: ExpiryResult["details"] = [];
	const targets = people.flatMap((person) =>
		[
			...new Set([
				...(legacyDue ? [currentYear] : []),
				...establishedDue
					.filter((row) => row.employeeId === person.id)
					.map((row) => row.receivingYear),
				...noticeDue.filter((row) => row.employeeId === person.id).map((row) => row.year),
			]),
		].map((year) => ({ person, year })),
	);
	for (const { person, year } of targets) {
		const expired = await db
			.transaction(async (tx) => {
				await tx
					.select({ id: employee.id })
					.from(employee)
					.where(and(eq(employee.organizationId, organizationId), eq(employee.id, person.id)))
					.for("update");
				const allowance = await tx.query.employeeVacationAllowance.findFirst({
					where: and(
						eq(employeeVacationAllowance.employeeId, person.id),
						eq(employeeVacationAllowance.year, year),
					),
					orderBy: canonicalVacationAllowanceOrder(),
				});
				if (!allowance || Number(allowance.customCarryoverDays ?? 0) <= 0) return;
				const transfer = await tx.query.vacationCarryoverTransfer.findFirst({
					where: and(
						eq(vacationCarryoverTransfer.organizationId, organizationId),
						eq(vacationCarryoverTransfer.employeeId, person.id),
						eq(vacationCarryoverTransfer.sourceYear, year - 1),
						eq(vacationCarryoverTransfer.outcome, "generated"),
					),
				});
				const frozen = transfer?.allowanceId === allowance.id ? transfer : undefined;
				const debit = frozen
					? await expireEarningYearLeave(tx, {
							organizationId,
							employeeId: person.id,
							year,
							transferId: frozen.id,
							instant,
							currentDate,
							timezone,
							performedBy,
						})
					: year === currentYear && legacyDue && legacyExpiry
						? {
								days: Number(allowance.customCarryoverDays),
								expiryDate: legacyExpiry,
								earningYears: [],
							}
						: undefined;
				if (!debit || debit.days <= 0) return;
				const remainingCarryover = roundLeaveDays(
					Number(allowance.customCarryoverDays) - debit.days,
				);
				const [updated] = await tx
					.update(employeeVacationAllowance)
					.set({ customCarryoverDays: String(remainingCarryover), updatedAt: currentDate })
					.where(
						and(
							eq(employeeVacationAllowance.id, allowance.id),
							eq(employeeVacationAllowance.employeeId, person.id),
							eq(employeeVacationAllowance.year, year),
							eq(
								employeeVacationAllowance.customCarryoverDays,
								allowance.customCarryoverDays ?? "0",
							),
							eq(employeeVacationAllowance.updatedAt, allowance.updatedAt),
						),
					)
					.returning({ id: employeeVacationAllowance.id });
				// A concurrent writer changed the amount: roll back the row debits and leave it for review.
				if (!updated) throw new ExpiryRaceLost();
				if (actor)
					await tx.insert(auditLog).values({
						organizationId,
						entityId: person.id,
						entityType: "employee",
						employeeId: person.id,
						performedBy: actor.id,
						action: AuditAction.VACATION_CARRYOVER_EXPIRED,
						timestamp: currentDate,
						metadata: JSON.stringify({
							year,
							daysExpired: debit.days,
							expiryDate: debit.expiryDate.toISOString(),
							performedBy,
							source: frozen ? "earning_year_leave" : "legacy_policy",
							earningYears: debit.earningYears,
						}),
					});
				return { employeeId: person.id, employeeName: person.name, daysExpired: debit.days };
			})
			.catch((error: unknown) => {
				if (error instanceof ExpiryRaceLost) return undefined;
				throw error;
			});
		if (expired) {
			details.push(expired);
			logger.info(
				{
					organizationId,
					employeeId: person.id,
					performedBy,
					year,
					daysExpired: expired.daysExpired,
				},
				"Vacation carryover expired",
			);
		}
	}
	return {
		employeesAffected: details.length,
		daysExpired: details.reduce((sum, row) => sum + row.daysExpired, 0),
		details,
	};
}

class ExpiryRaceLost extends Error {}

/**
 * German-protected earning-year rows still holding leave of a year whose 15-month deadline passed
 * after HR confirmed the employee's continuous incapacity (#2085). Rows carried on to a later year
 * are left to their successor.
 */
async function loadIncapacityDueLeave(organizationId: string, currentDate: Date) {
	const rows = await db
		.select({
			employeeId: vacationEarningYearLeave.employeeId,
			receivingYear: vacationEarningYearLeave.receivingYear,
			earningPolicyId: vacationEarningYearLeave.earningPolicyId,
			portion: vacationEarningYearLeave.portion,
		})
		.from(vacationEarningYearLeave)
		.innerJoin(
			vacationContinuousIncapacityReview,
			and(
				eq(vacationContinuousIncapacityReview.organizationId, organizationId),
				eq(vacationContinuousIncapacityReview.employeeId, vacationEarningYearLeave.employeeId),
				eq(vacationContinuousIncapacityReview.leaveYear, vacationEarningYearLeave.earningYear),
				eq(vacationContinuousIncapacityReview.finding, "continuous"),
				lt(vacationContinuousIncapacityReview.deadline, currentDate),
			),
		)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, organizationId),
				isNull(vacationEarningYearLeave.expiredAt),
				gt(vacationEarningYearLeave.days, "0"),
				sql`not exists (select 1 from ${vacationEarningYearLeave} as successor where successor.carried_from_id = ${vacationEarningYearLeave.id})`,
			),
		);
	const classifications = await loadLeaveExpiryClassifications(db, {
		organizationId,
		policyIds: rows.map((row) => row.earningPolicyId),
	});
	return rows.filter(
		(row) =>
			leaveProtectionOf(
				row.portion,
				row.earningPolicyId ? classifications.get(row.earningPolicyId) : undefined,
			) === "german_protection",
	);
}

/**
 * Debits the unused days of each due earning-year row of one transfer, once. The receiving year's
 * balance decides what is unused: days charged on or before the deadline, approved or pending, in
 * the charge order. A manual amount on the receiving allowance is final and blocks the debit.
 */
async function expireEarningYearLeave(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
	input: {
		organizationId: string;
		employeeId: string;
		year: number;
		transferId: string;
		instant: Temporal.Instant;
		currentDate: Date;
		timezone: string;
		performedBy: string;
	},
) {
	const balances = await loadVacationBalances(tx, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		year: input.year,
		timezone: input.timezone,
		currentDate: input.currentDate,
	});
	const yearLeave = balances.yearLeave.get(input.employeeId);
	if (!yearLeave) return;
	const due = yearLeave.carried.filter((item) => {
		const expiry = establishedExpiry(item);
		return (
			!isManualLeave(item.key) &&
			!item.debited &&
			// A notice's days are never carried past the year holding its deadline, so they still
			// expire on their row once the row's undated rest was carried forward (#2084).
			(!item.carriedForward || item.notice !== undefined) &&
			expiry !== null &&
			Temporal.Instant.compare(input.instant, expiry) > 0
		);
	});
	let days = 0;
	let expiryDate: Date | undefined;
	const earningYears: {
		earningYear: number;
		portion: string;
		daysExpired: number;
		noticeId?: string;
	}[] = [];
	for (const item of due) {
		const unused = roundLeaveDays(Math.max(0, item.capacity - (yearLeave.used.get(item.key) ?? 0)));
		if (item.notice) {
			const expired = await expireNoticeCoveredLeave(tx, {
				...input,
				item: { ...item, notice: item.notice },
				unused,
			});
			if (!expired) continue;
			days += unused;
			const expiry = dateFromInstant(item.notice.deadline);
			if (!expiryDate || expiry < expiryDate) expiryDate = expiry;
			earningYears.push({
				earningYear: item.earningYear,
				portion: item.portion,
				daysExpired: unused,
				noticeId: item.notice.noticeId,
			});
			continue;
		}
		const [marked] = await tx
			.update(vacationEarningYearLeave)
			.set({
				expiredDays: sql`${vacationEarningYearLeave.expiredDays} + ${String(unused)}::numeric`,
				expiredAt: input.currentDate,
				expiredBy: input.performedBy,
			})
			.where(
				and(
					eq(vacationEarningYearLeave.id, item.key),
					eq(vacationEarningYearLeave.organizationId, input.organizationId),
					eq(vacationEarningYearLeave.employeeId, input.employeeId),
					isNull(vacationEarningYearLeave.expiredAt),
				),
			)
			.returning({ id: vacationEarningYearLeave.id });
		if (!marked) continue;
		days += unused;
		const expiry = dateFromInstant(establishedExpiry(item) as Temporal.Instant);
		if (!expiryDate || expiry < expiryDate) expiryDate = expiry;
		earningYears.push({
			earningYear: item.earningYear,
			portion: item.portion,
			daysExpired: unused,
		});
	}
	if (!expiryDate) return;
	const open = await tx
		.select({ id: vacationEarningYearLeave.id })
		.from(vacationEarningYearLeave)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, input.organizationId),
				eq(vacationEarningYearLeave.transferId, input.transferId),
				isNull(vacationEarningYearLeave.expiredAt),
			),
		);
	if (!open.length)
		await tx
			.update(vacationCarryoverTransfer)
			.set({ expiredAt: input.currentDate, expiredBy: input.performedBy })
			.where(
				and(
					eq(vacationCarryoverTransfer.id, input.transferId),
					eq(vacationCarryoverTransfer.organizationId, input.organizationId),
					eq(vacationCarryoverTransfer.employeeId, input.employeeId),
					isNull(vacationCarryoverTransfer.expiredAt),
				),
			);
	return { days: roundLeaveDays(days), expiryDate, earningYears };
}

/**
 * Records the notice-based expiry of the days one leave notice covers on one German-protected
 * earning-year row (#2084) and debits the unused ones from the row, once per (row, notice): a retry
 * or concurrent run finds the record and debits nothing. Even a covered day count fully used is
 * recorded, so the notice is spent. False when another run already recorded it.
 */
async function expireNoticeCoveredLeave(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
	input: {
		organizationId: string;
		employeeId: string;
		currentDate: Date;
		timezone: string;
		performedBy: string;
		item: CarriedEarningYearLeave & { notice: NoticeDeadline };
		unused: number;
	},
): Promise<boolean> {
	const leaveId = storedLeaveRowId(input.item.key) as string;
	const [recorded] = await tx
		.insert(vacationLeaveNoticeExpiry)
		.values({
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			leaveId,
			noticeSource: input.item.notice.source,
			noticeId: input.item.notice.noticeId,
			earningYear: input.item.earningYear,
			portion: input.item.portion,
			deadline: dateFromInstant(input.item.notice.deadline),
			timezone: input.timezone,
			coveredDays: String(input.item.capacity),
			expiredDays: String(input.unused),
			expiredAt: input.currentDate,
			expiredBy: input.performedBy,
		})
		.onConflictDoNothing()
		.returning({ id: vacationLeaveNoticeExpiry.id });
	if (!recorded) return false;
	if (input.unused > 0)
		await tx
			.update(vacationEarningYearLeave)
			.set({
				expiredDays: sql`${vacationEarningYearLeave.expiredDays} + ${String(input.unused)}::numeric`,
			})
			.where(
				and(
					eq(vacationEarningYearLeave.id, leaveId),
					eq(vacationEarningYearLeave.organizationId, input.organizationId),
					eq(vacationEarningYearLeave.employeeId, input.employeeId),
				),
			);
	return true;
}
