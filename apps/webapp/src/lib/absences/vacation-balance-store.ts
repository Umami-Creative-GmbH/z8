import "server-only";

import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { absenceEntry, employee } from "@/db/schema";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import { instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import { mondayToFriday } from "./absence-days";
import {
	type AbsenceDaysDatabase,
	loadWorkingDaysForEmployees,
	loadWorkingWeekPeriodsForEmployees,
} from "./absence-days-resolver";
import {
	FIRST_WORKING_WEEK_YEAR,
	outsideVacationInYear,
	withoutHrNotes,
} from "./prorated-allowance";
import {
	loadEmployeeEmployments,
	loadEmployeeVacationOverrides,
	loadProratedVacationAllowances,
} from "./prorated-allowance-store";
import type { AdditionalLeaveEntitlement } from "./severe-disability/additional-leave";
import {
	type AdditionalLeaveDifference,
	loadAdditionalLeave,
} from "./severe-disability/additional-leave-store";
import type { AbsenceWithCategory, VacationBalance, VacationBalanceConfiguration } from "./types";
import {
	loadVacationAdjustmentSums,
	type VacationAdjustmentSums,
	vacationAdjustmentTotal,
} from "./vacation-adjustments";
import {
	allocateLeaveCharges,
	continuousIncapacityDeadline,
	type EarningYearLeave,
	establishesExpiry,
	establishedExpiry,
	type LeaveCharge,
} from "./earning-year-leave";
import {
	loadCarriedEarningYearLeave,
	legacyCarryoverFollowsPolicyTerms,
	loadLeaveExpiryClassifications,
	loadReviewsHeldInYear,
	type StoredEarningYearLeave,
} from "./earning-year-leave-store";
import {
	type CarriedEarningYearLeave,
	calculateVacationBalance,
	type OwnYearLeaveTerms,
	ownYearLeave,
	ownYearStatutoryDays,
	startingAllowanceDays,
	vacationCharges,
} from "./vacation-calculator";
import { applyNoticeDeadlines, type NoticeExpiryEvidence } from "./notice-based-expiry";
import { leaveItemKey, roundLeaveDays as round2 } from "./leave-item-key";
import { loadNoticeExpiryEvidence } from "./notice-expiry-store";
import { loadRestoredEarningYearLeave } from "./restored-leave-store";
import { loadFrozenCarryoverTerms } from "./vacation-carryover-terms";
import {
	type EmployeeVacationPolicyPeriod,
	loadEmployeeVacationPolicyPeriods,
} from "./vacation-policy-history";
import { vacationPolicyCalculationsEnabled } from "./vacation-policy-rollout";
import { loadCompanyDefaultVacationPolicy, type VacationPolicy } from "./vacation-policy-store";
import {
	resolveWeightedVacationPolicy,
	type WeightedVacationPolicy,
} from "./weighted-vacation-policy";
import type { WorkingWeekPeriod } from "./working-days";

export interface VacationBalances {
	/**
	 * Each employee's policy for the year: reference amounts weighted by month, with the combined
	 * policy/working-week rates the allowance converts (Absences ADR 0003).
	 */
	policies: Map<string, WeightedVacationPolicy>;
	configurations: Map<string, VacationBalanceConfiguration>;
	periods: Map<string, EmployeeVacationPolicyPeriod[]>;
	/** Each employee's working days per week over the year, for accrual postings. */
	workingWeeks: Map<string, WorkingWeekPeriod[]>;
	/** The organization's company default policy for the year; undefined when there is none. */
	policy: VacationPolicy | undefined;
	/** Only employees with complete policy coverage receive a numeric balance. */
	balances: Map<string, VacationBalance>;
	/** Each balance's adjustments by kind (#1105, #1106); same keys as `balances`. */
	adjustments: Map<string, VacationAdjustmentSums>;
	/**
	 * Requested people outside vacation for the year (#1996, `outsideVacationInYear`): only ever
	 * External Contractors, or External Contractors at some point without an employee day in the
	 * year. They have no vacation that year: no policy coverage, configuration or balance, so no
	 * coverage gap is reported for them, and no carry-over leaves or enters the year.
	 */
	externalContractors: Set<string>;
	/**
	 * Each balance's earning-year leave (#2080): the leave carried in by committed transfers plus
	 * the year's own leave, and the days of each charged with settled usage (approved and
	 * historical, not pending). The year-end transfer plans from this.
	 */
	yearLeave: Map<
		string,
		{
			carried: CarriedEarningYearLeave[];
			leave: EarningYearLeave[];
			/** Charged with approved and pending vacation, as the balance counts it. */
			used: Map<string, number>;
			settledUsed: Map<string, number>;
			/** The year's vacation charges, approved and pending, day by day. */
			charges: LeaveCharge[];
		}
	>;
	/**
	 * Each employee's additional leave for severe disability (#2139), already in the totals and the
	 * own-year leave; only employees with any are keys. Never on a balance: whoever hands a balance
	 * to someone else passes it through `balanceView`, which shows the employee and holders of the
	 * severe disability permission the whole balance with this line and anyone else only totals.
	 */
	additionalLeave: Map<string, AdditionalLeaveEntitlement>;
	/**
	 * In a committed year (#2141), the additional leave the records now derive beyond what the year
	 * was committed with, for HR review; never in the balance. Only employees with one are keys.
	 */
	additionalLeaveDifferences: Map<string, AdditionalLeaveDifference>;
}

/**
 * The carried leave a balance counts: the stored rows while the receiving allowance still holds
 * exactly their days. A later manual amount is final; it is read as one item of the earliest
 * earning year with the strongest protection among the rows, and the expiry job never touches it.
 */
function carriedLeaveForBalance(
	stored: readonly StoredEarningYearLeave[],
	liveDays: number,
	notices: Omit<Parameters<typeof applyNoticeDeadlines>[1], "usedBeforeDelivery">,
	/** The year's other leave and its charges: what a notice's delivery date had already used. */
	context: {
		otherLeave: readonly EarningYearLeave[];
		charges: readonly LeaveCharge[];
		incapacityAssumedAt?: Temporal.Instant;
	},
): CarriedEarningYearLeave[] {
	const storedDays = round2(stored.reduce((sum, row) => sum + row.capacity, 0));
	if (storedDays === round2(liveDays)) {
		// Undated days (restored, carried review days) never take a configured deadline. German
		// rows have none, so their undated days stay in the row, open to notices (#2084).
		// Restored § 208 days (#2141) always read as an item of their own that nothing dates.
		const neverExpiring = (row: StoredEarningYearLeave) => row.neverExpiringDays ?? 0;
		const splitsUndated = (row: StoredEarningYearLeave) =>
			row.undatedDays - neverExpiring(row) > 0 && establishesExpiry(row.protection);
		const splitsOff = (row: StoredEarningYearLeave) =>
			splitsUndated(row) || neverExpiring(row) > 0;
		const plain = stored.map((row) => ({
			...row,
			capacity: round2(
				row.capacity -
					row.reviewDays -
					neverExpiring(row) -
					(splitsUndated(row) ? row.undatedDays - neverExpiring(row) : 0),
			),
			debited: row.expiredAt !== null,
		}));
		const neverExpiringItems = stored
			.filter((row) => neverExpiring(row) > 0)
			.map((row): CarriedEarningYearLeave => ({
				...row,
				key: leaveItemKey({ kind: "never_expiring", rowId: row.key }),
				capacity: neverExpiring(row),
				configuredExpiry: null,
				incapacityExpiry: null,
				undated: true,
				neverExpires: true,
				debited: false,
			}));
		const usedBefore = new Map<string, ReadonlyMap<string, number>>();
		// Days a leave notice covers with a documented opportunity follow its deadline (#2084).
		const rows = applyNoticeDeadlines(plain, {
			...notices,
			usedBeforeDelivery: (deliveredOn) => {
				const known = usedBefore.get(deliveredOn);
				if (known) return known;
				// Never-expiring days (#2141) take charges in their usual order, though no notice covers them.
				const used = allocateLeaveCharges(
					[...plain, ...neverExpiringItems, ...context.otherLeave],
					context.charges.filter((charge) => charge.date < deliveredOn),
					notices.timezone,
				).used;
				usedBefore.set(deliveredOn, used);
				return used;
			},
		})
			.map((item) => (item.notice ? { ...item, debited: item.notice.debited } : item))
			.map((item) => {
				const assumedAt = context.incapacityAssumedAt;
				if (!assumedAt || item.protection !== "german_protection") return item;
				if (item.notice || item.incapacityExpiry) return item;
				const deadline = continuousIncapacityDeadline(item.earningYear, notices.timezone);
				return Temporal.Instant.compare(deadline, assumedAt) < 0
					? { ...item, incapacityExpiry: deadline }
					: item;
			})
			// A row whose days are all undated reads as its undated item alone.
			.filter(
				(item) =>
					item.capacity > 0 || !stored.some((row) => row.key === item.key && splitsOff(row)),
			);
		const undated = stored.filter(splitsUndated).map((row): CarriedEarningYearLeave => ({
			...row,
			key: leaveItemKey({ kind: "undated", rowId: row.key }),
			capacity: round2(row.undatedDays - neverExpiring(row)),
			configuredExpiry: null,
			incapacityExpiry: null,
			undated: true,
			debited: false,
		}));
		// Days under HR review (#2081) keep their earning year but lose the row's deadline.
		const reviews = stored
			.filter((row) => row.reviewDays > 0)
			.map((row): CarriedEarningYearLeave => ({
				...row,
				key: leaveItemKey({ kind: "review", rowId: row.key }),
				capacity: row.reviewDays,
				configuredExpiry: null,
				incapacityExpiry: null,
				undated: true,
				debited: false,
				underReview: true,
			}));
		return [...rows, ...undated, ...neverExpiringItems, ...reviews];
	}
	const protectedRow = stored.find((row) => !establishesExpiry(row.protection));
	const datedExpiry = stored
		.map((row) => establishedExpiry(row))
		.filter((expiry) => expiry !== null)
		.toSorted((a, b) => a.epochMilliseconds - b.epochMilliseconds)[0];
	const first = stored.toSorted((a, b) => a.earningYear - b.earningYear)[0];
	return [
		{
			...first,
			key: leaveItemKey({ kind: "manual", transferId: first.transferId }),
			portion: "all",
			protection: protectedRow?.protection ?? "policy_terms",
			capacity: Math.max(0, round2(liveDays)),
			configuredExpiry: protectedRow ? first.configuredExpiry : (datedExpiry ?? null),
			// A manual amount is final: a confirmed incapacity deadline never dates it.
			incapacityExpiry: null,
			debited: false,
		},
	];
}

/**
 * The vacation balance of each employee for a year (#1111): the one server-side computation behind
 * the employee's Absences page, the dashboard, the manager view, the admin vacation pages and the
 * proration notice, so they always agree.
 *
 * The admitted organization resolves dated employee policies; staged and earlier years retain the
 * company default. Each balance
 * starts from the prorated allowance (#1110), adds carryover and every adjustment (#1105, #1106),
 * subtracts approved and pending vacation in the calendar year, and reports overdrawn vacation.
 * `timezone` is the organization's, for the carryover expiry; `currentDate` decides whether the
 * carryover has expired and defaults to now.
 */
export async function loadVacationBalances(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeIds: readonly string[];
		year: number;
		timezone: string;
		currentDate?: Date;
		/**
		 * When the committed-year predicate of the additional leave is read (#2141); defaults to
		 * `currentDate`. The year-end reads the source year at its last instant but as committed now.
		 */
		committedYearsAsOf?: Date;
		employeeEmploymentStartDateOverrides?: ReadonlyMap<string, string>;
		accrualDaysOverrides?: ReadonlyMap<string, number>;
		carryoverDaysOverrides?: ReadonlyMap<string, string>;
		/**
		 * False skips looking back at earlier years for the usage since a leave notice's delivery
		 * (`leaveYearUsageSince`); that look-back itself reads earlier years without it.
		 */
		noticeUsageHistory?: boolean;
		/**
		 * The instant of a release (#2081, #2085): German-protected days whose 15-month deadline
		 * passed by then are read as if HR had confirmed continuous incapacity, so days a timely
		 * request held past that deadline go to review before HR's finding. Only for that check.
		 */
		incapacityAssumedAt?: Temporal.Instant;
		/** Reviewed aggregate proposed by an authorized historical-usage preview. */
		previouslyTakenOverride?: { employeeId: string; days: number };
		/**
		 * Keeps notes meant for HR only in the allowances, such as a youth minimum that could not be
		 * assessed (#2137). Only HR reads set it; every other balance is stripped of them.
		 */
		hrNotes?: boolean;
		/** Proposed dated history uses the production calculator during reconciliation review. */
		absenceChanges?: readonly {
			existingAbsenceId?: string;
			absence: AbsenceWithCategory;
		}[];
	},
): Promise<VacationBalances> {
	const { organizationId, year } = input;
	const policy = await loadCompanyDefaultVacationPolicy(database, {
		organizationId,
		year,
	});
	const requestedIds = [...new Set(input.employeeIds)];
	const organizationEmployeeIds = requestedIds.length
		? (
				await database.query.employee.findMany({
					where: and(
						eq(employee.organizationId, organizationId),
						inArray(employee.id, requestedIds),
					),
					columns: { id: true },
				})
			).map((row) => row.id)
		: [];
	// An External Contractor has no vacation in a year without an employee day (#1996).
	const externalContractors = new Set<string>();
	const employmentsByEmployee: Awaited<ReturnType<typeof loadEmployeeEmployments>> =
		organizationEmployeeIds.length > 0
			? await loadEmployeeEmployments(database, {
					organizationId,
					employeeIds: organizationEmployeeIds,
				})
			: new Map();
	for (const [employeeId, employments] of employmentsByEmployee) {
		if (outsideVacationInYear(employments, year)) externalContractors.add(employeeId);
	}
	const employeeIds = organizationEmployeeIds.filter((id) => !externalContractors.has(id));
	if (employeeIds.length === 0) {
		return {
			policy,
			policies: new Map(),
			configurations: new Map(),
			periods: new Map(),
			workingWeeks: new Map(),
			balances: new Map(),
			adjustments: new Map(),
			externalContractors,
			yearLeave: new Map(),
			additionalLeave: new Map(),
			additionalLeaveDifferences: new Map(),
		};
	}

	const startOfYear = Temporal.PlainDate.from({
		year,
		month: 1,
		day: 1,
	}).toString();
	const endOfYear = Temporal.PlainDate.from({
		year,
		month: 12,
		day: 31,
	}).toString();
	// One after another: `database` may be one connection, and pg@9 refuses a query while another is executing.
	const policyCalculationsEnabled = await vacationPolicyCalculationsEnabled(
		database,
		organizationId,
		year,
	);
	const workingWeeks =
		year >= FIRST_WORKING_WEEK_YEAR
			? await loadWorkingWeekPeriodsForEmployees(database, {
					organizationId,
					employeeIds,
					startDate: startOfYear,
					endDate: endOfYear,
				})
			: new Map<string, WorkingWeekPeriod[]>();
	const periods = policyCalculationsEnabled
		? await loadEmployeeVacationPolicyPeriods(database, {
				organizationId,
				employeeIds,
				startDate: startOfYear,
				endDate: endOfYear,
			})
		: new Map(
				employeeIds.map((id) => [
					id,
					[
						{
							startDate: startOfYear,
							endDate: endOfYear,
							resolution: { status: "legacy" as const, policy },
						},
					],
				]),
			);
	// German statutory entitlement (#2135) follows the policies' German designation, behind the gate.
	const germanStatutoryPolicyIds = policyCalculationsEnabled
		? await loadGermanStatutoryPolicyIds(database, { organizationId, periods })
		: undefined;
	const policies = new Map<string, WeightedVacationPolicy>();
	const configurations = new Map<string, VacationBalanceConfiguration>();
	for (const [employeeId, employeePeriods] of periods) {
		const result = resolveWeightedVacationPolicy(employeePeriods, {
			year,
			workingWeeks: workingWeeks.get(employeeId),
			germanStatutoryPolicyIds,
		});
		configurations.set(employeeId, result.configuration);
		if (result.policy) policies.set(employeeId, result.policy);
	}
	if (policies.size === 0)
		return {
			policy,
			policies,
			configurations,
			periods,
			workingWeeks,
			balances: new Map(),
			adjustments: new Map(),
			externalContractors,
			yearLeave: new Map(),
			additionalLeave: new Map(),
			additionalLeaveDifferences: new Map(),
		};
	const overrides = await loadEmployeeVacationOverrides(database, {
		organizationId,
		employeeIds,
		year,
	});
	for (const [employeeId, days] of input.carryoverDaysOverrides ?? []) {
		overrides.set(employeeId, {
			customAnnualDays: null,
			...overrides.get(employeeId),
			customCarryoverDays: days,
		});
	}
	const currentDate = input.currentDate ?? currentTimestamp();
	// Only employees of the organization get an allowance, and so a balance.
	const allowances = await loadProratedVacationAllowances(database, {
		organizationId,
		employeeIds,
		year,
		policies,
		overrides,
		employeeEmploymentStartDateOverrides: input.employeeEmploymentStartDateOverrides,
		// An accrual policy's statutory floor as entitled at the evaluation time (#2136).
		asOf: plainDateAt(instantFromDate(currentDate), input.timezone),
	});
	// Additional leave for severe disability (#2139): a statutory component derived when read.
	const additionalLeaveResult = await loadAdditionalLeave(database, {
		organizationId,
		year,
		// Whether the year is closed, for the committed-year predicate (#2141).
		timezone: input.timezone,
		currentDate: input.committedYearsAsOf ?? input.currentDate ?? currentTimestamp(),
		germanStatutoryPolicyIds,
		periods,
		policies,
		// An employment-date correction preview proposes its start dates here as well.
		employments: input.employeeEmploymentStartDateOverrides?.size
			? await loadEmployeeEmployments(database, {
					organizationId,
					employeeIds,
					employeeEmploymentStartDateOverrides: input.employeeEmploymentStartDateOverrides,
				})
			: employmentsByEmployee,
	});
	const entitlements = additionalLeaveResult.entitlements;
	const absences = await database.query.absenceEntry.findMany({
		where: and(
			or(isNull(absenceEntry.organizationId), eq(absenceEntry.organizationId, organizationId)),
			inArray(absenceEntry.employeeId, employeeIds),
			lte(absenceEntry.startDate, endOfYear),
			gte(absenceEntry.endDate, startOfYear),
		),
		with: { category: true },
	});
	const workingDays = await loadWorkingDaysForEmployees(database, {
		organizationId,
		employeeIds,
		startDate: startOfYear,
		endDate: endOfYear,
	});
	const adjustmentSums = await loadVacationAdjustmentSums(database, {
		organizationId,
		employeeIds,
		year,
	});
	const frozenCarryovers = await loadFrozenCarryoverTerms(database, {
		organizationId,
		employeeIds,
		year,
	});
	const carriedLeave = await loadCarriedEarningYearLeave(database, {
		organizationId,
		employeeIds,
		receivingYear: year,
	});
	// Only German-protected carried leave can lapse through a leave notice (#2084).
	const noticeEvidence = await loadNoticeExpiryEvidence(database, {
		organizationId,
		employeeIds: [...carriedLeave]
			.filter(([, rows]) => rows.some((row) => row.protection === "german_protection"))
			.map(([employeeId]) => employeeId),
	});
	// A notice delivered in an earlier year no longer covers the days used since (#2084).
	if (input.noticeUsageHistory !== false)
		for (const [employeeId, notices] of noticeEvidence.notices)
			noticeEvidence.notices.set(
				employeeId,
				await withUsageBeforeYear(database, {
					organizationId,
					employeeId,
					year,
					timezone: input.timezone,
					notices,
				}),
			);
	const restoredLeave = await loadRestoredEarningYearLeave(database, {
		organizationId,
		employeeIds,
		year,
	});
	// Days released for review after their own year closed are held in this year (#2081).
	const heldReviews = await loadReviewsHeldInYear(database, { organizationId, employeeIds, year });
	// The year's own leave is earned under the policy in effect on its last day.
	const earningPolicyIds = new Map(
		[...periods].map(([employeeId, employeePeriods]) => {
			const last = employeePeriods.findLast((period) => period.endDate >= endOfYear)?.resolution;
			return [
				employeeId,
				last?.status === "resolved" || last?.status === "legacy" ? (last.policy?.id ?? null) : null,
			];
		}),
	);
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId,
		policyIds: [...earningPolicyIds.values()],
	});
	// Legacy carryover keeps the protection of the year it was earned in (#2080).
	const legacyCarryoverProtected = !(await legacyCarryoverFollowsPolicyTerms(database, {
		organizationId,
		receivingYear: year,
	}));

	const effectiveAbsences: AbsenceWithCategory[] = (
		absences as unknown as AbsenceWithCategory[]
	).filter((row) => !input.absenceChanges?.some((change) => change.existingAbsenceId === row.id));
	effectiveAbsences.push(...(input.absenceChanges?.map((change) => change.absence) ?? []));
	const absencesByEmployee = Map.groupBy(effectiveAbsences, (absence) => absence.employeeId);

	const balances = new Map<string, VacationBalance>();
	const adjustments = new Map<string, VacationAdjustmentSums>();
	const yearLeave: VacationBalances["yearLeave"] = new Map();
	const additionalLeave: VacationBalances["additionalLeave"] = new Map();
	for (const [employeeId, loadedAllowance] of allowances) {
		const allowance = input.hrNotes ? loadedAllowance : withoutHrNotes(loadedAllowance);
		const employeePolicy = policies.get(employeeId);
		if (!employeePolicy) continue;
		const sums = adjustmentSums.get(employeeId) ?? { manual: 0, accrual: 0 };
		if (input.accrualDaysOverrides?.has(employeeId))
			sums.accrual = input.accrualDaysOverrides.get(employeeId) ?? sums.accrual;
		adjustments.set(employeeId, sums);
		const entitlement = entitlements.get(employeeId);
		const frozenCarryover =
			frozenCarryovers.get(employeeId)?.allowanceId === overrides.get(employeeId)?.allowanceId &&
			frozenCarryovers.has(employeeId)
				? frozenCarryovers.get(employeeId)
				: undefined;
		const earningPolicyId = earningPolicyIds.get(employeeId) ?? null;
		const previouslyTakenDays =
			input.previouslyTakenOverride?.employeeId === employeeId
				? input.previouslyTakenOverride.days
				: (sums.previouslyTaken ?? 0);
		const isWorkingDay = workingDays.get(employeeId);
		const employeeAbsences = absencesByEmployee.get(employeeId) ?? [];
		const allowanceDays = startingAllowanceDays({
			policy: employeePolicy,
			allowance,
			employeeAllowance: overrides.get(employeeId) ?? null,
			// The statutory floor tops up the posted accrual on read (#2136).
			accrualDays: sums.accrual ?? 0,
		});
		const ownYear: OwnYearLeaveTerms = {
			earningPolicyId,
			additionalLeave: entitlement,
			classification: earningPolicyId ? classifications.get(earningPolicyId) : undefined,
			// The effective statutory minimum's share, so a youth minimum is never extra days (#2135).
			statutoryDays: ownYearStatutoryDays({
				policy: employeePolicy,
				allowance,
				earnedDays: allowanceDays + (sums.accrual ?? 0),
			}),
		};
		// Historical leave HR restored into this year (#2087) keeps its own earning year and policy.
		const restored = [
			...(restoredLeave.get(employeeId) ?? []),
			...(heldReviews.get(employeeId) ?? []),
		];
		const own = ownYearLeave(year, allowanceDays + vacationAdjustmentTotal(sums), ownYear);
		const chargesFor = (settledOnly: boolean) =>
			vacationCharges({
				absences: employeeAbsences,
				year,
				isWorkingDay: isWorkingDay ?? mondayToFriday,
				previouslyTakenDays,
				settledOnly,
			});
		const charges = chargesFor(false);
		// Rows that carried nothing (everything forfeited at year-end) stay history only.
		const stored = frozenCarryover
			? (carriedLeave.get(employeeId) ?? []).filter((row) => row.days > 0)
			: [];
		const carried = stored.length
			? carriedLeaveForBalance(
					stored,
					Number(overrides.get(employeeId)?.customCarryoverDays ?? 0),
					{
						receivingYear: year,
						timezone: input.timezone,
						notices: noticeEvidence.notices.get(employeeId) ?? [],
						debits: noticeEvidence.debits.get(employeeId) ?? [],
					},
					{
						otherLeave: [...restored, ...own],
						charges,
						incapacityAssumedAt: input.incapacityAssumedAt,
					},
				)
			: [];
		const leave = [...carried, ...restored, ...own];
		yearLeave.set(employeeId, {
			carried,
			leave,
			used: allocateLeaveCharges(leave, charges, input.timezone).used,
			settledUsed: allocateLeaveCharges(leave, chargesFor(true), input.timezone).used,
			charges,
		});
		const balance = calculateVacationBalance({
				frozenCarryover,
				earningYearLeave:
					carried.length || restored.length ? { carried, restored, ownYear } : undefined,
				legacyCarryoverProtected,
				organizationAllowance: {
					...employeePolicy,
					allowCarryover: policy?.allowCarryover ?? false,
					carryoverExpiryMonths: policy?.carryoverExpiryMonths ?? null,
				},
				employeeAllowance: overrides.get(employeeId) ?? null,
				allowance,
				absences: employeeAbsences,
				isWorkingDay,
				currentDate,
				year,
				adjustmentTotal: vacationAdjustmentTotal(sums),
				accrualDays: sums.accrual ?? 0,
				previouslyTakenDays,
				timezone: input.timezone,
				additionalLeave: entitlement,
			});
		balances.set(employeeId, balance);
		if (entitlement) additionalLeave.set(employeeId, entitlement);
	}
	return {
		policy,
		policies,
		configurations,
		periods,
		workingWeeks,
		balances,
		adjustments,
		externalContractors,
		yearLeave,
		additionalLeave,
		additionalLeaveDifferences: additionalLeaveResult.differences,
	};
}

/**
 * The days of `leaveYear` the employee used from the organization-local date `since` until the
 * start of `untilYear`, read from each of those years' balances in the charge order (#2084).
 */
export async function leaveYearUsageSince(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		leaveYear: number;
		since: string;
		untilYear: number;
		timezone: string;
	},
): Promise<number> {
	let used = 0;
	// One after another: `database` may be one connection.
	for (let year = Temporal.PlainDate.from(input.since).year; year < input.untilYear; year++) {
		const balances = await loadVacationBalances(database, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			year,
			timezone: input.timezone,
			noticeUsageHistory: false,
		});
		const yearLeave = balances.yearLeave.get(input.employeeId);
		if (!yearLeave) continue;
		const before =
			input.since > `${year}-01-01`
				? allocateLeaveCharges(
						yearLeave.leave,
						yearLeave.charges.filter((charge) => charge.date < input.since),
						input.timezone,
					).used
				: new Map<string, number>();
		for (const item of yearLeave.leave)
			if (item.earningYear === input.leaveYear)
				used += (yearLeave.used.get(item.key) ?? 0) - (before.get(item.key) ?? 0);
	}
	return round2(Math.max(0, used));
}

/** Each notice delivered before `year` that dates leave in `year`, less its usage since. */
async function withUsageBeforeYear(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		year: number;
		timezone: string;
		notices: readonly NoticeExpiryEvidence[];
	},
): Promise<NoticeExpiryEvidence[]> {
	const result: NoticeExpiryEvidence[] = [];
	for (const notice of input.notices) {
		const applies =
			notice.deliveredOn < `${input.year}-01-01` &&
			notice.deadline.toZonedDateTimeISO(input.timezone).year === input.year;
		result.push(
			applies
				? {
						...notice,
						usedBeforeYear: await leaveYearUsageSince(database, {
							organizationId: input.organizationId,
							employeeId: input.employeeId,
							leaveYear: notice.leaveYear,
							since: notice.deliveredOn,
							untilYear: input.year,
							timezone: input.timezone,
						}),
					}
				: notice,
		);
	}
	return result;
}

/**
 * The vacation policies of the periods that HR designated for German leave rules (#2080). The
 * designation also covers German statutory entitlement, such as the youth minimum (#2135).
 */
async function loadGermanStatutoryPolicyIds(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		periods: ReadonlyMap<string, readonly EmployeeVacationPolicyPeriod[]>;
	},
): Promise<Set<string>> {
	const policyIds = [...input.periods.values()].flatMap((periods) =>
		periods.map((period) =>
			"policy" in period.resolution ? period.resolution.policy?.id : undefined,
		),
	);
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds,
	});
	return new Set(
		[...classifications]
			.filter(([, classification]) => classification.expiryRules === "german")
			.map(([policyId]) => policyId),
	);
}
