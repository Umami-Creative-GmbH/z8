import "server-only";
import { and, eq, inArray, isNotNull, lt, notExists, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
	vacationExternalLeaveNotice,
	vacationLeaveNoticeCorrection,
	vacationLeaveNoticeExpiry,
	vacationLeaveOpportunityAssessment,
	vacationZ8LeaveNotice,
} from "@/db/schema";
import {
	dateFromInstant,
	type Instant,
	instantFromDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import type { NoticeExpiryDebit, NoticeExpiryEvidence } from "./notice-based-expiry";

/**
 * Not corrected (#2086): a notice whose deadline HR confirmed was wrong is suspended for good and
 * dates no days, however its opportunity was documented.
 */
function uncorrected(database: AbsenceDaysDatabase, noticeColumn: AnyPgColumn, z8: boolean) {
	return notExists(
		database
			.select({ id: vacationLeaveNoticeCorrection.id })
			.from(vacationLeaveNoticeCorrection)
			.where(
				eq(
					z8
						? vacationLeaveNoticeCorrection.z8NoticeId
						: vacationLeaveNoticeCorrection.externalNoticeId,
					noticeColumn,
				),
			),
	);
}

/**
 * The leave notices of the organization that count as notice-based expiry evidence (#2084): an
 * external notice, or a Z8 notice with confirmed delivery, each with a documented opportunity to
 * take leave and not suspended by a deadline correction (#2086). `where` narrows both by employee,
 * deadline and the like.
 */
async function loadEvidence(
	database: AbsenceDaysDatabase,
	organizationId: string,
	where: {
		external: (table: typeof vacationExternalLeaveNotice) => SQL | undefined;
		z8: (table: typeof vacationZ8LeaveNotice) => SQL | undefined;
	},
): Promise<(NoticeExpiryEvidence & { employeeId: string })[]> {
	// One after another: `database` may be one connection.
	const external = await database
		.select({
			id: vacationExternalLeaveNotice.id,
			employeeId: vacationExternalLeaveNotice.employeeId,
			leaveYear: vacationExternalLeaveNotice.leaveYear,
			days: vacationExternalLeaveNotice.days,
			deliveredOn: vacationExternalLeaveNotice.deliveredOn,
			deadline: vacationExternalLeaveNotice.deadline,
			timezone: vacationExternalLeaveNotice.timezone,
			assessedAt: vacationLeaveOpportunityAssessment.assessedAt,
		})
		.from(vacationExternalLeaveNotice)
		.innerJoin(
			vacationLeaveOpportunityAssessment,
			and(
				eq(vacationLeaveOpportunityAssessment.externalNoticeId, vacationExternalLeaveNotice.id),
				eq(vacationLeaveOpportunityAssessment.organizationId, organizationId),
			),
		)
		.where(
			and(
				eq(vacationExternalLeaveNotice.organizationId, organizationId),
				uncorrected(database, vacationExternalLeaveNotice.id, false),
				where.external(vacationExternalLeaveNotice),
			),
		);
	const z8 = await database
		.select({
			id: vacationZ8LeaveNotice.id,
			employeeId: vacationZ8LeaveNotice.employeeId,
			leaveYear: vacationZ8LeaveNotice.leaveYear,
			days: vacationZ8LeaveNotice.days,
			deliveredAt: vacationZ8LeaveNotice.deliveredAt,
			deadline: vacationZ8LeaveNotice.deadline,
			timezone: vacationZ8LeaveNotice.timezone,
			assessedAt: vacationLeaveOpportunityAssessment.assessedAt,
		})
		.from(vacationZ8LeaveNotice)
		.innerJoin(
			vacationLeaveOpportunityAssessment,
			and(
				eq(vacationLeaveOpportunityAssessment.z8NoticeId, vacationZ8LeaveNotice.id),
				eq(vacationLeaveOpportunityAssessment.organizationId, organizationId),
			),
		)
		.where(
			and(
				eq(vacationZ8LeaveNotice.organizationId, organizationId),
				// Only confirmed delivery establishes a Z8 notice; queued, failed and unknown never do.
				eq(vacationZ8LeaveNotice.deliveryState, "delivered"),
				isNotNull(vacationZ8LeaveNotice.deliveredAt),
				uncorrected(database, vacationZ8LeaveNotice.id, true),
				where.z8(vacationZ8LeaveNotice),
			),
		);
	return [
		...external.map((row) => ({
			source: "external" as const,
			noticeId: row.id,
			employeeId: row.employeeId,
			leaveYear: row.leaveYear,
			days: Number(row.days),
			deliveredOn: row.deliveredOn,
			deadline: instantFromDate(row.deadline),
			timezone: row.timezone,
			assessedAt: row.assessedAt,
		})),
		...z8.map((row) => ({
			source: "z8" as const,
			noticeId: row.id,
			employeeId: row.employeeId,
			leaveYear: row.leaveYear,
			days: Number(row.days),
			deliveredOn: plainDateAt(instantFromDate(row.deliveredAt as Date), row.timezone).toString(),
			deadline: instantFromDate(row.deadline),
			timezone: row.timezone,
			assessedAt: row.assessedAt,
		})),
	]
		.filter(isUsableEvidence)
		.map(({ timezone: _timezone, assessedAt: _assessedAt, ...evidence }) => evidence);
}

/**
 * Evidence only where the notice can date days (ADR 0010): its deadline falls after its leave year
 * and after its delivery date, and HR documented the opportunity before the deadline's year ended.
 */
function isUsableEvidence(notice: {
	leaveYear: number;
	deliveredOn: string;
	deadline: Instant;
	timezone: string;
	assessedAt: Date;
}): boolean {
	const deadline = plainDateAt(notice.deadline, notice.timezone);
	return (
		deadline.year > notice.leaveYear &&
		deadline.toString() > notice.deliveredOn &&
		plainDateAt(instantFromDate(notice.assessedAt), notice.timezone).year <= deadline.year
	);
}

/**
 * Each employee's notice-based expiry evidence (#2084): their leave notices whose opportunity to
 * take leave HR documented, and the notice-based expiries already recorded. Organization-scoped.
 */
export async function loadNoticeExpiryEvidence(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[] },
): Promise<{
	notices: Map<string, NoticeExpiryEvidence[]>;
	debits: Map<string, NoticeExpiryDebit[]>;
}> {
	const notices = new Map<string, NoticeExpiryEvidence[]>();
	const debits = new Map<string, NoticeExpiryDebit[]>();
	if (!input.employeeIds.length) return { notices, debits };
	const employeeIds = [...input.employeeIds];
	for (const { employeeId, ...notice } of await loadEvidence(database, input.organizationId, {
		external: (table) => inArray(table.employeeId, employeeIds),
		z8: (table) => inArray(table.employeeId, employeeIds),
	}))
		notices.set(employeeId, [...(notices.get(employeeId) ?? []), notice]);
	const recorded = await database
		.select()
		.from(vacationLeaveNoticeExpiry)
		.where(
			and(
				eq(vacationLeaveNoticeExpiry.organizationId, input.organizationId),
				inArray(vacationLeaveNoticeExpiry.employeeId, employeeIds),
				// A corrected notice's expiries were reversed (#2086): its days are undated again.
				notExists(
					database
						.select({ id: vacationLeaveNoticeCorrection.id })
						.from(vacationLeaveNoticeCorrection)
						.where(
							or(
								and(
									eq(vacationLeaveNoticeExpiry.noticeSource, "external"),
									eq(
										vacationLeaveNoticeCorrection.externalNoticeId,
										vacationLeaveNoticeExpiry.noticeId,
									),
								),
								and(
									eq(vacationLeaveNoticeExpiry.noticeSource, "z8"),
									eq(vacationLeaveNoticeCorrection.z8NoticeId, vacationLeaveNoticeExpiry.noticeId),
								),
							),
						),
				),
			),
		);
	for (const row of recorded)
		debits.set(row.employeeId, [
			...(debits.get(row.employeeId) ?? []),
			{
				leaveId: row.leaveId,
				source: row.noticeSource,
				noticeId: row.noticeId,
				coveredDays: Number(row.coveredDays),
				expiredDays: Number(row.expiredDays),
				deadline: instantFromDate(row.deadline),
			},
		]);
	return { notices, debits };
}

/**
 * Whether a leave notice of the employee with a documented opportunity had its deadline before
 * `at`: a cheap pre-check for writes that may release days held past such a deadline (#2081).
 */
export async function hasPassedNoticeDeadline(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; at: Instant },
): Promise<boolean> {
	const before = dateFromInstant(input.at);
	const evidence = await loadEvidence(database, input.organizationId, {
		external: (table) => and(eq(table.employeeId, input.employeeId), lt(table.deadline, before)),
		z8: (table) => and(eq(table.employeeId, input.employeeId), lt(table.deadline, before)),
	});
	return evidence.length > 0;
}

/**
 * The (employee, receiving year) pairs the expiry job must look at for notice-based expiry: leave
 * notices of the organization with a documented opportunity whose deadline passed before
 * `currentDate` and that have not expired anything yet. The receiving year is the one holding the
 * deadline in the organization's timezone (`applyNoticeDeadlines`).
 */
export async function loadDueNoticeExpiryTargets(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; currentDate: Date; timezone: string },
): Promise<{ employeeId: string; year: number }[]> {
	const unspent = (source: "external" | "z8", noticeId: AnyPgColumn) =>
		notExists(
			database
				.select({ id: vacationLeaveNoticeExpiry.id })
				.from(vacationLeaveNoticeExpiry)
				.where(
					and(
						eq(vacationLeaveNoticeExpiry.noticeSource, source),
						eq(vacationLeaveNoticeExpiry.noticeId, noticeId),
					),
				),
		);
	const due = await loadEvidence(database, input.organizationId, {
		external: (table) => and(lt(table.deadline, input.currentDate), unspent("external", table.id)),
		z8: (table) => and(lt(table.deadline, input.currentDate), unspent("z8", table.id)),
	});
	return due.map((row) => ({
		employeeId: row.employeeId,
		year: row.deadline.toZonedDateTimeISO(input.timezone).year,
	}));
}
