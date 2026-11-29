import "server-only";

import type { db as applicationDatabase } from "@/db";
import { type Clock, type PlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";

type Database = typeof applicationDatabase;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Pick<Transaction, "select">;

/**
 * Today in the organization's timezone: the day personal details are read on by
 * default and the earliest a change request may take effect. Never the viewer's
 * or the server's day.
 */
export async function organizationToday(
	reader: Reader,
	organizationId: string,
	clock: Clock,
): Promise<PlainDate> {
	const timezone = await loadOrganizationTimezone(reader, organizationId);
	return plainDateAt(clock.nowInstant(), timezone);
}
