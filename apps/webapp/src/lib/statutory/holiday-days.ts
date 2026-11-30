/**
 * Assigned public holidays of many employees over local days `[from, until)`, as date keys. Shared
 * by the statutory monitors (JArbSchG holidays, on-call released days, ArbZG § 11). Read-only.
 */
import { and, eq, inArray } from "drizzle-orm";
import { holidayCategory } from "@/db/schema";
import {
	type AssignedHolidayRange,
	getAssignedHolidayDateKeys,
	getAssignedHolidaysForEmployees,
} from "@/lib/calendar/assigned-holidays";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";

/**
 * Public holiday date keys (`YYYY-MM-DD`) per employee over `[from, until)`; every employee asked
 * for has an entry. The holiday reader needs the relational query API; it only reads.
 *
 * `publicOnly` keeps statutory public holidays only (ArbZG § 11, #2124): an organization's own
 * holiday counts when its category is a public holiday, never a company holiday, training day or
 * custom category; a preset (country or region) holiday counts by the type it was imported as,
 * whatever category it was given (public, never a school holiday or an observance), and without a
 * type unless its category says otherwise. Without it every assigned holiday counts, as the JArbSchG
 * and on-call monitors have always read them.
 */
export async function loadHolidayDateKeys(
	db: Pick<DatabaseClient, "select">,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		readonly from: string;
		readonly until: string;
		readonly publicOnly?: boolean;
	},
): Promise<Map<string, Set<string>>> {
	if (input.employeeIds.length === 0) return new Map();
	const holidays = await getAssignedHolidaysForEmployees({
		organizationId: input.organizationId,
		employeeIds: input.employeeIds,
		startDate: new Date(`${input.from}T00:00:00.000Z`),
		endDate: new Date(`${parsePlainDate(input.until).subtract({ days: 1 })}T23:59:59.999Z`),
		database: db as DatabaseClient,
	});
	const counts = input.publicOnly
		? await publicHolidayFilter(db, input.organizationId, [
				...new Set([...holidays.values()].flat()),
			])
		: () => true;
	// The employees share the holidays assigned to them together: each one's dates are told once.
	const datesOf = new Map<AssignedHolidayRange, ReadonlySet<string>>();
	const countedDatesOf = (holiday: AssignedHolidayRange) => {
		let dates = datesOf.get(holiday);
		if (!dates) {
			dates = counts(holiday) ? getAssignedHolidayDateKeys([holiday]) : new Set();
			datesOf.set(holiday, dates);
		}
		return dates;
	};
	return new Map(
		input.employeeIds.map((employeeId) => [
			employeeId,
			new Set((holidays.get(employeeId) ?? []).flatMap((holiday) => [...countedDatesOf(holiday)])),
		]),
	);
}

/** Whether an assigned holiday is a statutory public holiday (see `loadHolidayDateKeys`). */
async function publicHolidayFilter(
	db: Pick<DatabaseClient, "select">,
	organizationId: string,
	holidays: readonly AssignedHolidayRange[],
): Promise<(holiday: AssignedHolidayRange) => boolean> {
	const categoryIds = [
		...new Set(holidays.flatMap((holiday) => (holiday.categoryId ? [holiday.categoryId] : []))),
	].sort();
	const categoryTypes = new Map(
		categoryIds.length === 0
			? []
			: (
					await db
						.select({ id: holidayCategory.id, type: holidayCategory.type })
						.from(holidayCategory)
						.where(
							and(
								eq(holidayCategory.organizationId, organizationId),
								inArray(holidayCategory.id, categoryIds),
							),
						)
				).map((row) => [row.id, row.type] as const),
	);
	return (holiday) => {
		// An import stores the type of each holiday and may give all of them one category: a school
		// holiday in a public holiday category is still a school holiday, and a public one in a company
		// holiday category still a public one.
		const { presetHolidayType } = holiday;
		if (presetHolidayType) return presetHolidayType === "public";
		if (holiday.categoryId) return categoryTypes.get(holiday.categoryId) === "public_holiday";
		// Only preset holidays may lack a category.
		return presetHolidayType !== undefined || Boolean(holiday.metadata?.presetId);
	};
}
