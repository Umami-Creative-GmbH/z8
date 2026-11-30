/**
 * Read-only § 3 ArbZG working-time average monitor (#2128, spec #2060). For each employee and ISO
 * week it judges the rolling window of whole weeks ending on that week's Sunday
 * (`judgeArbzgWorkingTimeWindow`): completed work against 480 minutes per eligible Werktag. One
 * critical, acknowledgeable finding per exceeded week. Advisory, like every statutory monitor: it
 * never blocks clocking or publication, and it does not run at clock-out.
 *
 * Day facts follow the § 12 TzBfG reference period (`on-call/reference-period.ts`): the canonical
 * contract resolution says whether a day is an employee day and under which ArbZG scope, the
 * released-days reader gives approved absences and assigned public holidays, and completed work is
 * allocated to employee-local days by the payroll credit rule. Each work period is allocated at the
 * UTC offset its clock-in entry stored (`docs/refs/timekeeping.md`), so a viewer's or a later
 * timezone never moves work between days.
 */
import { and, eq, gt, inArray, isNotNull, lt } from "drizzle-orm";
import { timeEntry, workPeriod } from "@/db/schema";
import { loadEffectiveContractsBatch } from "@/lib/contracts/resolve-contract";
import type { EffectiveContractOnDay } from "@/lib/contracts/types";
import {
	dateFromInstant,
	type Instant,
	instantFromDate,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { offsetMinutesToTimeZoneId } from "@/lib/datetime/temporal-format";
import { ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	loadEmployeeTime,
	loadEmploymentPeriodSnapshots,
} from "@/lib/engagement/engagement-stints";
import { employeePayrollWindow } from "@/lib/payroll-allocation/protected-minutes";
import { completedWorkPeriodCondition } from "@/lib/reports/completed-work";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import {
	allocateTrackedDailyWorkMinutes,
	IntervalReconciliationError,
} from "@/lib/work-balance/tracked-work";
import {
	attachAcknowledgementStates,
	recordStatutoryAcknowledgement,
	type StatutoryAcknowledgementRecord,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import type { ArbzgAveragingDeviation } from "../arbzg-deviation";
import { employeeDisplayNames } from "../employee-display-names";
import { loadCurrentRosterIds, loadEmployeeInOrganization } from "../employee-scope";
import { employeeWorkRows } from "../employee-time";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import { daysOf } from "../on-call/facts";
import { loadOnCallReleasedDays } from "../on-call/released-days";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import type { StatutoryThresholdKey } from "../threshold-catalog";
import { loadStatutoryThresholds, type StatutoryThresholdTable } from "../thresholds";
import { isMinorOn } from "../youth/age";
import { loadEmployeeBirthdays } from "../youth/youth-facts";
import { mondayOf } from "../working-student/weeks";
import {
	type ArbzgWorkingTimeDay,
	type ArbzgWorkingTimeResult,
	type ArbzgWorkingTimeRule,
	arbzgWorkingTimeWindowOf,
	judgeArbzgWorkingTimeWindow,
} from "./average";
import { hasNightWorkInWindow } from "./night-work";

type Reader = Pick<DatabaseClient, "select" | "query">;

export const ARBZG_AVERAGE_DAILY_KEY = "de_arbzg_average_daily_minutes";
export const ARBZG_AVERAGE_WINDOW_KEY = "de_arbzg_average_window_weeks";
export const ARBZG_NIGHT_WORKER_WINDOW_KEY = "de_arbzg_night_worker_window_weeks";
export const ARBZG_WORKING_TIME_FINDING_KIND = "arbzg_working_time_average";
export type ArbzgWorkingTimeFindingKind = typeof ARBZG_WORKING_TIME_FINDING_KIND;

/** Weeks before the current one Reviews & Conflicts judges. */
const REVIEW_PAST_WEEKS = 7;

/** The judged window of an exceeded week, as an org admin reviews it. */
export type ArbzgWorkingTimeAverage = Omit<
	Extract<ArbzgWorkingTimeResult, { status: "judged" }>,
	"status" | "exceeded" | "subjectKey"
> & {
	/** The organization's § 7 deviation that set the window length; null: the statutory one. */
	readonly deviation: ArbzgAveragingDeviation | null;
};

export interface ArbzgWorkingTimeFinding extends StatutoryFinding<ArbzgWorkingTimeFindingKind> {
	/** Hours, never money: the window, the rule and every day above eight hours. */
	readonly average: ArbzgWorkingTimeAverage;
}

export interface ArbzgWorkingTimeEvaluation {
	readonly employeeId: string;
	/** One per judged week in date order; weeks the ArbZG does not apply to are left out. */
	readonly results: readonly ArbzgWorkingTimeResult[];
	readonly findings: readonly ArbzgWorkingTimeFinding[];
}

export interface ArbzgWorkingTimeRequest {
	readonly organizationId: string;
	/** Employees the caller has scoped to the organization. */
	readonly employeeIds: readonly string[];
	/** Mondays of the judged ISO weeks, `[from, toExclusive)`. */
	readonly weeks: { readonly from: string; readonly toExclusive: string };
}

interface JudgedWeek {
	readonly monday: PlainDate;
	readonly averageDailyMinutes: number;
	/**
	 * The window length of each rule on the week's Sunday; null where no baseline covers it. The
	 * organization's § 7 deviation (#2130) replaces both lengths.
	 */
	readonly windowWeeks: Readonly<Record<ArbzgWorkingTimeRule, number | null>>;
}

/** The rule and window length of one employee's week. */
interface WeekRule {
	readonly rule: ArbzgWorkingTimeRule;
	readonly windowWeeks: number;
}

/**
 * Which rule judges an employee's week (§ 6 Abs. 2 ArbZG, #2129). A night worker confirmed on
 * employment history for the week's last employee day is judged by the night-worker window, but
 * only while that window holds night work: without it (§ 6 Abs. 2 Satz 3) the standard window
 * applies, history requirement included. Null: no baseline covers the week.
 */
function weekRuleOf(
	week: JudgedWeek,
	nightWorker: boolean,
	hasNightWork: (window: { windowStart: string; windowEnd: string }) => boolean,
): WeekRule | null {
	const nightWeeks = week.windowWeeks.night_worker;
	if (nightWorker && nightWeeks !== null) {
		const window = arbzgWorkingTimeWindowOf({
			weekStart: week.monday,
			windowWeeks: nightWeeks,
			rule: "night_worker",
		});
		if (hasNightWork(window)) return { rule: "night_worker", windowWeeks: nightWeeks };
	}
	const standardWeeks = week.windowWeeks.standard;
	return standardWeeks === null ? null : { rule: "standard", windowWeeks: standardWeeks };
}

function windowWeeksOn(
	thresholds: StatutoryThresholdTable,
	key: StatutoryThresholdKey,
	sunday: string,
): number | null {
	const weeks = thresholds.valueOn(key, sunday);
	return weeks !== null && weeks >= 1 ? weeks : null;
}

/**
 * The baselines of each judged week, read for its Sunday. A § 7 deviation (#2130) sets both window
 * lengths, for the standard rule (and so the night-worker fallback to it) and for night workers.
 * Weeks without the daily average or any window length are not judged.
 */
function judgedWeeksOf(
	thresholds: StatutoryThresholdTable,
	weeks: { readonly from: PlainDate; readonly toExclusive: PlainDate },
	deviation: ArbzgAveragingDeviation | null,
): JudgedWeek[] {
	const judged: JudgedWeek[] = [];
	for (
		let monday = weeks.from;
		monday.until(weeks.toExclusive).sign > 0;
		monday = monday.add({ weeks: 1 })
	) {
		const sunday = monday.add({ days: 6 }).toString();
		const averageDailyMinutes = thresholds.valueOn(ARBZG_AVERAGE_DAILY_KEY, sunday);
		const windowWeeks = deviation
			? {
					standard: deviation.standardWindowWeeks,
					night_worker: deviation.nightWorkerWindowWeeks,
				}
			: {
					standard: windowWeeksOn(thresholds, ARBZG_AVERAGE_WINDOW_KEY, sunday),
					night_worker: windowWeeksOn(thresholds, ARBZG_NIGHT_WORKER_WINDOW_KEY, sunday),
				};
		if (averageDailyMinutes === null) continue;
		if (windowWeeks.standard === null && windowWeeks.night_worker === null) continue;
		judged.push({ monday, windowWeeks, averageDailyMinutes });
	}
	return judged;
}

/** An employee day under the ArbZG: an employee stint, standard scope, an adult. */
function arbzgAppliesOn(
	contract: EffectiveContractOnDay | undefined,
	birthday: PlainDate | null,
	day: PlainDate,
): boolean {
	return (
		contract !== undefined &&
		isEmployeeDay(contract) &&
		contract.arbzgScope === "standard" &&
		// A minor is judged by the JArbSchG instead (§ 18 Abs. 2 ArbZG).
		!isMinorOn(birthday, day)
	);
}

function isEmployeeDay(contract: EffectiveContractOnDay | undefined): boolean {
	return Boolean(contract?.isEmployedOnDay && contract.engagementKind === "employee");
}

/**
 * Judges the weeks `[from, toExclusive)` for each employee: an explicit insufficient-history
 * result when employment does not cover a week's window, otherwise the judged window, with a
 * finding when it is exceeded. A week whose last employee day is outside the ArbZG (executive
 * exempt, a minor) or that has no employee day at all (a contractor, a former employee) is not
 * judged. Batched: one contract resolution, one absence and holiday read and one work read for all
 * of them; employees still minors at the end are not evaluated at all. Reads only.
 */
export async function evaluateArbzgWorkingTime(
	db: Reader,
	request: ArbzgWorkingTimeRequest,
): Promise<ArbzgWorkingTimeEvaluation[]> {
	const weeksFrom = mondayOf(parsePlainDate(request.weeks.from));
	const weeksUntil = parsePlainDate(request.weeks.toExclusive);
	if (request.employeeIds.length === 0 || weeksFrom.until(weeksUntil).sign <= 0) return [];

	const [thresholds, { arbzgDeviation: deviation }] = await Promise.all([
		loadStatutoryThresholds(db, {
			keys: [ARBZG_AVERAGE_DAILY_KEY, ARBZG_AVERAGE_WINDOW_KEY, ARBZG_NIGHT_WORKER_WINDOW_KEY],
			from: weeksFrom.toString(),
			until: weeksUntil.add({ weeks: 1 }).toString(),
		}),
		loadOrganizationStatutoryPreferences(db, request.organizationId),
	]);
	const weeks = judgedWeeksOf(thresholds, { from: weeksFrom, toExclusive: weeksUntil }, deviation);
	if (weeks.length === 0) return [];
	const longest = Math.max(
		...weeks.flatMap((week) =>
			Object.values(week.windowWeeks).filter((length): length is number => length !== null),
		),
	);
	const from = weeksFrom.subtract({ weeks: longest - 1 });
	const lastMonday = weeks.at(-1)?.monday ?? weeksFrom;
	const untilExclusive = lastMonday.add({ weeks: 1 });
	const days = daysOf(from, untilExclusive);
	const fromKey = from.toString();
	const lastKey = untilExclusive.subtract({ days: 1 }).toString();

	// Someone still a minor on the last loaded day is one on every judged day (JArbSchG instead,
	// § 18 Abs. 2 ArbZG): nothing more is read for them.
	const birthdays = await loadEmployeeBirthdays(db, {
		organizationId: request.organizationId,
		employeeIds: request.employeeIds,
	});
	const lastDay = parsePlainDate(lastKey);
	// Ids once each, in one order, and the stints as `loadEmployeeTime` reads them: a
	// request-scoped `memoizedReader` (the review inbox) then reads them once for every monitor.
	const employeeIds = [...new Set(request.employeeIds)]
		.filter((employeeId) => !isMinorOn(birthdays.get(employeeId) ?? null, lastDay))
		.sort();
	if (employeeIds.length === 0) return [];
	const periods = await loadEmploymentPeriodSnapshots(db, request.organizationId, employeeIds);
	const [contractsByEmployee, released, employeeTime] = await Promise.all([
		loadEffectiveContractsBatch(db, {
			organizationId: request.organizationId,
			employeeIds,
			dates: days,
			preloadedPeriods: periods,
		}),
		loadOnCallReleasedDays(db, {
			organizationId: request.organizationId,
			employeeIds,
			from,
			untilExclusive,
		}),
		// Employee time only (#2010): a contractor stint's work is no ArbZG working time.
		loadEmployeeTime(db, request.organizationId, employeeIds),
	]);

	// One read wide enough for every offset (±14 h) around the employee-local window.
	const readWindow = employeePayrollWindow(fromKey, lastKey, "UTC");
	const storedPeriods = await db
		.select({
			employeeId: workPeriod.employeeId,
			startTime: workPeriod.startTime,
			endTime: workPeriod.endTime,
			durationMinutes: workPeriod.durationMinutes,
			offsetMinutes: timeEntry.utcOffsetMinutes,
		})
		.from(workPeriod)
		.innerJoin(
			timeEntry,
			and(
				eq(timeEntry.id, workPeriod.clockInId),
				eq(timeEntry.organizationId, workPeriod.organizationId),
			),
		)
		.where(
			and(
				eq(workPeriod.organizationId, request.organizationId),
				inArray(workPeriod.employeeId, employeeIds),
				completedWorkPeriodCondition(),
				isNotNull(workPeriod.endTime),
				isNotNull(workPeriod.durationMinutes),
				lt(workPeriod.startTime, dateFromInstant(readWindow.endExclusive.add({ hours: 15 }))),
				gt(workPeriod.endTime, dateFromInstant(readWindow.start.subtract({ hours: 15 }))),
			),
		);
	const periodsByEmployee = Map.groupBy(
		employeeWorkRows(employeeTime, storedPeriods),
		(row) => row.employeeId,
	);

	return employeeIds.map((employeeId) => {
		const contracts = contractsByEmployee.get(employeeId) ?? new Map();
		const birthday = birthdays.get(employeeId) ?? null;
		const releasedDays = released.get(employeeId);
		const employeePeriods = periodsByEmployee.get(employeeId) ?? [];
		const worked = workedMinutesByDate(employeePeriods, {
			startDate: fromKey,
			throughDate: lastKey,
		});
		const facts = new Map<string, ArbzgWorkingTimeDay>();
		for (const day of days) {
			const date = day.toString();
			const contract = contracts.get(date);
			const reason = releasedDays?.reasonByDay.get(date);
			facts.set(date, {
				date,
				employed: isEmployeeDay(contract),
				arbzgApplies: arbzgAppliesOn(contract, birthday, day),
				publicHoliday: releasedDays?.holidays.has(date) ?? false,
				approvedAbsence:
					reason !== "paid_absence" && reason !== "unpaid_absence"
						? "none"
						: releasedDays?.partialAbsenceDays.has(date)
							? "partial_day"
							: "full_day",
				workedMinutes: worked.minutesByDate.get(date) ?? 0,
				unresolvable: worked.unresolvableDates.has(date),
			});
		}

		const results: ArbzgWorkingTimeResult[] = [];
		const findings: ArbzgWorkingTimeFinding[] = [];
		for (const week of weeks) {
			// The week's last employee day (its Sunday while still employed) decides whether the
			// ArbZG applies to it and whether the employee is a night worker.
			const lastEmployeeDay = daysOf(week.monday, week.monday.add({ weeks: 1 }))
				.toReversed()
				.find((day) => facts.get(day.toString())?.employed);
			if (!lastEmployeeDay || !facts.get(lastEmployeeDay.toString())?.arbzgApplies) continue;
			const nightWorker = contracts.get(lastEmployeeDay.toString())?.arbzgNightWorker ?? false;
			const weekRule = weekRuleOf(week, nightWorker, (nightWindow) =>
				hasNightWorkInWindow(employeePeriods, nightWindow),
			);
			if (!weekRule) continue;
			const result = judgeArbzgWorkingTimeWindow({
				weekStart: week.monday,
				windowWeeks: weekRule.windowWeeks,
				averageDailyMinutes: week.averageDailyMinutes,
				rule: weekRule.rule,
				days: facts,
			});
			results.push(result);
			if (result.status === "judged" && result.exceeded) {
				findings.push(
					findingOf(request.organizationId, employeeId, result, facts, {
						nightWorker,
						deviation,
					}),
				);
			}
		}
		return { employeeId, results, findings };
	});
}

/**
 * Completed minutes per employee-local day by the payroll credit rule, each work period allocated
 * at its clock-in's stored offset. A period the rule cannot allocate (an interval reconciliation)
 * adds nothing and marks the days it touches unresolvable instead.
 */
function workedMinutesByDate(
	periods: readonly {
		readonly startTime: Date;
		readonly endTime: Date | null;
		readonly durationMinutes: number | null;
		readonly offsetMinutes: number;
	}[],
	range: { readonly startDate: string; readonly throughDate: string },
): { minutesByDate: Map<string, number>; unresolvableDates: Set<string> } {
	const minutesByDate = new Map<string, number>();
	const unresolvableDates = new Set<string>();
	for (const period of periods) {
		if (!period.endTime) continue;
		const timezone = offsetMinutesToTimeZoneId(period.offsetMinutes);
		// Only the period's own days, clipped to the range: the allocation is per day.
		const start = instantFromDate(period.startTime);
		const end = instantFromDate(period.endTime);
		const [first, last] = [start, end.subtract({ nanoseconds: 1 })]
			.map((instant) => plainDateAt(instant, timezone).toString())
			.toSorted();
		const startDate = first > range.startDate ? first : range.startDate;
		const throughDate = last < range.throughDate ? last : range.throughDate;
		if (startDate > throughDate) continue;
		try {
			const allocated = allocateTrackedDailyWorkMinutes([period], {
				startDate,
				throughDate,
				timezone,
			});
			for (const [date, minutes] of Object.entries(allocated.minutesByDate)) {
				if (minutes > 0) minutesByDate.set(date, (minutesByDate.get(date) ?? 0) + minutes);
			}
		} catch (error) {
			if (!(error instanceof IntervalReconciliationError)) throw error;
			for (const day of daysOf(
				parsePlainDate(startDate),
				parsePlainDate(throughDate).add({ days: 1 }),
			)) {
				unresolvableDates.add(day.toString());
			}
		}
	}
	return { minutesByDate, unresolvableDates };
}

function findingOf(
	organizationId: string,
	employeeId: string,
	result: Extract<ArbzgWorkingTimeResult, { status: "judged" }>,
	facts: ReadonlyMap<string, ArbzgWorkingTimeDay>,
	context: {
		/** The night-worker status on the week's last employee day, whichever rule it led to. */
		readonly nightWorker: boolean;
		/** The organization's § 7 deviation, which set the window length when present. */
		readonly deviation: ArbzgAveragingDeviation | null;
	},
): ArbzgWorkingTimeFinding {
	const { nightWorker, deviation } = context;
	const { subjectKey } = result;
	const average: ArbzgWorkingTimeAverage = {
		rule: result.rule,
		windowWeeks: result.windowWeeks,
		windowStart: result.windowStart,
		windowEnd: result.windowEnd,
		workedMinutes: result.workedMinutes,
		eligibleDays: result.eligibleDays,
		limitMinutes: result.limitMinutes,
		averageDailyMinutes: result.averageDailyMinutes,
		daysAboveAverage: result.daysAboveAverage,
		deviation,
	};
	// Everything the decision depends on: the rule, the night-worker status, the baselines and
	// every day's facts.
	const inputDays = daysOf(
		parsePlainDate(result.windowStart),
		parsePlainDate(result.windowEnd).add({ days: 1 }),
	)
		.map((day) => facts.get(day.toString()))
		.filter((day): day is ArbzgWorkingTimeDay => day !== undefined)
		.map((day) => [
			day.date,
			day.employed,
			day.arbzgApplies,
			day.publicHoliday,
			day.approvedAbsence,
			day.workedMinutes,
		]);
	return {
		id: statutoryFindingId(ARBZG_WORKING_TIME_FINDING_KIND, employeeId, subjectKey),
		organizationId,
		employeeId,
		domain: "arbzg_working_time",
		kind: ARBZG_WORKING_TIME_FINDING_KIND,
		severity: "critical",
		subjectKey,
		periodStart: result.windowStart,
		periodEnd: parsePlainDate(result.windowEnd).add({ days: 1 }).toString(),
		legalReference: [
			"§ 3 Satz 2",
			...(result.rule === "night_worker" ? ["§ 6 Abs. 2"] : []),
			...(deviation ? ["§ 7"] : []),
		]
			.join(", ")
			.concat(" ArbZG"),
		summary: {
			tier: "exceeded",
			// A window without Werktage (all neutral, Sunday work only) has a zero limit: no
			// percentage of it, the used and limit minutes say it all.
			...(result.limitMinutes > 0
				? {
						usedPercent: Math.max(
							101,
							Math.floor((result.workedMinutes * 100) / result.limitMinutes),
						),
					}
				: {}),
			used: { unit: "minutes", value: result.workedMinutes },
			limit: { unit: "minutes", value: result.limitMinutes },
		},
		adminDetail: {
			facts: {
				rule: result.rule,
				windowWeeks: result.windowWeeks,
				windowStart: result.windowStart,
				windowEnd: result.windowEnd,
				eligibleDays: result.eligibleDays,
				averageDailyMinutes: result.averageDailyMinutes,
				...(deviation ? { agreementReference: deviation.agreementReference } : {}),
			},
		},
		inputFingerprint: statutoryInputFingerprint({
			rule: result.rule,
			nightWorker,
			windowWeeks: result.windowWeeks,
			averageDailyMinutes: result.averageDailyMinutes,
			days: inputDays,
			// The whole deviation, reference included: a changed agreement is a changed input. Left
			// out without one, so fingerprints from before #2130 stay current.
			...(deviation
				? {
						deviation: [
							deviation.agreementReference,
							deviation.standardWindowWeeks,
							deviation.nightWorkerWindowWeeks,
						],
					}
				: {}),
		}),
		acknowledgementKind: "arbzg_working_time_average_review",
		average,
	};
}

export interface ArbzgWorkingTimeReviewItem {
	readonly employeeName: string;
	readonly finding: ArbzgWorkingTimeFinding;
}

/** An employee with reviewed weeks left unjudged as `unresolvable_records`. */
export interface ArbzgWorkingTimeUnjudgedEmployee {
	readonly employeeId: string;
	readonly employeeName: string;
	/** ISO weeks in date order, e.g. `2026-W48`. */
	readonly weeks: readonly string[];
}

export interface ArbzgWorkingTimeReviews {
	readonly items: readonly ArbzgWorkingTimeReviewItem[];
	/** Not findings: what could not be judged until the recorded work is corrected. */
	readonly unjudged: readonly ArbzgWorkingTimeUnjudgedEmployee[];
}

interface ArbzgWorkingTimeReviewRequest {
	readonly organizationId: string;
	readonly now: Instant;
	/** False: leave names empty (counts only). */
	readonly withNames?: boolean;
	/** The organization's current roster, when the caller has read it already. */
	readonly roster?: readonly string[];
}

/**
 * ArbZG working-time reviews for Settings → Contracts → Reviews & Conflicts (org admins): the
 * current roster's current compliance week and the seven before it. The findings come with
 * acknowledgement states, the most recent first; beside them the employees and weeks that could not
 * be judged because recorded work cannot be allocated to days, so no exceeded week vanishes silently.
 */
export async function listArbzgWorkingTimeReviews(
	db: Reader,
	input: ArbzgWorkingTimeReviewRequest,
): Promise<ArbzgWorkingTimeReviews> {
	const timezone = await loadOrganizationTimezone(db, input.organizationId);
	const monday = mondayOf(plainDateAt(input.now, timezone));
	const employeeIds =
		input.roster ?? (await loadCurrentRosterIds(db, input.organizationId, input.now));
	const evaluations = await evaluateArbzgWorkingTime(db, {
		organizationId: input.organizationId,
		employeeIds,
		weeks: {
			from: monday.subtract({ weeks: REVIEW_PAST_WEEKS }).toString(),
			toExclusive: monday.add({ weeks: 1 }).toString(),
		},
	});
	const findings = await attachAcknowledgementStates(
		db,
		input.organizationId,
		evaluations.flatMap((evaluation) => evaluation.findings),
	);
	const unjudged = evaluations.flatMap(({ employeeId, results }) => {
		const weeks = results
			.filter((result) => result.status === "unresolvable_records")
			.map((result) => result.subjectKey);
		return weeks.length > 0 ? [{ employeeId, weeks }] : [];
	});
	const names =
		input.withNames === false
			? new Map<string, string>()
			: await employeeDisplayNames(db, input.organizationId, [
					...new Set([...findings, ...unjudged].map(({ employeeId }) => employeeId)),
				]);
	return {
		items: findings
			.map((finding) => ({ employeeName: names.get(finding.employeeId) ?? "", finding }))
			.sort(
				(a, b) =>
					b.finding.subjectKey.localeCompare(a.finding.subjectKey) ||
					a.employeeName.localeCompare(b.employeeName),
			),
		unjudged: unjudged
			.map((entry) => ({ ...entry, employeeName: names.get(entry.employeeId) ?? "" }))
			.sort((a, b) => a.employeeName.localeCompare(b.employeeName)),
	};
}

/** The findings alone: the review inbox lists no unjudged weeks. */
export async function listArbzgWorkingTimeReviewItems(
	db: Reader,
	input: ArbzgWorkingTimeReviewRequest,
): Promise<readonly ArbzgWorkingTimeReviewItem[]> {
	return (await listArbzgWorkingTimeReviews(db, input)).items;
}

export type ArbzgWorkingTimeAcknowledgementRefusal =
	| "arbzg_working_time_invalid_week"
	| "arbzg_working_time_finding_not_found"
	/** The window's figures changed since the admin saw them: review them again. */
	| "arbzg_working_time_finding_changed";

function refuse(refusal: ArbzgWorkingTimeAcknowledgementRefusal, message: string, field: string) {
	return new ValidationError({ message, refusal, field });
}

/**
 * Records an org admin's reasoned acknowledgement of an exceeded week. The week is judged again
 * here and must still carry the fingerprint the admin was shown, so nobody acknowledges figures
 * they never saw; the stored fingerprint is always the server's own.
 */
export async function acknowledgeArbzgWorkingTimeFinding(
	db: Pick<DatabaseClient, "select" | "insert" | "query">,
	input: {
		readonly organizationId: string;
		readonly actorUserId: string;
		readonly employeeId: string;
		/** Monday of the judged ISO week. */
		readonly weekStart: string;
		readonly expectedInputFingerprint: string;
		readonly reason: string;
		readonly legalNote?: string | null;
		readonly now: Instant;
	},
): Promise<StatutoryAcknowledgementRecord> {
	let monday: PlainDate;
	try {
		monday = parsePlainDate(input.weekStart);
	} catch {
		throw refuse("arbzg_working_time_invalid_week", "Dates must use YYYY-MM-DD", "weekStart");
	}
	if (monday.dayOfWeek !== 1) {
		throw refuse(
			"arbzg_working_time_invalid_week",
			"A compliance week starts on Monday",
			"weekStart",
		);
	}
	await loadEmployeeInOrganization(db, input);
	const [evaluation] = await evaluateArbzgWorkingTime(db, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		weeks: { from: monday.toString(), toExclusive: monday.add({ weeks: 1 }).toString() },
	});
	const finding = evaluation?.findings[0];
	const subject = finding ? statutoryAcknowledgementSubjectOf(finding) : null;
	if (!finding || !subject) {
		throw refuse(
			"arbzg_working_time_finding_not_found",
			"This week no longer has the finding; reload the reviews",
			"weekStart",
		);
	}
	if (finding.inputFingerprint !== input.expectedInputFingerprint) {
		throw refuse(
			"arbzg_working_time_finding_changed",
			"The window's figures changed since you opened the reviews; reload and review them again",
			"expectedInputFingerprint",
		);
	}
	return recordStatutoryAcknowledgement(db, {
		...subject,
		organizationId: input.organizationId,
		actorUserId: input.actorUserId,
		inputFingerprint: finding.inputFingerprint,
		reason: input.reason,
		legalNote: input.legalNote,
		metadata: { severity: finding.severity, summary: finding.summary, rule: finding.average.rule },
	});
}
