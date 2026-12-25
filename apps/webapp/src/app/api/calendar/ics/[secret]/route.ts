/**
 * ICS Feed Endpoint
 *
 * Public endpoint that generates ICS calendar feeds for external calendar
 * applications to subscribe to. Authentication is via secret token in the URL;
 * the feed is found by the token's digest (#991).
 *
 * GET /api/calendar/ics/[secret]
 *
 * Returns: text/calendar (ICS format)
 */

import { and, eq, gte, inArray, isNull, lte, not, or } from "drizzle-orm";
import { DateTime } from "luxon";
import { connection, type NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { organization, user } from "@/db/auth-schema";
import { absenceCategory, absenceEntry, icsFeed } from "@/db/schema";
import { employee, team } from "@/db/schema/organization";
import type { AbsenceWithCategory } from "@/lib/absences/types";
import { generateICS, mapAbsencesToICSEvents } from "@/lib/calendar-sync/domain";
import {
	digestIcsFeedSecret,
	isWellFormedIcsFeedSecret,
} from "@/lib/calendar-sync/ics-feed-secret";
import { isFeedTypeEnabled, loadCalendarSyncSettings } from "@/lib/calendar-sync/organization-settings";
import type { ICSFeedOptions } from "@/lib/calendar-sync/types";
import { todayCalendarDateKey } from "@/lib/calendar/date-keys";
import { isFormerEmployee } from "@/lib/employee-lifecycle/current-roster";
import { checkRateLimit, createRateLimitResponse, getClientIp } from "@/lib/rate-limit";

// ============================================
// ROUTE HANDLER
// ============================================

async function handleCalendarIcsFeed(
	request: NextRequest,
	{ params }: { params: Promise<{ secret: string }> },
) {
	await connection(); // Opt out of caching for dynamic data

	const { secret } = await params;

	try {
		// 1. Find the active feed by the secret's digest
		const feed = isWellFormedIcsFeedSecret(secret)
			? await db.query.icsFeed.findFirst({
					where: and(
						eq(icsFeed.secretDigest, digestIcsFeedSecret(secret)),
						isNull(icsFeed.revokedAt),
					),
				})
			: undefined;

		// 2. Rate limit: unknown secrets per client IP, known feeds per feed.
		// Misses never consume a feed's budget, so guessing cannot lock a feed out.
		const rateLimit = feed
			? await checkRateLimit(feed.id, "icsFeed")
			: await checkRateLimit(getClientIp(request), "icsFeedMiss");
		if (!rateLimit.allowed) {
			return createRateLimitResponse(rateLimit, request);
		}

		// A feed type the organization turned off stops answering, like a revoked feed.
		if (
			!feed ||
			!isFeedTypeEnabled(await loadCalendarSyncSettings(db, feed.organizationId), feed.feedType)
		) {
			return new NextResponse("Feed not found", { status: 404 });
		}

		// 3. Record the fetch (fire and forget)
		db.update(icsFeed)
			.set({ lastUsedAt: new Date() })
			.where(and(eq(icsFeed.id, feed.id), eq(icsFeed.organizationId, feed.organizationId)))
			.catch(() => {
				// Ignore errors updating access time
			});

		// 4. Determine date range (past 30 days to next 365 days)
		const now = DateTime.now();
		const startDate = now.minus({ days: 30 }).toFormat("yyyy-MM-dd");
		const endDate = now.plus({ days: 365 }).toFormat("yyyy-MM-dd");

		// 5. Build status filter based on feed settings
		const statusFilters: Array<"pending" | "approved" | "rejected"> = [];
		if (feed.includeApproved) statusFilters.push("approved");
		if (feed.includePending) statusFilters.push("pending");

		if (statusFilters.length === 0) {
			// Return empty calendar if no statuses selected
			const emptyICS = generateICS([], {
				calendarName: "Z8 Absences",
				refreshInterval: 60,
			});
			return new NextResponse(emptyICS, {
				headers: getICSHeaders(),
			});
		}

		// 6. Fetch absences based on feed type
		let absences: AbsenceWithCategory[] = [];
		let calendarName = "Z8 Absences";
		let calendarDescription = "";
		let includeEmployeeName = false;

		if (feed.feedType === "user" && feed.employeeId) {
			// User feed: fetch absences for a single employee
			const emp = await db.query.employee.findFirst({
				where: and(
					eq(employee.id, feed.employeeId),
					eq(employee.organizationId, feed.organizationId),
				),
				with: { user: true },
			});

			if (emp) {
				calendarName = `${emp.user.name}'s Absences`;
				calendarDescription = `Absence calendar for ${emp.user.name}`;
			}

			absences = await fetchEmployeeAbsences(
				feed.employeeId,
				feed.organizationId,
				startDate,
				endDate,
				statusFilters,
			);
		} else if (feed.feedType === "team" && feed.teamId) {
			// Team feed: fetch absences for all team members
			const teamRecord = await db.query.team.findFirst({
				where: and(eq(team.id, feed.teamId), eq(team.organizationId, feed.organizationId)),
			});

			if (teamRecord) {
				calendarName = `${teamRecord.name} Team Absences`;
				calendarDescription = `Absence calendar for the ${teamRecord.name} team`;
				includeEmployeeName = true;
			}

			absences = await fetchTeamAbsences(
				feed.teamId,
				feed.organizationId,
				startDate,
				endDate,
				statusFilters,
			);
		}

		// 7. Map absences to ICS events
		const options: ICSFeedOptions = {
			calendarName,
			calendarDescription,
			refreshInterval: 60, // Refresh every hour
		};

		const events = mapAbsencesToICSEvents(absences, {
			organizationId: feed.organizationId,
			includeEmployeeName,
		});

		// 8. Generate ICS content
		const icsContent = generateICS(events, options);

		// 9. Return ICS response
		return new NextResponse(icsContent, {
			headers: getICSHeaders(),
		});
	} catch (error) {
		console.error("Error generating ICS feed:", error);
		return new NextResponse("Internal server error", { status: 500 });
	}
}

export { handleCalendarIcsFeed as GET };

// ============================================
// HELPERS
// ============================================

function getICSHeaders(): HeadersInit {
	return {
		"Content-Type": "text/calendar; charset=utf-8",
		"Content-Disposition": 'attachment; filename="calendar.ics"',
		"Cache-Control": "no-cache, no-store, must-revalidate",
		Pragma: "no-cache",
		Expires: "0",
	};
}

async function fetchEmployeeAbsences(
	employeeId: string,
	organizationId: string,
	startDate: string,
	endDate: string,
	statuses: Array<"pending" | "approved" | "rejected">,
): Promise<AbsenceWithCategory[]> {
	const results = await db
		.select({
			absence: absenceEntry,
			category: absenceCategory,
			user: user,
		})
		.from(absenceEntry)
		.innerJoin(absenceCategory, eq(absenceEntry.categoryId, absenceCategory.id))
		.innerJoin(employee, eq(absenceEntry.employeeId, employee.id))
		.innerJoin(user, eq(employee.userId, user.id))
		.where(
			and(
				eq(absenceEntry.employeeId, employeeId),
				eq(absenceEntry.organizationId, organizationId),
				eq(employee.organizationId, organizationId),
				eq(absenceCategory.organizationId, organizationId),
				inArray(absenceEntry.status, statuses),
				or(
					// Absence overlaps with our date range
					and(lte(absenceEntry.startDate, endDate), gte(absenceEntry.endDate, startDate)),
				),
			),
		);

	return results.map(({ absence, category }) => ({
		id: absence.id,
		employeeId: absence.employeeId,
		startDate: absence.startDate,
		startPeriod: absence.startPeriod,
		endDate: absence.endDate,
		endPeriod: absence.endPeriod,
		status: absence.status as "pending" | "approved" | "rejected",
		notes: absence.notes,
		sickDetail: absence.sickDetail,
		category: {
			id: category.id,
			name: category.name,
			type: category.type,
			color: category.color,
			countsAgainstVacation: category.countsAgainstVacation,
		},
		approvedBy: absence.approvedBy,
		approvedAt: absence.approvedAt,
		rejectionReason: absence.rejectionReason,
		createdAt: absence.createdAt,
	}));
}

async function fetchTeamAbsences(
	teamId: string,
	organizationId: string,
	startDate: string,
	endDate: string,
	statuses: Array<"pending" | "approved" | "rejected">,
): Promise<AbsenceWithCategory[]> {
	// First get all employees in the team
	const teamEmployees = await db.query.employee.findMany({
		where: and(eq(employee.teamId, teamId), eq(employee.organizationId, organizationId)),
		columns: { id: true },
	});

	const employeeIds = teamEmployees.map((e) => e.id);

	if (employeeIds.length === 0) {
		return [];
	}

	// A former employee's absences stop at the moment they left (#1438). That
	// moment isn't recorded yet, so their absences starting after today, in the
	// organization's timezone, are left out; past weeks still read correctly.
	const org = await db.query.organization.findFirst({
		where: eq(organization.id, organizationId),
		columns: { timezone: true },
	});
	const today = todayCalendarDateKey(org?.timezone || "UTC");

	const results = await db
		.select({
			absence: absenceEntry,
			category: absenceCategory,
			user: user,
			employee: employee,
		})
		.from(absenceEntry)
		.innerJoin(absenceCategory, eq(absenceEntry.categoryId, absenceCategory.id))
		.innerJoin(employee, eq(absenceEntry.employeeId, employee.id))
		.innerJoin(user, eq(employee.userId, user.id))
		.where(
			and(
				inArray(absenceEntry.employeeId, employeeIds),
				eq(absenceEntry.organizationId, organizationId),
				eq(employee.organizationId, organizationId),
				eq(absenceCategory.organizationId, organizationId),
				inArray(absenceEntry.status, statuses),
				or(and(lte(absenceEntry.startDate, endDate), gte(absenceEntry.endDate, startDate))),
				or(not(isFormerEmployee(employee)), lte(absenceEntry.startDate, today)),
			),
		);

	return results.map(({ absence, category, user: u }) => ({
		id: absence.id,
		employeeId: absence.employeeId,
		startDate: absence.startDate,
		startPeriod: absence.startPeriod,
		endDate: absence.endDate,
		endPeriod: absence.endPeriod,
		status: absence.status as "pending" | "approved" | "rejected",
		notes: absence.notes,
		sickDetail: absence.sickDetail,
		category: {
			id: category.id,
			name: category.name,
			type: category.type,
			color: category.color,
			countsAgainstVacation: category.countsAgainstVacation,
		},
		approvedBy: absence.approvedBy,
		approvedAt: absence.approvedAt,
		rejectionReason: absence.rejectionReason,
		createdAt: absence.createdAt,
		// Store employee name in a custom field for team feeds
		employeeName: u.name,
	})) as AbsenceWithCategory[];
}
