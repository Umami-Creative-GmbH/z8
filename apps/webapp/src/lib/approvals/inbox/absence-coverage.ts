import {
	type CoverageEvidenceGap,
	evaluateAbsenceCoverage as evaluateCoverage,
} from "@/lib/absences/coverage-evidence";
import { type StoredCoworkerLeave, toCoverageLeave } from "@/lib/absences/coworker-leave";
import type { AbsenceDurationInput } from "@/lib/absences/duration";
import type { DayOfWeek } from "@/lib/coverage/domain/entities/coverage-rule";
import type { AbsenceSubmittedCoverage } from "../evidence/absence-facts";

export interface CoverageShift {
	id: string;
	organizationId: string;
	employeeId: string | null;
	subareaId: string;
	date: string;
	startTime: string;
	endTime: string;
}
export interface CoverageRule {
	subareaName?: string;
	id: string;
	organizationId: string;
	subareaId: string;
	dayOfWeek: DayOfWeek;
	startTime: string;
	endTime: string;
	minimumStaffCount: number;
}
export interface CoverageAbsence extends StoredCoworkerLeave {
	id: string;
	organizationId: string;
}
export interface AbsenceCoverageInput {
	organizationId: string;
	employeeId: string;
	/** The organization's zone, in which every date and wall-clock time is read. */
	timezone: string;
	coverage: AbsenceSubmittedCoverage;
	shifts: readonly CoverageShift[];
	rules: readonly CoverageRule[];
	absences: readonly CoverageAbsence[];
	/** Colleagues' leave could not be read; shortages on the roster alone still hold. */
	leaveUnread?: boolean;
	/** Some of the requester's shifts were left out; shortages on the others still hold. */
	rosterIncomplete?: boolean;
}
export interface CoverageShortfall {
	subareaName: string;
	date: string;
	subareaId: string;
	startTime: string;
	endTime: string;
	minimumStaffCount: number;
	staffCount: number;
	/** Organization-local date the requester's affected shift is planned on. */
	shiftDate?: string;
}
export interface AbsenceCoverageResult {
	complete: boolean;
	shortfalls: CoverageShortfall[];
	limitations: string[];
}

const LIMITATIONS: Record<CoverageEvidenceGap, string> = {
	rules_missing: "coverage_rule_missing",
	rules_partial: "coverage_rule_gap",
	read_failed: "source_unavailable",
	unsupported: "staffing_times_unsupported",
	leave_unverified: "colleague_absence_coverage_unverified",
};

/** The submitted coverage as entered; explicit hours are wall-clock times of the organization. */
function submittedDuration(coverage: AbsenceSubmittedCoverage): AbsenceDurationInput {
	const { startDate, endDate } = coverage;
	switch (coverage.kind) {
		case "full_day":
			return { startDate, endDate, durationKind: "full_day" };
		case "half_day_periods":
			return {
				startDate,
				endDate,
				startPeriod: coverage.startPeriod,
				endPeriod: coverage.endPeriod,
			};
		case "explicit_partial":
			return {
				startDate,
				endDate,
				durationKind: "partial_day",
				startTime: coverage.startTime,
				endTime: coverage.endTime,
			};
	}
}

/**
 * A pending request's staffing, by the same calculation as the requester's preview (#2275). Only
 * rows of the organization count, and a request without a published shift proves nothing.
 */
export function evaluateAbsenceCoverage(input: AbsenceCoverageInput): AbsenceCoverageResult {
	const ofOrganization = (row: { organizationId: string }) =>
		row.organizationId === input.organizationId;
	const limitations = new Set<string>();
	const shifts = input.shifts.filter(ofOrganization);
	const requesterShifts = shifts.filter((shift) => shift.employeeId === input.employeeId);
	const rules = input.rules.filter(ofOrganization).flatMap((rule) => {
		if (!Number.isInteger(rule.minimumStaffCount) || rule.minimumStaffCount < 1) {
			limitations.add("unsupported_coverage_rule");
			return [];
		}
		return [{ ...rule, subareaName: rule.subareaName ?? null }];
	});

	const { affectedShifts, coverage } = evaluateCoverage({
		timezone: input.timezone,
		request: submittedDuration(input.coverage),
		requesterEmployeeId: input.employeeId,
		requesterShifts,
		publishedShifts: shifts,
		rules,
		leave: toCoverageLeave(input.absences.filter(ofOrganization)),
	});
	if (input.rosterIncomplete) limitations.add("published_shifts_not_verified");
	if (input.leaveUnread) limitations.add(LIMITATIONS.leave_unverified);
	for (const gap of coverage.gaps) limitations.add(LIMITATIONS[gap]);
	if (
		affectedShifts.length === 0 &&
		!requesterShifts.some(
			(shift) => shift.date >= input.coverage.startDate && shift.date <= input.coverage.endDate,
		)
	) {
		limitations.add("published_shifts_not_verified");
	}

	return {
		complete: limitations.size === 0,
		shortfalls: coverage.risks.map((risk) => ({
			date: risk.date,
			subareaId: risk.subareaId,
			subareaName: risk.subareaName ?? risk.subareaId,
			startTime: risk.startTime,
			endTime: risk.endTime,
			minimumStaffCount: risk.minimumStaffCount,
			staffCount: risk.staffCountAfterAbsence,
			shiftDate: risk.shiftDate,
		})),
		limitations: [...limitations],
	};
}
