/**
 * ICS Feed Management API
 *
 * Manages ICS feed tokens for users and teams. A feed URL is returned only
 * when the feed is created or regenerated (#991); listings never carry it.
 *
 * GET /api/calendar/ics-feeds - List user's feeds
 * POST /api/calendar/ics-feeds - Create a new feed
 */

import { and, eq, isNull } from "drizzle-orm";
import { headers } from "next/headers";
import { connection, type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { employee, icsFeed, team } from "@/db/schema";
import { auditedTransaction } from "@/lib/audit/audited-transaction";
import { AuditAction } from "@/lib/audit-logger";
import { auth } from "@/lib/auth";
import { getAbility } from "@/lib/auth-helpers";
import { ForbiddenError, toHttpError } from "@/lib/authorization";
import { recordIcsFeedAudit } from "@/lib/calendar-sync/ics-feed-audit";
import { issueIcsFeedSecret } from "@/lib/calendar-sync/ics-feed-secret";

// ============================================
// VALIDATION
// ============================================

const createFeedSchema = z.object({
	feedType: z.enum(["user", "team"]),
	teamId: z.uuid().optional(),
	includeApproved: z.boolean().default(true),
	includePending: z.boolean().default(true),
});

// ============================================
// GET - List feeds
// ============================================

export async function GET(_request: NextRequest) {
	await connection();

	try {
		const headersList = await headers();
		const session = await auth.api.getSession({ headers: headersList });

		if (!session?.user) {
			return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
		}

		const activeOrgId = session.session.activeOrganizationId;
		if (!activeOrgId) {
			return NextResponse.json({ error: "No active organization" }, { status: 400 });
		}

		// Get employee record
		const emp = await db.query.employee.findFirst({
			where: and(eq(employee.userId, session.user.id), eq(employee.organizationId, activeOrgId)),
		});

		if (!emp) {
			return NextResponse.json({ error: "Employee not found" }, { status: 404 });
		}

		// Check CASL permissions for viewing calendar
		const ability = await getAbility();
		if (!ability || ability.cannot("read", "Calendar")) {
			const error = new ForbiddenError("read", "Calendar");
			const httpError = toHttpError(error);
			return NextResponse.json(httpError.body, { status: httpError.status });
		}

		// Get user's personal feed
		const userFeed = await db.query.icsFeed.findFirst({
			where: and(
				eq(icsFeed.organizationId, activeOrgId),
				eq(icsFeed.employeeId, emp.id),
				eq(icsFeed.feedType, "user"),
				isNull(icsFeed.revokedAt),
			),
		});

		// Get team feeds (only if user can manage calendars)
		const canManageCalendar = ability.can("manage", "Calendar");
		const teamFeeds = canManageCalendar
			? await db.query.icsFeed.findMany({
					where: and(
						eq(icsFeed.organizationId, activeOrgId),
						eq(icsFeed.feedType, "team"),
						isNull(icsFeed.revokedAt),
					),
					with: {
						team: true,
					},
				})
			: [];

		// Build response
		const feeds = [];

		if (userFeed) {
			feeds.push({
				id: userFeed.id,
				feedType: userFeed.feedType,
				includeApproved: userFeed.includeApproved,
				includePending: userFeed.includePending,
				lastUsedAt: userFeed.lastUsedAt,
				createdAt: userFeed.createdAt,
			});
		}

		// Only include team feeds if user can manage calendar
		if (canManageCalendar) {
			for (const feed of teamFeeds) {
				feeds.push({
					id: feed.id,
					feedType: feed.feedType,
					teamId: feed.teamId,
					teamName: (feed.team as { name?: string })?.name,
					includeApproved: feed.includeApproved,
					includePending: feed.includePending,
					lastUsedAt: feed.lastUsedAt,
					createdAt: feed.createdAt,
				});
			}
		}

		return NextResponse.json({ feeds });
	} catch (error) {
		console.error("Error fetching ICS feeds:", error);
		return NextResponse.json({ error: "Failed to fetch feeds" }, { status: 500 });
	}
}

// ============================================
// POST - Create feed
// ============================================

export async function POST(request: NextRequest) {
	await connection();

	try {
		const headersList = await headers();
		const session = await auth.api.getSession({ headers: headersList });

		if (!session?.user) {
			return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
		}

		const activeOrgId = session.session.activeOrganizationId;
		if (!activeOrgId) {
			return NextResponse.json({ error: "No active organization" }, { status: 400 });
		}

		// Parse and validate request
		const body = await request.json();
		const validationResult = createFeedSchema.safeParse(body);

		if (!validationResult.success) {
			return NextResponse.json(
				{ error: "Invalid request", details: validationResult.error.issues },
				{ status: 400 },
			);
		}

		const { feedType, teamId, includeApproved, includePending } = validationResult.data;

		// Get employee record
		const emp = await db.query.employee.findFirst({
			where: and(eq(employee.userId, session.user.id), eq(employee.organizationId, activeOrgId)),
		});

		if (!emp) {
			return NextResponse.json({ error: "Employee not found" }, { status: 404 });
		}

		// Check CASL permissions
		const ability = await getAbility();

		// Validate based on feed type
		if (feedType === "team") {
			if (!teamId) {
				return NextResponse.json({ error: "teamId is required for team feeds" }, { status: 400 });
			}

			// Only users who can manage calendars can create team feeds
			if (!ability || ability.cannot("manage", "Calendar")) {
				const error = new ForbiddenError("manage", "Calendar");
				const httpError = toHttpError(error);
				return NextResponse.json(httpError.body, { status: httpError.status });
			}

			// Validate team exists in org
			const teamRecord = await db.query.team.findFirst({
				where: and(eq(team.id, teamId), eq(team.organizationId, activeOrgId)),
			});

			if (!teamRecord) {
				return NextResponse.json({ error: "Team not found" }, { status: 404 });
			}

			// Check if feed already exists
			const existingFeed = await db.query.icsFeed.findFirst({
				where: and(
					eq(icsFeed.organizationId, activeOrgId),
					eq(icsFeed.teamId, teamId),
					eq(icsFeed.feedType, "team"),
					isNull(icsFeed.revokedAt),
				),
			});

			if (existingFeed) {
				return NextResponse.json(
					{ error: "Team feed already exists", feedId: existingFeed.id },
					{ status: 409 },
				);
			}
		} else {
			// User feed - must have at least read Calendar permission
			if (!ability || ability.cannot("read", "Calendar")) {
				const error = new ForbiddenError("read", "Calendar");
				const httpError = toHttpError(error);
				return NextResponse.json(httpError.body, { status: httpError.status });
			}

			// Check if feed already exists
			const existingFeed = await db.query.icsFeed.findFirst({
				where: and(
					eq(icsFeed.organizationId, activeOrgId),
					eq(icsFeed.employeeId, emp.id),
					eq(icsFeed.feedType, "user"),
					isNull(icsFeed.revokedAt),
				),
			});

			if (existingFeed) {
				return NextResponse.json(
					{ error: "User feed already exists", feedId: existingFeed.id },
					{ status: 409 },
				);
			}
		}

		// Create the feed; the URL is shown only in this response
		const { url, secretDigest, secretHashVersion } = issueIcsFeedSecret();

		const newFeed = await auditedTransaction(db, async (tx, audit) => {
			const [created] = await tx
				.insert(icsFeed)
				.values({
					organizationId: activeOrgId,
					feedType,
					employeeId: feedType === "user" ? emp.id : null,
					teamId: feedType === "team" ? teamId : null,
					secretDigest,
					secretHashVersion,
					includeApproved,
					includePending,
					createdBy: session.user.id,
					updatedAt: new Date(),
				})
				.returning();
			await recordIcsFeedAudit(tx, audit, {
				action: AuditAction.ICS_FEED_CREATED,
				feed: created,
				actor: session.user,
				request,
			});
			return created;
		});

		return NextResponse.json({
			id: newFeed.id,
			feedType: newFeed.feedType,
			url,
			includeApproved: newFeed.includeApproved,
			includePending: newFeed.includePending,
			createdAt: newFeed.createdAt,
		});
	} catch (error) {
		console.error("Error creating ICS feed:", error);
		return NextResponse.json({ error: "Failed to create feed" }, { status: 500 });
	}
}
