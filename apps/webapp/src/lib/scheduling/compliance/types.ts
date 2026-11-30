import type { PlainDate } from "@/lib/datetime/temporal-core";
import type {
	StatutoryEvidenceDates,
	StatutoryFindingSummary,
	StatutorySeverity,
} from "@/lib/statutory/finding";
import type { StatutoryDomain } from "@/lib/statutory/threshold-catalog";

/**
 * The statutory area a Scheduling finding names. Maternity protection (#2058) is never named
 * outside its org-admin review domain: Scheduling, Staffing, publish refusals and clock-out read
 * it as a neutral `work_restriction` (`lib/statutory/maternity/work-restriction.ts`).
 */
export type StatutoryComplianceDomain =
	| Exclude<StatutoryDomain, "maternity_protection">
	| "work_restriction";

/**
 * The operative limit of a neutral work-restriction finding, the only thing restricted readers
 * learn about why it conflicts. `no_work`: no work may be planned in this period (#2115).
 * `max_daily_hours`, `max_14_day_hours`, `min_rest` (#2117): the value is the finding's `limit`.
 * `monthly_average` (#2118): the contractual weekly hours on monthly average, a name without a value
 * (it would tell the contract's hours). `no_evening_work` and `no_night_work` (#2119): no work
 * after 20:00, or from 22:00 to 06:00. `no_sunday_holiday_work` (#2120): no work on
 * Sundays and public holidays. Later limits add their own value here.
 */
export type WorkRestrictionLimit =
	| "no_work"
	| "max_daily_hours"
	| "max_14_day_hours"
	| "min_rest"
	| "monthly_average"
	| "no_evening_work"
	| "no_night_work"
	| "no_sunday_holiday_work";

export type ScheduleComplianceFindingType = "restTime" | "maxHours" | "overtime" | "statutory";

export interface ScheduleComplianceRegulation {
	minRestPeriodMinutes?: number;
	maxDailyMinutes?: number;
	overtimeDailyThresholdMinutes?: number;
	overtimeWeeklyThresholdMinutes?: number;
	overtimeMonthlyThresholdMinutes?: number;
}

export interface RestTransitionInterval {
	fromEndIso: string;
	toStartIso: string;
}

export interface EmployeeScheduleComplianceInput {
	employeeId: string;
	actualMinutesByDay: Record<string, number>;
	scheduledMinutesByDay: Record<string, number>;
	restTransitions: RestTransitionInterval[];
}

/**
 * The organization-local calendar days `[start, endExclusive)` being judged. Days before `start`
 * are lookback: they count toward weekly and monthly totals and the first rest gap, but get no
 * findings of their own.
 */
export interface ScheduleComplianceWindow {
	start: PlainDate;
	endExclusive: PlainDate;
}

export interface ScheduleComplianceInput {
	timezone: string;
	window: ScheduleComplianceWindow;
	regulation: ScheduleComplianceRegulation;
	employees: EmployeeScheduleComplianceInput[];
}

export interface RestTimeFinding {
	type: "restTime";
	employeeId: string;
	fromEndIso: string;
	toStartIso: string;
	restMinutes: number;
	minRestPeriodMinutes: number;
}

export interface MaxHoursFinding {
	type: "maxHours";
	employeeId: string;
	day: string;
	totalMinutes: number;
	maxDailyMinutes: number;
}

export interface OvertimeFinding {
	type: "overtime";
	employeeId: string;
	period: "daily" | "weekly" | "monthly";
	periodKey: string;
	totalMinutes: number;
	thresholdMinutes: number;
}

/**
 * A German statutory monitor finding (#1988 seam for #1989–#1993), projected for Scheduling and
 * Staffing: managers and planners see it, so it carries the wage-free summary only. The pure
 * evaluator never produces it; `evaluateStatutoryScheduleFindings` contributors do.
 */
export interface StatutoryComplianceFinding {
	type: "statutory";
	employeeId: string;
	/** `StatutoryFinding.id`: kind, employee and subject. */
	findingId: string;
	/** Monitor-specific kind, e.g. `minijob_monthly_cap`. */
	statutoryKind: string;
	domain: StatutoryComplianceDomain;
	severity: StatutorySeverity;
	subjectKey: string;
	legalReference: string;
	summary: StatutoryFindingSummary;
	/**
	 * The apprentice release day (`YYYY-MM-DD`) an apprentice release conflict is about (#1993): a
	 * shift through two release days has a conflict on each. A date, never money.
	 */
	releaseDay?: string;
	/**
	 * The local day (`YYYY-MM-DD`) a JArbSchG youth-protection finding is about (#1993): daily
	 * and weekly maximums sit on every piece of work past the cap. A date, never money.
	 */
	day?: string;
	/**
	 * JArbSchG night work (#1993): the night minutes outside the hours § 14 JArbSchG allows for the
	 * minor's age, which no sector exception covers. Minutes, never money.
	 */
	beyondSectorHours?: number;
	/** A neutral work restriction's operative limit (`domain: "work_restriction"` only). */
	restriction?: WorkRestrictionLimit;
	/**
	 * ArbZG § 11 (#2123): true while the finding rests on days no roster covers yet, so it may still
	 * change. Never lowers the severity.
	 */
	provisional?: boolean;
	/**
	 * The plain dates `[start, endExclusive)` the finding's decision knows, up to the first day
	 * without a roster it rests on while `provisional`. Dates, never money.
	 */
	evidence?: StatutoryEvidenceDates;
	/** Null when the finding cannot be acknowledged. */
	acknowledgementStatus: "none" | "current" | "stale" | null;
	/** True when the organization blocks publishing this finding (JArbSchG hard limits). */
	blocksPublication: boolean;
}

export type ComplianceFinding =
	| RestTimeFinding
	| MaxHoursFinding
	| OvertimeFinding
	| StatutoryComplianceFinding;

export interface ScheduleComplianceSummary {
	totalFindings: number;
	byType: {
		restTime: number;
		maxHours: number;
		overtime: number;
		statutory: number;
	};
}

export interface ScheduleComplianceResult {
	findings: ComplianceFinding[];
	summary: ScheduleComplianceSummary;
}
