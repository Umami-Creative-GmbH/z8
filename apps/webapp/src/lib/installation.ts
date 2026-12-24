/**
 * What this installation knows about itself for the Fair Usage Policy: its
 * domain, its license and how many people use it. Nothing here belongs to a
 * single organization.
 */
import { and, countDistinct, eq, exists, gte, isNull, lte, not, notExists, or } from "drizzle-orm";
import { db } from "@/db";
import { session, user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { env } from "@/env";
import { dateFromInstant, type Instant } from "@/lib/datetime/temporal-core";
import { getConfiguredMainOrigins } from "@/lib/domain/platform-domain";
import { isFormerEmployee } from "@/lib/employee-lifecycle/current-roster";
import { HOSTED_DOMAIN } from "@/lib/hosted-domain";
import { isTelemetryDomain, type TelemetryLicenseType } from "@/lib/telemetry-protocol";

/**
 * Host name of the main address the operator configured, or null when there is
 * none or it is not a name (an IP address, for example).
 */
export function getInstallationDomain(): string | null {
	const [mainOrigin] = getConfiguredMainOrigins();
	if (!mainOrigin) return null;
	// URL already lowercases the name and turns it into its xn-- form.
	const hostname = new URL(mainOrigin).hostname.replace(/\.$/, "");
	return isTelemetryDomain(hostname) ? hostname : null;
}

/**
 * The license the operator declares with LICENSE_TYPE. Nothing verifies it: the
 * central service decides with its own mark.
 */
export function getInstallationLicenseType(): TelemetryLicenseType {
	return env.LICENSE_TYPE === "enterprise" ? "enterprise" : "community";
}

/**
 * Whether the free limit of the Fair Usage Policy applies here: not with an
 * enterprise license, and not on the service Umami Creative hosts itself.
 */
export function isFairUseLimitApplicable(): boolean {
	if (getInstallationLicenseType() === "enterprise") return false;
	const domain = getInstallationDomain();
	return domain !== HOSTED_DOMAIN && !domain?.endsWith(`.${HOSTED_DOMAIN}`);
}

/**
 * Active users as the Fair Usage Policy defines them: accounts with a session in
 * the last 24 hours, in all organizations together. Deactivated accounts don't
 * count: banned users, and users who are a former employee everywhere. Users
 * without an employee record still count.
 */
export async function countActiveUsers(now: Instant): Promise<number> {
	// The same rule as isAccountBanned: an expired ban no longer blocks the account.
	const isNotBanned = or(
		isNull(user.banned),
		eq(user.banned, false),
		lte(user.banExpires, dateFromInstant(now)),
	);
	const employeeRecords = db
		.select({ id: employee.id })
		.from(employee)
		.where(eq(employee.userId, user.id));
	const currentEmployeeRecords = db
		.select({ id: employee.id })
		.from(employee)
		.where(and(eq(employee.userId, user.id), not(isFormerEmployee(employee, now))));

	const [row] = await db
		.select({ count: countDistinct(session.userId) })
		.from(session)
		.innerJoin(user, eq(user.id, session.userId))
		.where(
			and(
				gte(session.updatedAt, dateFromInstant(now.subtract({ hours: 24 }))),
				isNotBanned,
				or(notExists(employeeRecords), exists(currentEmployeeRecords)),
			),
		);
	return row?.count ?? 0;
}
