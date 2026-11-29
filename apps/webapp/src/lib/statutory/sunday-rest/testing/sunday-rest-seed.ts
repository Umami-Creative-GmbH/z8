/**
 * Raw-SQL seeding for the #2124 PostgreSQL suites: holidays of each kind and approved absences.
 * Pair with `statutoryFixture` and `youthSeed`. Seeding must not depend on the code under test.
 */
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { FixtureEmployee, FixtureOrganization } from "@/test/statutory-fixtures";

export function sundayRestSeed(admin: Pool) {
	return {
		/** A one-day holiday of a new category of `type`, assigned to the whole organization. */
		async holiday(
			org: FixtureOrganization,
			creator: { userId: string },
			date: string,
			type: "public_holiday" | "company_holiday" = "public_holiday",
		): Promise<string> {
			const categoryId = randomUUID();
			const holidayId = randomUUID();
			await admin.query(
				`insert into holiday_category (id, organization_id, type, name, blocks_time_entry, updated_at)
				 values ($1, $2, $3, $4, false, now())`,
				[categoryId, org.id, type, `${type} ${holidayId}`],
			);
			await admin.query(
				`insert into holiday (id, organization_id, category_id, name, start_date, end_date, created_by, updated_at)
				 values ($1, $2, $3, 'Holiday', $4, $5, $6, now())`,
				[holidayId, org.id, categoryId, `${date}T00:00:00Z`, `${date}T23:59:59Z`, creator.userId],
			);
			await admin.query(
				`insert into holiday_assignment (holiday_id, organization_id, assignment_type, created_by, updated_at)
				 values ($1, $2, 'organization', $3, now())`,
				[holidayId, org.id, creator.userId],
			);
			return holidayId;
		},

		/**
		 * A preset (country or region) assigned to the whole organization, with holidays on
		 * `month`/`day` every year of the imported `holidayType` ("public", "school", …), in a new
		 * category of `category` when given, as a bulk import with a category stores them.
		 */
		async presetHolidays(
			org: FixtureOrganization,
			creator: { userId: string },
			holidays: readonly {
				month: number;
				day: number;
				holidayType: string | null;
				category?: "public_holiday" | "company_holiday";
			}[],
		): Promise<void> {
			const presetId = randomUUID();
			await admin.query(
				`insert into holiday_preset (id, organization_id, name, created_by, updated_at)
				 values ($1, $2, $3, $4, now())`,
				[presetId, org.id, `Preset ${presetId}`, creator.userId],
			);
			for (const holiday of holidays) {
				const categoryId = holiday.category ? randomUUID() : null;
				if (categoryId) {
					await admin.query(
						`insert into holiday_category (id, organization_id, type, name, blocks_time_entry, updated_at)
						 values ($1, $2, $3, $4, false, now())`,
						[categoryId, org.id, holiday.category, `${holiday.category} ${categoryId}`],
					);
				}
				await admin.query(
					`insert into holiday_preset_holiday (preset_id, name, month, day, holiday_type, category_id)
					 values ($1, $2, $3, $4, $5, $6)`,
					[
						presetId,
						`Preset day ${holiday.month}-${holiday.day}`,
						holiday.month,
						holiday.day,
						holiday.holidayType,
						categoryId,
					],
				);
			}
			await admin.query(
				`insert into holiday_preset_assignment (preset_id, organization_id, assignment_type, created_by, updated_at)
				 values ($1, $2, 'organization', $3, now())`,
				[presetId, org.id, creator.userId],
			);
		},

		/** An absence of a new category of `type`, approved unless said otherwise. */
		async absence(
			org: FixtureOrganization,
			who: FixtureEmployee,
			input: {
				type: "sick" | "vacation" | "unpaid" | "home_office";
				startDate: string;
				endDate: string;
				status?: "approved" | "pending" | "rejected";
				startPeriod?: "full_day" | "am" | "pm";
			},
		): Promise<void> {
			const categoryId = randomUUID();
			await admin.query(
				`insert into absence_category (id, organization_id, type, name, requires_work_time, updated_at)
				 values ($1, $2, $3, $4, $5, now())`,
				[
					categoryId,
					org.id,
					input.type,
					`${input.type} ${categoryId}`,
					input.type === "home_office",
				],
			);
			await admin.query(
				`insert into absence_entry (employee_id, organization_id, category_id, start_date, end_date, start_period, status, updated_at)
				 values ($1, $2, $3, $4, $5, $6, $7, now())`,
				[
					who.employeeId,
					org.id,
					categoryId,
					input.startDate,
					input.endDate,
					input.startPeriod ?? "full_day",
					input.status ?? "approved",
				],
			);
		},
	};
}
