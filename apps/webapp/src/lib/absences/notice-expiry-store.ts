import "server-only";
import { and, eq, inArray, lt, notExists } from "drizzle-orm";
import {
	vacationExternalLeaveNotice,
	vacationLeaveNoticeExpiry,
	vacationLeaveOpportunityAssessment,
} from "@/db/schema";
import { dateFromInstant, type Instant, instantFromDate } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import type { NoticeExpiryDebit, NoticeExpiryEvidence } from "./notice-based-expiry";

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
	// One after another: `database` may be one connection.
	const external = await database
		.select({
			id: vacationExternalLeaveNotice.id,
			employeeId: vacationExternalLeaveNotice.employeeId,
			leaveYear: vacationExternalLeaveNotice.leaveYear,
			days: vacationExternalLeaveNotice.days,
			deliveredOn: vacationExternalLeaveNotice.deliveredOn,
			deadline: vacationExternalLeaveNotice.deadline,
		})
		.from(vacationExternalLeaveNotice)
		.innerJoin(
			vacationLeaveOpportunityAssessment,
			and(
				eq(vacationLeaveOpportunityAssessment.externalNoticeId, vacationExternalLeaveNotice.id),
				eq(vacationLeaveOpportunityAssessment.organizationId, input.organizationId),
			),
		)
		.where(
			and(
				eq(vacationExternalLeaveNotice.organizationId, input.organizationId),
				inArray(vacationExternalLeaveNotice.employeeId, [...input.employeeIds]),
			),
		);
	for (const row of external)
		notices.set(row.employeeId, [
			...(notices.get(row.employeeId) ?? []),
			{
				source: "external",
				noticeId: row.id,
				leaveYear: row.leaveYear,
				days: Number(row.days),
				deliveredOn: row.deliveredOn,
				deadline: instantFromDate(row.deadline),
			},
		]);
	const recorded = await database
		.select()
		.from(vacationLeaveNoticeExpiry)
		.where(
			and(
				eq(vacationLeaveNoticeExpiry.organizationId, input.organizationId),
				inArray(vacationLeaveNoticeExpiry.employeeId, [...input.employeeIds]),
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
	const [found] = await database
		.select({ id: vacationExternalLeaveNotice.id })
		.from(vacationExternalLeaveNotice)
		.innerJoin(
			vacationLeaveOpportunityAssessment,
			and(
				eq(vacationLeaveOpportunityAssessment.externalNoticeId, vacationExternalLeaveNotice.id),
				eq(vacationLeaveOpportunityAssessment.organizationId, input.organizationId),
			),
		)
		.where(
			and(
				eq(vacationExternalLeaveNotice.organizationId, input.organizationId),
				eq(vacationExternalLeaveNotice.employeeId, input.employeeId),
				lt(vacationExternalLeaveNotice.deadline, dateFromInstant(input.at)),
			),
		)
		.limit(1);
	return Boolean(found);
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
	const due = await database
		.select({
			employeeId: vacationExternalLeaveNotice.employeeId,
			deadline: vacationExternalLeaveNotice.deadline,
		})
		.from(vacationExternalLeaveNotice)
		.innerJoin(
			vacationLeaveOpportunityAssessment,
			and(
				eq(vacationLeaveOpportunityAssessment.externalNoticeId, vacationExternalLeaveNotice.id),
				eq(vacationLeaveOpportunityAssessment.organizationId, input.organizationId),
			),
		)
		.where(
			and(
				eq(vacationExternalLeaveNotice.organizationId, input.organizationId),
				lt(vacationExternalLeaveNotice.deadline, input.currentDate),
				notExists(
					database
						.select({ id: vacationLeaveNoticeExpiry.id })
						.from(vacationLeaveNoticeExpiry)
						.where(
							and(
								eq(vacationLeaveNoticeExpiry.noticeSource, "external"),
								eq(vacationLeaveNoticeExpiry.noticeId, vacationExternalLeaveNotice.id),
							),
						),
				),
			),
		);
	return due.map((row) => ({
		employeeId: row.employeeId,
		year: instantFromDate(row.deadline).toZonedDateTimeISO(input.timezone).year,
	}));
}
