import "server-only";

import { and, eq, gte, inArray } from "drizzle-orm";
import { vacationAdjustment, vacationCarryoverTransfer } from "@/db/schema";
import { severeDisabilityCommittedLeave } from "@/db/schema/severe-disability";
import { calendarYearAt, instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { roundLeaveDays } from "../leave-item-key";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { leaveYearEnd } from "../earning-year-leave";
import { type EmploymentStint, FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import type { EmployeeVacationPolicyPeriod } from "../vacation-policy-history";
import type { WeightedVacationPolicy } from "../weighted-vacation-policy";
import {
	type AdditionalLeaveEntitlement,
	additionalLeaveForYear,
	type DateSpan,
	withoutAlreadyGranted,
} from "./additional-leave";
import {
	loadEmployeesAlreadyGranted,
	loadEmployeesAlreadyGrantedAsOf,
} from "./already-granted-store";
import { loadEmployeesPeriodsAsOf, loadEmployeesPeriodsBetween } from "./store";
/**
 * Each employee's additional leave for severe disability of the year (#2139), derived at read
 * time from the severe disability records, the employments and the vacation policy periods. Only
 * behind the vacation policy calculation rollout gate and from 2026; only employees with any
 * additional leave are keys. Server-side and without an actor: callers show the component only to
 * the employee and to holders of the severe disability permission (`revealAdditionalLeave`).
 *
 * The German designation is #2135's: the allowance rates flagged `germanStatutoryEntitlement`
 * give the designated dates, and the designated policies name the one the days were earned
 * under (the last in the year).
 *
 * Days HR states were already granted (#2140) are subtracted from `days` per year, never below 0,
 * by `withoutAlreadyGranted` (`additional-leave.ts`); a positive entitlement fully offset stays a
 * key at 0 days with its `alreadyGrantedDays`. That one net-entitlement step is `derive`: the open
 * year, a committed year's difference and a posted year's baseline all go through it. The fresh
 * derivation reads the stated days live, so changing them changes a pending difference at once;
 * a posted year's baseline reads them as they stood at the close, so a later statement never
 * rewrites the committed year (ADR 0005) nor slips past review.
 *
 * A committed year (#2141, `loadCommittedYears`) never recomputes:
 * its entitlement is its baseline, and where the records now derive more, the surplus is a
 * historical difference for HR review (`differences`), neither outstanding nor spendable. The
 * baseline applies even when fresh derivation is skipped (gate off, no German policy in the
 * query), so a committed year never depends on who else is read with the employee.
 */
export async function loadAdditionalLeave(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		year: number;
		/**
		 * The policies designated for German leave rules, as the store passes them to the weighted
		 * policy; undefined outside the vacation policy calculation rollout gate.
		 */
		germanStatutoryPolicyIds: ReadonlySet<string> | undefined;
		periods: ReadonlyMap<string, readonly EmployeeVacationPolicyPeriod[]>;
		policies: ReadonlyMap<string, WeightedVacationPolicy>;
		employments: ReadonlyMap<string, { employments: readonly EmploymentStint[] }>;
		/** The organization's timezone and the balance's current date: whether the year is closed. */
		timezone: string;
		currentDate: Date;
	},
): Promise<{
	entitlements: Map<string, AdditionalLeaveEntitlement>;
	differences: Map<string, AdditionalLeaveDifference>;
}> {
	if (input.year < FIRST_WORKING_WEEK_YEAR)
		return { entitlements: new Map(), differences: new Map() };
	const employeeIds = [...input.policies.keys()];
	const german = input.germanStatutoryPolicyIds;
	/**
	 * Each employee's net entitlement from the given status periods, less the days HR states were
	 * already granted (#2140); no key without a positive derived entitlement.
	 */
	const derive = async (
		rows: readonly { employeeId: string; validFrom: string; validUntil: string | null }[],
		/** The stated days as of an earlier instant, for a baseline; read live when absent. */
		statedDays?: ReadonlyMap<string, number>,
	) => {
		const result = new Map<string, AdditionalLeaveEntitlement>();
		if (!german?.size) return result;
		const grouped = Map.groupBy(rows, (row) => row.employeeId);
		// Days HR states the custom allowance or adjustments already include; nothing else counts.
		const scope = {
			organizationId: input.organizationId,
			employeeIds: [...grouped.keys()],
			leaveYear: input.year,
		};
		const alreadyGranted = statedDays ?? (await loadEmployeesAlreadyGranted(database, scope));
		for (const [employeeId, status] of grouped) {
			const rates = input.policies.get(employeeId)?.allowanceRates ?? [];
			const derived = additionalLeaveForYear({
				year: input.year,
				statusPeriods: status.map((row) => ({
					validFrom: parsePlainDate(row.validFrom),
					validUntil: row.validUntil === null ? null : parsePlainDate(row.validUntil),
				})),
				employments: input.employments.get(employeeId)?.employments ?? [],
				germanDates: rates
					.filter((rate) => rate.germanStatutoryEntitlement)
					.map(({ startDate, endDate }) => ({ startDate, endDate })),
				workingWeeks: rates,
			});
			// Only a positive derived entitlement is a component; fully offset, it stays at 0 days.
			if (!derived || derived.days <= 0) continue;
			const leave = withoutAlreadyGranted(derived, alreadyGranted.get(employeeId) ?? 0);
			result.set(employeeId, {
				...leave,
				earningPolicyId: earningPolicyOf(
					input.periods.get(employeeId) ?? [],
					leave.qualifyingDates,
					german,
				),
			});
		}
		return result;
	};
	const span = { from: `${input.year}-01-01`, until: `${input.year}-12-31` };
	const derived = german?.size
		? await derive(
				await loadEmployeesPeriodsBetween(database, {
					organizationId: input.organizationId,
					employeeIds,
					...span,
				}),
			)
		: new Map<string, AdditionalLeaveEntitlement>();
	const committed = await loadCommittedYears(database, {
		organizationId: input.organizationId,
		employeeIds,
		year: input.year,
		timezone: input.timezone,
		currentDate: input.currentDate,
	});
	// A posted year without a transfer: the status as recorded when the year closed.
	const postedOnly = [...committed].filter(([, year]) => !year.transfer).map(([id]) => id);
	const close = new Date(leaveYearEnd(input.year, input.timezone).epochMilliseconds);
	let atClose = new Map<string, AdditionalLeaveEntitlement>();
	if (postedOnly.length && german?.size) {
		const asOf = { organizationId: input.organizationId, employeeIds: postedOnly, at: close };
		const status = await loadEmployeesPeriodsAsOf(database, { ...asOf, ...span });
		const granted = await loadEmployeesAlreadyGrantedAsOf(database, {
			...asOf,
			leaveYear: input.year,
		});
		// One read of the stated days at the close, for the baseline and its ambiguity alike.
		atClose = await derive(status.periods, granted.days);
		// Fail closed: a record whose writes after the close cannot be ordered has an unknown
		// baseline. It counts none, so the whole derived amount waits for HR review; never a guess.
		for (const employeeId of [...status.ambiguous, ...granted.ambiguous])
			atClose.delete(employeeId);
	}
	const entitlements = new Map(derived);
	const differences = new Map<string, AdditionalLeaveDifference>();
	for (const [employeeId, year] of committed) {
		const fresh = derived.get(employeeId);
		const baseline = year.transfer ? year.snapshot : (atClose.get(employeeId) ?? null);
		if (baseline)
			entitlements.set(employeeId, {
				...baseline,
				qualifyingDates: baseline.qualifyingDates.length
					? baseline.qualifyingDates
					: (fresh?.qualifyingDates ?? []),
			});
		else entitlements.delete(employeeId);
		const committedDays = baseline ? roundLeaveDays(baseline.days) : 0;
		if (fresh && roundLeaveDays(fresh.days) > committedDays)
			differences.set(employeeId, { year: input.year, committedDays, derived: fresh });
	}
	return { entitlements, differences };
}

/**
 * The additional leave of a committed year the records now derive beyond what the year was
 * committed with (#2141). Server-side only: never on a balance, and shown only to holders of the
 * severe disability permission through the review (`retroactive-review.ts`).
 */
export interface AdditionalLeaveDifference {
	year: number;
	/** The days the year was committed with; 0 when it counted none. */
	committedDays: number;
	/** What the records derive now, after any days already granted (#2140). */
	derived: AdditionalLeaveEntitlement;
}

/** Why a leave year is committed for an employee, and its § 208 baseline when known. */
export type CommittedYear =
	| {
			/** The year-end carryover transfer exists (whatever its outcome). */
			transfer: true;
			/** What the year counted when committed; null for none. */
			snapshot: AdditionalLeaveEntitlement | null;
	  }
	| {
			/** Closed with accrual postings, but no transfer (the year-end skipped the employee). */
			transfer: false;
	  };

/**
 * The one committed-year predicate (#2141) the balance, request validation and the review share.
 * A leave year is committed for an employee once
 *
 * - its year-end carryover transfer exists, whatever its outcome: its baseline is the additional
 *   leave the transfer recorded (`severe_disability_committed_leave`). No row means it counted
 *   none. That is accurate, not a gap: the status record (#2138), the additional leave (#2139) and
 *   this review ship together, so no year committed before them had a status to count;
 * - or, without a transfer, it has closed in the organization's timezone (as of `currentDate`)
 *   and holds accrual postings: its baseline is what the status as recorded at the year's last
 *   instant derives (reconstructed from the record's audit trail), so a status entered or moved
 *   back later is reviewed, while one already known at the close keeps counting.
 *
 * Only employees with a committed `year` are keys.
 */
export async function loadCommittedYears(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeIds: readonly string[];
		year: number;
		timezone: string;
		currentDate: Date;
	},
): Promise<Map<string, CommittedYear>> {
	const result = new Map<string, CommittedYear>();
	if (!input.employeeIds.length || input.year < FIRST_WORKING_WEEK_YEAR) return result;
	const transfers = await database
		.select({
			employeeId: vacationCarryoverTransfer.employeeId,
			days: severeDisabilityCommittedLeave.days,
			rule: severeDisabilityCommittedLeave.rule,
			earningPolicyId: severeDisabilityCommittedLeave.earningPolicyId,
		})
		.from(vacationCarryoverTransfer)
		.leftJoin(
			severeDisabilityCommittedLeave,
			and(
				eq(severeDisabilityCommittedLeave.organizationId, input.organizationId),
				eq(severeDisabilityCommittedLeave.employeeId, vacationCarryoverTransfer.employeeId),
				eq(severeDisabilityCommittedLeave.year, input.year),
			),
		)
		.where(
			and(
				eq(vacationCarryoverTransfer.organizationId, input.organizationId),
				inArray(vacationCarryoverTransfer.employeeId, [...input.employeeIds]),
				eq(vacationCarryoverTransfer.sourceYear, input.year),
			),
		);
	for (const row of transfers)
		result.set(row.employeeId, {
			transfer: true,
			snapshot:
				row.days === null || row.rule === null
					? null
					: {
							days: roundLeaveDays(Number(row.days)),
							rule: row.rule,
							earningPolicyId: row.earningPolicyId,
							qualifyingDates: [],
						},
		});
	const closed = calendarYearAt(instantFromDate(input.currentDate), input.timezone) > input.year;
	const rest = input.employeeIds.filter((id) => !result.has(id));
	if (!closed || !rest.length) return result;
	const posted = await database
		.selectDistinct({ employeeId: vacationAdjustment.employeeId })
		.from(vacationAdjustment)
		.where(
			and(
				inArray(vacationAdjustment.employeeId, rest),
				eq(vacationAdjustment.year, input.year),
				eq(vacationAdjustment.kind, "accrual"),
			),
		);
	for (const row of posted) result.set(row.employeeId, { transfer: false });
	return result;
}

/**
 * The leave years from 2026 in which the employee has committed evidence, a transfer or accrual
 * postings, oldest first; `loadCommittedYears` decides which of them are committed.
 */
export async function loadCandidateCommittedYears(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string },
): Promise<number[]> {
	const transfers = await database
		.selectDistinct({ year: vacationCarryoverTransfer.sourceYear })
		.from(vacationCarryoverTransfer)
		.where(
			and(
				eq(vacationCarryoverTransfer.organizationId, input.organizationId),
				eq(vacationCarryoverTransfer.employeeId, input.employeeId),
				gte(vacationCarryoverTransfer.sourceYear, FIRST_WORKING_WEEK_YEAR),
			),
		);
	const postings = await database
		.selectDistinct({ year: vacationAdjustment.year })
		.from(vacationAdjustment)
		.where(
			and(
				eq(vacationAdjustment.employeeId, input.employeeId),
				eq(vacationAdjustment.kind, "accrual"),
				gte(vacationAdjustment.year, FIRST_WORKING_WEEK_YEAR),
			),
		);
	return [...new Set([...transfers, ...postings].map((row) => row.year))].toSorted((a, b) => a - b);
}
/**
 * The German-designated policy the days were earned under: the one of the latest designated
 * period that overlaps a qualifying date, so a designated policy that only applied after the
 * status ended, or a later non-German one, never takes them.
 */
function earningPolicyOf(
	periods: readonly EmployeeVacationPolicyPeriod[],
	qualifyingDates: readonly DateSpan[],
	german: ReadonlySet<string>,
): string | null {
	const overlapping = periods.filter((period) => {
		const policyId = policyIdOf(period);
		return (
			policyId !== undefined &&
			german.has(policyId) &&
			qualifyingDates.some(
				(span) => period.startDate <= span.endDate && period.endDate >= span.startDate,
			)
		);
	});
	const latest = overlapping.toSorted((a, b) => a.startDate.localeCompare(b.startDate)).at(-1);
	return latest ? (policyIdOf(latest) ?? null) : null;
}

/** The resolved policy of a period; none while the period is missing or conflicting. */
function policyIdOf(period: EmployeeVacationPolicyPeriod): string | undefined {
	return period.resolution.status === "resolved" ? period.resolution.policy.id : undefined;
}
