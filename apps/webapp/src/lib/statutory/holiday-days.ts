/**
 * Assigned holidays of many employees over local days `[from, until)`, as date keys. Shared
 * by the statutory monitors (JArbSchG holidays, on-call released days, maternity protection). Read-only.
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

interface HolidayDaysInput {
	readonly organizationId: string;
	readonly employeeIds: readonly string[];
	readonly from: string;
	readonly until: string;
}

/** The holiday reader needs the relational query API; it only reads. */
const assignedHolidays = (db: Pick<DatabaseClient, "select">, input: HolidayDaysInput) =>
	getAssignedHolidaysForEmployees({
		organizationId: input.organizationId,
		employeeIds: input.employeeIds,
		startDate: new Date(`${input.from}T00:00:00.000Z`),
		endDate: new Date(`${parsePlainDate(input.until).subtract({ days: 1 })}T23:59:59.999Z`),
		database: db as DatabaseClient,
	});

/**
 * Assigned holiday date keys (`YYYY-MM-DD`) per employee over `[from, until)`, whatever their category;
 * every employee asked for has an entry.
 */
export async function loadHolidayDateKeys(
	db: Pick<DatabaseClient, "select">,
	input: HolidayDaysInput,
): Promise<Map<string, Set<string>>> {
	if (input.employeeIds.length === 0) return new Map();
	const holidays = await assignedHolidays(db, input);
	return new Map(
		input.employeeIds.map((employeeId) => [
			employeeId,
			getAssignedHolidayDateKeys(holidays.get(employeeId) ?? []),
		]),
	);
}

/** Categories of the organization's own days, which are no public holidays. */
const OWN_DAY_CATEGORIES = new Set(["company_holiday", "training_day"]);

/**
 * Like `loadHolidayDateKeys`, but of public holidays only: without the days the organization
 * categorizes as its own (company holidays, training days), and the bank, optional, school and
 * observance days a preset imported without a category. A day nothing says this of counts.
 */
export async function loadPublicHolidayDateKeys(
	db: Pick<DatabaseClient, "select">,
	input: HolidayDaysInput,
): Promise<Map<string, Set<string>>> {
	if (input.employeeIds.length === 0) return new Map();
	const holidays = await assignedHolidays(db, input);
	const categoryIds = [
		...new Set([...holidays.values()].flat().flatMap((holiday) => holiday.categoryId ?? [])),
	].sort();
	const categories =
		categoryIds.length === 0
			? []
			: await db
					.select({ id: holidayCategory.id, type: holidayCategory.type })
					.from(holidayCategory)
					.where(
						and(
							eq(holidayCategory.organizationId, input.organizationId),
							inArray(holidayCategory.id, categoryIds),
						),
					);
	const typeOf = new Map(categories.map((category) => [category.id, category.type]));
	const isPublic = (holiday: AssignedHolidayRange) => {
		const type = holiday.categoryId ? typeOf.get(holiday.categoryId) : undefined;
		return type
			? !OWN_DAY_CATEGORIES.has(type)
			: !holiday.holidayType || holiday.holidayType === "public";
	};
	return new Map(
		input.employeeIds.map((employeeId) => [
			employeeId,
			getAssignedHolidayDateKeys((holidays.get(employeeId) ?? []).filter(isPublic)),
		]),
	);
}
