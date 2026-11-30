import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { vacationCarryoverTransfer } from "@/db/schema";
import { severeDisabilityCommittedLeave } from "@/db/schema/severe-disability";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { roundLeaveDays } from "../leave-item-key";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { type EmploymentStint, FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import type { EmployeeVacationPolicyPeriod } from "../vacation-policy-history";
import type { WeightedVacationPolicy } from "../weighted-vacation-policy";
import {
	type AdditionalLeaveEntitlement,
	additionalLeaveForYear,
	type DateSpan,
} from "./additional-leave";
import { loadEmployeesPeriodsBetween } from "./store";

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
 * Seams: days HR states were already granted (#2140) are subtracted from `days` per year, before
 * committed years are applied. A committed year (#2141: a year-end carryover transfer exists for
 * it) never recomputes: its entitlement is the one it was committed with
 * (`severe_disability_committed_leave`), and where the records now derive more, the surplus is a
 * historical difference for HR review (`differences`), neither outstanding nor spendable.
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
	},
): Promise<{
	entitlements: Map<string, AdditionalLeaveEntitlement>;
	differences: Map<string, AdditionalLeaveDifference>;
}> {
	const result = new Map<string, AdditionalLeaveEntitlement>();
	const german = input.germanStatutoryPolicyIds;
	if (!german?.size || input.year < FIRST_WORKING_WEEK_YEAR)
		return { entitlements: result, differences: new Map() };
	const rows = await loadEmployeesPeriodsBetween(database, {
		organizationId: input.organizationId,
		employeeIds: [...input.policies.keys()],
		from: `${input.year}-01-01`,
		until: `${input.year}-12-31`,
	});
	for (const [employeeId, status] of Map.groupBy(rows, (row) => row.employeeId)) {
		const rates = input.policies.get(employeeId)?.allowanceRates ?? [];
		const leave = additionalLeaveForYear({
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
		if (!leave || leave.days <= 0) continue;
		result.set(employeeId, {
			...leave,
			earningPolicyId: earningPolicyOf(
				input.periods.get(employeeId) ?? [],
				leave.qualifyingDates,
				german,
			),
		});
	}
	return applyCommittedYears(database, {
		organizationId: input.organizationId,
		year: input.year,
		employeeIds: [...input.policies.keys()],
		derived: result,
	});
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

/**
 * Replaces each committed year's derived entitlement with the one it was committed with. A year is
 * committed for an employee once its year-end carryover transfer exists, whatever its outcome.
 */
async function applyCommittedYears(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		year: number;
		employeeIds: readonly string[];
		derived: ReadonlyMap<string, AdditionalLeaveEntitlement>;
	},
): Promise<{
	entitlements: Map<string, AdditionalLeaveEntitlement>;
	differences: Map<string, AdditionalLeaveDifference>;
}> {
	const entitlements = new Map(input.derived);
	const differences = new Map<string, AdditionalLeaveDifference>();
	if (!input.employeeIds.length) return { entitlements, differences };
	const committed = await database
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
	for (const row of committed) {
		const derived = input.derived.get(row.employeeId);
		const committedDays = row.days === null ? 0 : roundLeaveDays(Number(row.days));
		if (row.days === null || row.rule === null) entitlements.delete(row.employeeId);
		else
			entitlements.set(row.employeeId, {
				days: committedDays,
				rule: row.rule,
				earningPolicyId: row.earningPolicyId,
				qualifyingDates: derived?.qualifyingDates ?? [],
			});
		if (derived && roundLeaveDays(derived.days) > committedDays)
			differences.set(row.employeeId, { year: input.year, committedDays, derived });
	}
	return { entitlements, differences };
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
