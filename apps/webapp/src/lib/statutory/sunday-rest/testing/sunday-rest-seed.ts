/**
 * Raw-SQL seeding for the #2124, #2125 and #2126 PostgreSQL suites: holidays of each kind, approved
 * absences and work policies with a § 12 collective arrangement.
 * Pair with `statutoryFixture` and `youthSeed`. Seeding must not depend on the code under test.
 */
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { CollectiveArrangement } from "@/lib/work-policy/collective-arrangement";
import type { FixtureEmployee, FixtureOrganization } from "@/test/statutory-fixtures";

/** A hospital's arrangement: 10 free Sundays, holidays by the statute, unless said otherwise. */
export function hospitalArrangement(
	overrides: Partial<CollectiveArrangement> = {},
): CollectiveArrangement {
	return {
		reference: "TV Hospital 2025",
		sector: "hospital_care",
		minFreeSundays: 10,
		holidayRule: "statutory",
		holidayWindowDays: null,
		...overrides,
	};
}

export function sundayRestSeed(admin: Pool) {
	/** The last version number seeded per policy. */
	const versionNumbers = new Map<string, number>();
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

		/**
		 * A work policy with the given versions, assigned to one employee or (null) the whole
		 * organization. Regulations are enabled unless a version says otherwise.
		 */
		async policy(
			org: FixtureOrganization,
			creator: { userId: string },
			who: FixtureEmployee | null,
			versions: readonly {
				from: string;
				arrangement: CollectiveArrangement | null;
				regulationEnabled?: boolean;
				minRestPeriodMinutes?: number;
			}[],
		): Promise<string> {
			const policyId = randomUUID();
			await admin.query(
				`insert into work_policy (id, organization_id, name, schedule_enabled, created_by, updated_at)
				 values ($1, $2, $3, false, $4, now())`,
				[policyId, org.id, `Policy ${policyId}`, creator.userId],
			);
			for (const version of versions) {
				await this.policyVersion(org, creator, policyId, version);
			}
			await admin.query(
				`insert into work_policy_assignment
				 (policy_id, organization_id, assignment_type, employee_id, priority, created_by, updated_at)
				 values ($1, $2, $3, $4, $5, $6, now())`,
				[
					policyId,
					org.id,
					who ? "employee" : "organization",
					who?.employeeId ?? null,
					who ? 2 : 0,
					creator.userId,
				],
			);
			return policyId;
		},

		/** Another version of a work policy, also one effective in the past. */
		async policyVersion(
			org: FixtureOrganization,
			creator: { userId: string },
			policyId: string,
			version: {
				from: string;
				arrangement: CollectiveArrangement | null;
				regulationEnabled?: boolean;
				minRestPeriodMinutes?: number;
			},
		): Promise<void> {
			const versionNumber = (versionNumbers.get(policyId) ?? 0) + 1;
			versionNumbers.set(policyId, versionNumber);
			const {
				rows: [row],
			} = await admin.query<{ id: string }>(
				`insert into work_policy_version
				 (policy_id, organization_id, version_number, effective_from_date, schedule_enabled,
				  regulation_enabled, presence_enabled, created_by)
				 values ($1, $2, $6, $3, false, $4, false, $5) returning id`,
				[
					policyId,
					org.id,
					version.from,
					version.regulationEnabled ?? true,
					creator.userId,
					versionNumber,
				],
			);
			const { arrangement } = version;
			await admin.query(
				`insert into work_policy_regulation
				 (policy_id, policy_version_id, updated_at, collective_arrangement_reference,
				  collective_arrangement_sector, collective_arrangement_min_free_sundays,
				  collective_arrangement_holiday_rule, collective_arrangement_holiday_window_days,
				  min_rest_period_minutes)
				 values ($1, $2, now(), $3, $4, $5, $6, $7, $8)`,
				[
					policyId,
					row.id,
					arrangement?.reference ?? null,
					arrangement?.sector ?? null,
					arrangement?.minFreeSundays ?? null,
					arrangement?.holidayRule ?? null,
					arrangement?.holidayWindowDays ?? null,
					version.minRestPeriodMinutes ?? null,
				],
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
