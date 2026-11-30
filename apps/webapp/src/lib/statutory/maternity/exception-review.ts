/**
 * What the org admin's reviews of the maternity exceptions share (#2119, #2120): the findings as the
 * contributor judges them now, over the current roster, and who acknowledged.
 */
import { inArray } from "drizzle-orm";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { buildAuthUserDisplayName } from "@/lib/auth/derived-user-name";
import { type Instant, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { onCurrentRoster } from "@/lib/employee-lifecycle/current-roster";
import type { StatutoryFinding } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import { maternityScheduleContributor } from "./maternity-contributor";

type Reader = Pick<DatabaseClient, "select" | "query">;

/** What is stored as the acknowledgement's reason: never free text. */
export const CONDITIONS_CONFIRMED = "conditions_confirmed";

export async function evaluateMaternityFindings(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly employeeIds: readonly string[];
		readonly window: { readonly start: string; readonly endExclusive: string };
	},
): Promise<readonly StatutoryFinding[]> {
	return maternityScheduleContributor.evaluate({
		...input,
		db,
		proposedShifts: [],
		replacesShiftId: null,
		preferences: await loadOrganizationStatutoryPreferences(db, input.organizationId),
	});
}

export async function currentRosterIds(
	db: Reader,
	organizationId: string,
	now: Instant,
): Promise<string[]> {
	const roster = await db
		.select({ id: employee.id })
		.from(employee)
		.where(onCurrentRoster(organizationId, employee, now));
	return roster.map((row) => row.id);
}

/** Their names; a user without one is named by the id. */
export async function exceptionActorNames(
	db: Reader,
	userIds: readonly string[],
): Promise<(id: string) => string> {
	const rows =
		userIds.length === 0
			? []
			: await db
					.select({
						id: user.id,
						firstName: user.firstName,
						lastName: user.lastName,
						name: user.name,
						email: user.email,
					})
					.from(user)
					.where(inArray(user.id, [...new Set(userIds)].sort()));
	const names = new Map(rows.map((row) => [row.id, buildAuthUserDisplayName(row)]));
	return (id) => names.get(id) || id;
}

export function isDay(value: string): boolean {
	try {
		parsePlainDate(value);
		return true;
	} catch {
		return false;
	}
}
