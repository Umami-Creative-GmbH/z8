/**
 * Database reads of the ArbZG § 11 Sunday and holiday rest monitor (#2059). Every read is scoped
 * to one organization, batched over the employees judged and deterministic (sorted unique ids,
 * stable order), so a request-scoped `memoizedReader` reads it once for Staffing's two runs.
 */
import {
	and,
	asc,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNull,
	lt,
	lte,
	max,
	min,
	ne,
	notInArray,
	or,
	sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { absenceEntry, shift, timeEntry, workPeriod } from "@/db/schema";
import { loadEffectiveContractsBatch } from "@/lib/contracts/resolve-contract";
import type { EffectiveContractOnDay } from "@/lib/contracts/types";
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import {
	comparePlainDates,
	dateFromInstant,
	instantFromDate,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { type EmployeeTime, loadEmployeeTime } from "@/lib/engagement/engagement-stints";
import { shiftCalendarDate, shiftDateRangeBounds } from "@/lib/scheduling/shift-date";
import { shiftInterval } from "@/lib/scheduling/shift-occasion";
import { employeeShiftRows, employeeWorkRows } from "../employee-time";
import { loadHolidayDateKeys } from "../holiday-days";
import { isMinorOn } from "../youth/age";
import { loadEmployeeBirthdays } from "../youth/youth-facts";
import type { SundayRestPlannedShift, SundayRestWork } from "./days";
import { inTurns } from "./turns";

export type SundayRestReader = Pick<DatabaseClient, "select" | "query">;

export type SundayRestShiftStatus = "draft" | "published";

/** The baselines this monitor reads. */
export const SUNDAY_REST_THRESHOLD_KEYS = [
	"de_arbzg_min_free_sundays_per_year",
	"de_arbzg_sunday_replacement_window_days",
	"de_arbzg_holiday_replacement_window_days",
	"de_arbzg_min_daily_rest_minutes",
] as const;

export interface SundayRestFacts {
	/** The employees that can be judged at all; others have no contracts, work or shifts here. */
	readonly employeeIds: readonly string[];
	readonly employeeTime: EmployeeTime;
	readonly birthdays: ReadonlyMap<string, PlainDate | null>;
	/** Per employee, the effective contract on each judged date (`YYYY-MM-DD`). */
	readonly contracts: ReadonlyMap<string, ReadonlyMap<string, EffectiveContractOnDay>>;
	readonly workByEmployee: ReadonlyMap<string, readonly SundayRestWork[]>;
	readonly shiftsByEmployee: ReadonlyMap<string, readonly SundayRestPlannedShift[]>;
	/**
	 * The employee's assigned statutory public holidays (`YYYY-MM-DD`), never company holidays, from
	 * `holidaysFrom` to `holidaysUntil`.
	 */
	readonly publicHolidaysByEmployee: ReadonlyMap<string, ReadonlySet<string>>;
	/** Days (`YYYY-MM-DD`) of any approved absence, full or partial: never replacement days. */
	readonly absenceDaysByEmployee: ReadonlyMap<string, ReadonlySet<string>>;
}

const canonicalIds = (ids: readonly string[]) => [...new Set(ids)].sort();

// Built once, on first use: a request-scoped `memoizedReader` keys a read by its selected columns'
// identity, and an alias hands out a new column object on every call and property read. Lazily, so
// importing this module (the inbox imports the monitor) never touches `timeEntry`.
function buildClockEntries() {
	const clockIn = alias(timeEntry, "sunday_rest_clock_in");
	const clockOut = alias(timeEntry, "sunday_rest_clock_out");
	return {
		clockIn,
		clockOut,
		clockInOffset: clockIn.utcOffsetMinutes,
		clockOutOffset: clockOut.utcOffsetMinutes,
	};
}

let clockEntries: ReturnType<typeof buildClockEntries> | undefined;

function sundayRestClockEntries() {
	clockEntries ??= buildClockEntries();
	return clockEntries;
}

export async function loadSundayRestFacts(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
		/** Organization-local days whose work and plans are judged, `[from, until)`. */
		readonly from: string;
		readonly until: string;
		/**
		 * The dates each employee's effective contract is resolved on (the judged Sundays), besides
		 * the employee's public holidays.
		 */
		readonly contractDates: readonly string[];
		/** The end of all the days judged together with these, which says who is a minor all through. */
		readonly judgedUntil?: string;
		/** The days whose public holidays are read, `[holidaysFrom, holidaysUntil)`. */
		readonly holidaysFrom?: string;
		readonly holidaysUntil?: string;
		readonly shiftStatuses: readonly SundayRestShiftStatus[];
		readonly replacesShiftId?: string | null;
		readonly excludedShiftIds?: readonly string[];
	},
): Promise<SundayRestFacts> {
	// One after another: `db` may be a transaction (one connection). Birthdays first: someone who
	// is a minor all through the range is JArbSchG's alone, so their stints are never read here.
	const everyone = canonicalIds(input.employeeIds);
	const birthdays = await loadEmployeeBirthdays(db, {
		organizationId: input.organizationId,
		employeeIds: everyone,
	});
	const lastDay = parsePlainDate(input.judgedUntil ?? input.until).subtract({ days: 1 });
	const adults = everyone.filter(
		(employeeId) => !isMinorOn(birthdays.get(employeeId) ?? null, lastDay),
	);
	const employeeTime = await loadEmployeeTime(db, input.organizationId, adults);
	// Only who has some employee time in the range (External Contractors have none) needs a
	// contract resolved or work read.
	const range = {
		start: localDayRange(input.from, input.timezone).start,
		endExclusive: localDayRange(input.until, input.timezone).start,
	};
	const employeeIds = adults.filter(
		(employeeId) => employeeTime.within(employeeId, range).length > 0,
	);
	const publicHolidaysByEmployee = await loadHolidayDateKeys(db, {
		organizationId: input.organizationId,
		employeeIds,
		from: input.holidaysFrom ?? input.from,
		until: input.holidaysUntil ?? input.until,
		publicOnly: true,
	});
	// The judged Sundays, and the public holidays: a worked holiday is judged on its own day.
	const holidayDates = [...publicHolidaysByEmployee.values()].flatMap((dates) => [...dates]);
	const contracts = await loadEffectiveContractsBatch(db, {
		organizationId: input.organizationId,
		employeeIds,
		dates: [...new Set([...input.contractDates, ...holidayDates])].sort(),
		organizationTimezone: input.timezone,
		timezoneOverride: input.timezone,
	});
	const workByEmployee = await loadSundayRestWork(db, { ...input, employeeIds, employeeTime });
	const shiftsByEmployee = await loadSundayRestShifts(db, { ...input, employeeIds, employeeTime });
	const absenceDaysByEmployee = await loadApprovedAbsenceDays(db, { ...input, employeeIds });
	return {
		employeeIds,
		employeeTime,
		birthdays,
		contracts,
		workByEmployee,
		shiftsByEmployee,
		publicHolidaysByEmployee,
		absenceDaysByEmployee,
	};
}

/**
 * The facts of `employeeIds` over the days of all `parts`, given in the order of their days: two that
 * follow each other may both hold the work and shifts around the day they meet.
 */
export async function mergeSundayRestFacts(
	employeeIds: readonly string[],
	parts: readonly SundayRestFacts[],
): Promise<SundayRestFacts> {
	const { employeeTime, birthdays } = parts.at(-1) as SundayRestFacts;
	const contracts = new Map<string, ReadonlyMap<string, EffectiveContractOnDay>>();
	const workByEmployee = new Map<string, readonly SundayRestWork[]>();
	const shiftsByEmployee = new Map<string, readonly SundayRestPlannedShift[]>();
	const publicHolidaysByEmployee = new Map<string, ReadonlySet<string>>();
	const absenceDaysByEmployee = new Map<string, ReadonlySet<string>>();
	for await (const employeeId of inTurns(employeeIds)) {
		const all = <T>(of: (facts: SundayRestFacts) => ReadonlyMap<string, Iterable<T>>): T[] =>
			parts.flatMap((part) => [...(of(part).get(employeeId) ?? [])]);
		contracts.set(employeeId, new Map(all((part) => part.contracts)));
		workByEmployee.set(employeeId, onceEach(all((part) => part.workByEmployee)));
		shiftsByEmployee.set(employeeId, onceEach(all((part) => part.shiftsByEmployee)));
		publicHolidaysByEmployee.set(employeeId, new Set(all((part) => part.publicHolidaysByEmployee)));
		absenceDaysByEmployee.set(employeeId, new Set(all((part) => part.absenceDaysByEmployee)));
	}
	return {
		employeeIds,
		employeeTime,
		birthdays,
		contracts,
		workByEmployee,
		shiftsByEmployee,
		publicHolidaysByEmployee,
		absenceDaysByEmployee,
	};
}

/** The records without those whose id was there before. */
function onceEach<T extends { readonly id?: string | null }>(records: readonly T[]): T[] {
	const seen = new Set<string>();
	return records.filter(({ id }) => {
		if (!id) return true;
		if (seen.has(id)) return false;
		seen.add(id);
		return true;
	});
}

/** The effective contract of each employee on each of their public holidays in `[from, until)`. */
export async function loadHolidayContracts(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
		readonly from: string;
		readonly until: string;
	},
): Promise<ReadonlyMap<string, ReadonlyMap<string, EffectiveContractOnDay>>> {
	const employeeIds = canonicalIds(input.employeeIds);
	const holidays = await loadHolidayDateKeys(db, { ...input, employeeIds, publicOnly: true });
	const datesByEmployee = new Map(
		[...holidays].map(([employeeId, dates]) => [employeeId, [...dates].sort()] as const),
	);
	return loadDayContracts(db, { ...input, datesByEmployee });
}

/** The effective contract of each employee on each of their dates (`YYYY-MM-DD`, sorted). */
export async function loadDayContracts(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly datesByEmployee: ReadonlyMap<string, readonly string[]>;
	},
): Promise<ReadonlyMap<string, ReadonlyMap<string, EffectiveContractOnDay>>> {
	const { datesByEmployee } = input;
	return loadEffectiveContractsBatch(db, {
		organizationId: input.organizationId,
		employeeIds: canonicalIds([...datesByEmployee.keys()]),
		dates: [...new Set([...datesByEmployee.values()].flat())].sort(),
		datesByEmployee,
		organizationTimezone: input.timezone,
		timezoneOverride: input.timezone,
	});
}

/**
 * The days `[from, until)` of every approved absence (any type, half days too) per employee. Absence
 * days are calendar days: no time zone applies.
 */
async function loadApprovedAbsenceDays(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		readonly from: string;
		readonly until: string;
	},
): Promise<Map<string, Set<string>>> {
	const result = new Map<string, Set<string>>();
	if (input.employeeIds.length === 0) return result;
	const last = parsePlainDate(input.until).subtract({ days: 1 });
	const rows = await db
		.select({
			employeeId: absenceEntry.employeeId,
			startDate: absenceEntry.startDate,
			endDate: absenceEntry.endDate,
		})
		.from(absenceEntry)
		.where(
			and(
				eq(absenceEntry.organizationId, input.organizationId),
				inArray(absenceEntry.employeeId, [...input.employeeIds]),
				eq(absenceEntry.status, "approved"),
				lte(absenceEntry.startDate, last.toString()),
				gte(absenceEntry.endDate, input.from),
			),
		)
		.orderBy(asc(absenceEntry.employeeId), asc(absenceEntry.startDate), asc(absenceEntry.id));
	const from = parsePlainDate(input.from);
	for (const row of rows) {
		const days = result.get(row.employeeId) ?? new Set<string>();
		const start = parsePlainDate(row.startDate);
		const end = parsePlainDate(row.endDate);
		for (
			let day = comparePlainDates(start, from) > 0 ? start : from;
			comparePlainDates(day, end) <= 0 && comparePlainDates(day, last) <= 0;
			day = day.add({ days: 1 })
		) {
			days.add(day.toString());
		}
		result.set(row.employeeId, days);
	}
	return result;
}

/**
 * Not deleted work overlapping `[from, until)` (two days wider each side, for event-local days),
 * in employee time only, with the UTC offsets captured on its clock-in and clock-out: also a
 * clock-in still running from before `from`, and a completed period stored with its duration only.
 */
async function loadSundayRestWork(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
		readonly from: string;
		readonly until: string;
		readonly employeeTime: EmployeeTime;
	},
): Promise<Map<string, SundayRestWork[]>> {
	const result = new Map<string, SundayRestWork[]>();
	if (input.employeeIds.length === 0) return result;
	// Wider: event-local days may sit up to a day off the organization's.
	const lower = dateFromInstant(
		localDayRange(parsePlainDate(input.from).subtract({ days: 2 }).toString(), input.timezone)
			.start,
	);
	const upper = dateFromInstant(
		localDayRange(parsePlainDate(input.until).add({ days: 1 }).toString(), input.timezone).start,
	);
	const { clockIn, clockOut, clockInOffset, clockOutOffset } = sundayRestClockEntries();
	const stored = await db
		.select({
			id: workPeriod.id,
			employeeId: workPeriod.employeeId,
			startTime: workPeriod.startTime,
			endTime: workPeriod.endTime,
			durationMinutes: workPeriod.durationMinutes,
			isActive: workPeriod.isActive,
			clockInOffsetMinutes: clockInOffset,
			clockOutOffsetMinutes: clockOutOffset,
		})
		.from(workPeriod)
		.innerJoin(
			clockIn,
			and(
				eq(clockIn.id, workPeriod.clockInId),
				eq(clockIn.organizationId, workPeriod.organizationId),
			),
		)
		.leftJoin(
			clockOut,
			and(
				eq(clockOut.id, workPeriod.clockOutId),
				eq(clockOut.organizationId, workPeriod.organizationId),
			),
		)
		.where(
			and(
				eq(workPeriod.organizationId, input.organizationId),
				inArray(workPeriod.employeeId, [...input.employeeIds]),
				isNull(workPeriod.deletedAt),
				lt(workPeriod.startTime, upper),
				or(
					gte(workPeriod.startTime, lower),
					eq(workPeriod.isActive, true),
					gt(workPeriod.endTime, lower),
					and(
						isNull(workPeriod.endTime),
						sql`${workPeriod.startTime} + make_interval(mins => ${workPeriod.durationMinutes}) > ${lower}`,
					),
				),
			),
		)
		.orderBy(asc(workPeriod.startTime), asc(workPeriod.id));
	const rows = employeeWorkRows(
		input.employeeTime,
		stored.flatMap((row) => {
			if (row.isActive) return [{ ...row, endTime: null }];
			if (row.endTime) return [row];
			// A completed period stored with its duration only ends that long after its start.
			if (row.durationMinutes === null) return [];
			const endTime = dateFromInstant(
				instantFromDate(row.startTime).add({ minutes: row.durationMinutes }),
			);
			return [{ ...row, endTime }];
		}),
	);
	for (const row of rows) {
		const records = result.get(row.employeeId) ?? [];
		records.push({
			id: row.id,
			start: instantFromDate(row.startTime),
			end: row.endTime ? instantFromDate(row.endTime) : null,
			clockInOffsetMinutes: row.clockInOffsetMinutes,
			clockOutOffsetMinutes: row.endTime
				? (row.clockOutOffsetMinutes ?? row.clockInOffsetMinutes)
				: null,
		});
		result.set(row.employeeId, records);
	}
	return result;
}

/**
 * The day before which each employee worked on no day: the organization-local date of their first
 * recorded work, two days earlier (event-local days may sit up to a day off). Employees without
 * recorded work have no entry.
 */
export async function loadFirstRecordedWorkDays(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
	},
): Promise<Map<string, PlainDate>> {
	if (input.employeeIds.length === 0) return new Map();
	const rows = await db
		.select({ employeeId: workPeriod.employeeId, first: min(workPeriod.startTime) })
		.from(workPeriod)
		.where(
			and(
				eq(workPeriod.organizationId, input.organizationId),
				inArray(workPeriod.employeeId, canonicalIds(input.employeeIds)),
				isNull(workPeriod.deletedAt),
			),
		)
		.groupBy(workPeriod.employeeId)
		.orderBy(asc(workPeriod.employeeId));
	return new Map(
		rows.flatMap(({ employeeId, first }) =>
			first
				? [
						[
							employeeId,
							plainDateAt(instantFromDate(first), input.timezone).subtract({ days: 2 }),
						] as const,
					]
				: [],
		),
	);
}

/** The date of each employee's last assigned shift of `shiftStatuses`; none has no entry. */
export async function loadLastPlannedDays(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
		readonly shiftStatuses: readonly SundayRestShiftStatus[];
	},
): Promise<Map<string, PlainDate>> {
	if (input.employeeIds.length === 0 || input.shiftStatuses.length === 0) return new Map();
	const rows = await db
		.select({ employeeId: shift.employeeId, last: max(shift.date) })
		.from(shift)
		.where(
			and(
				eq(shift.organizationId, input.organizationId),
				inArray(shift.employeeId, canonicalIds(input.employeeIds)),
				inArray(shift.status, [...new Set(input.shiftStatuses)].sort()),
			),
		)
		.groupBy(shift.employeeId)
		.orderBy(asc(shift.employeeId));
	return new Map(
		rows.flatMap(({ employeeId, last }) =>
			employeeId && last ? [[employeeId, shiftCalendarDate(last, input.timezone)] as const] : [],
		),
	);
}

/**
 * Assigned shifts of `shiftStatuses` dated from the day before `from` until `until`, in employee
 * time only, leaving out the shift being edited and any excluded shifts.
 */
async function loadSundayRestShifts(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
		readonly from: string;
		readonly until: string;
		readonly shiftStatuses: readonly SundayRestShiftStatus[];
		readonly replacesShiftId?: string | null;
		readonly excludedShiftIds?: readonly string[];
		readonly employeeTime: EmployeeTime;
	},
): Promise<Map<string, SundayRestPlannedShift[]>> {
	const result = new Map<string, SundayRestPlannedShift[]>();
	if (input.employeeIds.length === 0 || input.shiftStatuses.length === 0) return result;
	const bounds = shiftDateRangeBounds(
		parsePlainDate(input.from).subtract({ days: 1 }),
		input.until,
		input.timezone,
	);
	const conditions = [
		eq(shift.organizationId, input.organizationId),
		inArray(shift.employeeId, [...input.employeeIds]),
		inArray(shift.status, [...new Set(input.shiftStatuses)].sort()),
		gte(shift.date, bounds.start),
		lt(shift.date, bounds.endExclusive),
	];
	if (input.replacesShiftId) conditions.push(ne(shift.id, input.replacesShiftId));
	if (input.excludedShiftIds?.length) {
		conditions.push(notInArray(shift.id, [...input.excludedShiftIds].sort()));
	}
	const rows = employeeShiftRows(
		input.employeeTime,
		await db
			.select({
				id: shift.id,
				employeeId: shift.employeeId,
				date: shift.date,
				startTime: shift.startTime,
				endTime: shift.endTime,
			})
			.from(shift)
			.where(and(...conditions))
			.orderBy(asc(shift.date), asc(shift.startTime), asc(shift.id)),
		input.timezone,
	);
	for (const row of rows) {
		if (!row.employeeId) continue;
		const interval = shiftInterval(
			{
				date: shiftCalendarDate(row.date, input.timezone),
				startTime: row.startTime,
				endTime: row.endTime,
			},
			input.timezone,
		);
		const shifts = result.get(row.employeeId) ?? [];
		shifts.push({ id: row.id, start: interval.start, end: interval.end });
		result.set(row.employeeId, shifts);
	}
	return result;
}

/**
 * The organization's last published shift date ("roster published through"), or null when it
 * has published none. The review inbox treats future days up to it as covered by a roster.
 */
export async function loadRosterPublishedThrough(
	db: SundayRestReader,
	input: { readonly organizationId: string; readonly timezone: string },
): Promise<PlainDate | null> {
	const [row] = await db
		.select({ date: shift.date })
		.from(shift)
		.where(and(eq(shift.organizationId, input.organizationId), eq(shift.status, "published")))
		.orderBy(desc(shift.date))
		.limit(1);
	return row ? shiftCalendarDate(row.date, input.timezone) : null;
}
