/**
 * Database reads of the maternity working-time limits (#2117), night work (#2119) and the rest before a substitute day (#2120), shared by Scheduling / Staffing and
 * the clock-out warning. Values come from the statutory baselines in force on each judged day.
 */
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadStatutoryThresholds } from "../thresholds";
import { isMinorOn } from "../youth/age";
import { loadEmployeeBirthdays, loadJarbschgLimits } from "../youth/youth-facts";
import { type PlannedWorkMinutes, plannedYouthMinutes } from "../youth/youth-intervals";
import type { NightHours } from "./night-work";
import {
	MATERNITY_WINDOW_DAYS,
	type MaternityLimits,
	plannedWorkMinutes,
} from "./working-time-limits";

type Reader = Pick<DatabaseClient, "select">;

/**
 * The days whose terms decide the monthly average of work on `[start, endExclusive)`: a night shift
 * into or out of them may lie in another month. Judged is every calendar month they touch, whole.
 */
export function monthlyAverageRange(judged: {
	readonly start: string;
	readonly endExclusive: string;
}): { from: string; until: string } {
	return {
		from: parsePlainDate(judged.start).subtract({ days: 1 }).toString(),
		until: parsePlainDate(judged.endExclusive).add({ days: 1 }).toString(),
	};
}

/**
 * The days whose work decides the limits work on `[start, endExclusive)` takes part in: every
 * 14-day window with one of them, every calendar month of `monthlyAverageRange` (#2118), and a night
 * shift into or out of them.
 */
export function workingTimeRange(judged: {
	readonly start: string;
	readonly endExclusive: string;
}): { from: string; until: string } {
	const months = monthlyAverageRange(judged);
	const firstOfMonth = (day: PlainDate) => day.with({ day: 1 });
	const starts = [
		parsePlainDate(judged.start).subtract({ days: MATERNITY_WINDOW_DAYS + 1 }),
		// The day before: a night shift into the month.
		firstOfMonth(parsePlainDate(months.from)).subtract({ days: 1 }),
	];
	const ends = [
		parsePlainDate(judged.endExclusive).add({ days: MATERNITY_WINDOW_DAYS + 1 }),
		firstOfMonth(parsePlainDate(months.until).subtract({ days: 1 })).add({ months: 1 }),
	];
	const [from] = starts.toSorted(comparePlainDates);
	const until = ends.toSorted(comparePlainDates)[1];
	return { from: from.toString(), until: until.toString() };
}

export interface WorkingTimeBaselines {
	/** Null on a day a baseline is missing: it is not judged. */
	readonly limitsOn: (day: PlainDate) => MaternityLimits | null;
	/** Likewise, for night work. */
	readonly nightHoursOn: (day: PlainDate) => NightHours | null;
	/** The uninterrupted rest alone, in minutes; null when its baseline is missing. */
	readonly minRestOn: (day: PlainDate) => number | null;
	readonly birthdayOf: (employeeId: string) => PlainDate | null;
	/** The working minutes of planned time: less the minimum break for the employee's age. */
	readonly plannedMinutesOf: (employeeId: string) => PlannedWorkMinutes;
}

const NO_BASELINES: WorkingTimeBaselines = {
	limitsOn: () => null,
	nightHoursOn: () => null,
	minRestOn: () => null,
	birthdayOf: () => null,
	plannedMinutesOf: () => (gross) => gross,
};

export async function loadWorkingTimeBaselines(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		readonly from: string;
		readonly until: string;
	},
): Promise<WorkingTimeBaselines> {
	if (input.employeeIds.length === 0) return NO_BASELINES;
	const birthdays = await loadEmployeeBirthdays(db, input);
	const birthdayOf = (employeeId: string) => birthdays.get(employeeId) ?? null;
	const table = await loadStatutoryThresholds(db, {
		keys: [
			"de_muschg_max_daily_minutes",
			"de_muschg_max_daily_minor_minutes",
			"de_muschg_max_14_day_minutes",
			"de_muschg_max_14_day_minor_minutes",
			"de_muschg_min_rest_minutes",
			"de_muschg_night_start",
			"de_muschg_evening_exception_end",
			"de_muschg_night_end",
			"de_arbzg_break_after_360_minutes",
			"de_arbzg_break_after_540_minutes",
		],
		from: input.from,
		until: input.until,
	});
	const firstDay = parsePlainDate(input.from);
	const youthLimitsOn = input.employeeIds.some((id) => isMinorOn(birthdayOf(id), firstDay))
		? await loadJarbschgLimits(db, input)
		: () => null;
	return {
		birthdayOf,
		limitsOn(day) {
			const date = day.toString();
			const maxDailyMinutes = table.valueOn("de_muschg_max_daily_minutes", date);
			const maxDailyMinorMinutes = table.valueOn("de_muschg_max_daily_minor_minutes", date);
			const max14DayMinutes = table.valueOn("de_muschg_max_14_day_minutes", date);
			const max14DayMinorMinutes = table.valueOn("de_muschg_max_14_day_minor_minutes", date);
			const minRestMinutes = table.valueOn("de_muschg_min_rest_minutes", date);
			return maxDailyMinutes === null ||
				maxDailyMinorMinutes === null ||
				max14DayMinutes === null ||
				max14DayMinorMinutes === null ||
				minRestMinutes === null
				? null
				: {
						maxDailyMinutes,
						maxDailyMinorMinutes,
						max14DayMinutes,
						max14DayMinorMinutes,
						minRestMinutes,
					};
		},
		minRestOn: (day) => table.valueOn("de_muschg_min_rest_minutes", day.toString()),
		nightHoursOn(day) {
			const date = day.toString();
			const startMinute = table.valueOn("de_muschg_night_start", date);
			const eveningEndMinute = table.valueOn("de_muschg_evening_exception_end", date);
			const endMinute = table.valueOn("de_muschg_night_end", date);
			return startMinute === null || eveningEndMinute === null || endMinute === null
				? null
				: { startMinute, eveningEndMinute, endMinute };
		},
		plannedMinutesOf: (employeeId) => (gross, day) => {
			if (isMinorOn(birthdayOf(employeeId), day)) {
				// The youth rule judges whole minutes: its break comes off the exact time.
				const whole = Math.round(gross);
				return gross - (whole - plannedYouthMinutes(whole, youthLimitsOn(day)));
			}
			const date = day.toString();
			const after360Minutes = table.valueOn("de_arbzg_break_after_360_minutes", date);
			const after540Minutes = table.valueOn("de_arbzg_break_after_540_minutes", date);
			return plannedWorkMinutes(
				gross,
				after360Minutes === null || after540Minutes === null
					? null
					: { after360Minutes, after540Minutes },
			);
		},
	};
}
