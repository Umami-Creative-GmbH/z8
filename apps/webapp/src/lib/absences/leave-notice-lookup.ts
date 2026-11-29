import "server-only";
import { and, eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import {
	type LeaveNoticeSource,
	vacationExternalLeaveNotice,
	vacationZ8LeaveNotice,
} from "@/db/schema";
import { dateFromInstant, instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { LeaveNoticeRefused } from "./leave-notice-refusal";

/** The last valid instant of an organization-local calendar date. */
export function endOfLocalDate(date: Temporal.PlainDate, timezone: string): Date {
	return dateFromInstant(
		date.add({ days: 1 }).toZonedDateTime(timezone).toInstant().subtract({ milliseconds: 1 }),
	);
}

/**
 * Whether a notice's deadline can date anything (ADR 0010): only a deadline after the leave year
 * does, since the leave year's own days lapse through a notice only once carried into the year
 * holding the deadline.
 */
export function deadlineAfterLeaveYear(leaveYear: number, deadline: Temporal.PlainDate): boolean {
	return deadline.year > leaveYear;
}

export function refuseUnlessDeadlineAfterLeaveYear(
	leaveYear: number,
	deadline: Temporal.PlainDate,
): void {
	if (!deadlineAfterLeaveYear(leaveYear, deadline))
		throw new LeaveNoticeRefused(
			"deadline_in_leave_year",
			"Choose a deadline after the leave year: the year's own days lapse only once carried into the year of the deadline.",
		);
}

/** A delivered leave notice of either source, as the records that build on it need it. */
export interface DeliveredLeaveNotice {
	source: LeaveNoticeSource;
	id: string;
	employeeId: string;
	leaveYear: number;
	/** Last valid instant of the notice's deadline. */
	deadline: Date;
	timezone: string;
	/** Organization-local deadline date. */
	deadlineDate: Temporal.PlainDate;
	/** Organization-local delivery date. */
	deliveredOn: Temporal.PlainDate;
}

/**
 * The delivered leave notice of the organization that `noticeId` names: an external notice, or a
 * Z8 notice whose delivery is confirmed. Refuses another organization's notice as not found and a
 * Z8 notice in any other delivery state with `undeliveredMessage`.
 */
export async function loadDeliveredLeaveNotice(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; noticeId: string; undeliveredMessage: string },
): Promise<DeliveredLeaveNotice> {
	const [external] = await database
		.select({
			id: vacationExternalLeaveNotice.id,
			employeeId: vacationExternalLeaveNotice.employeeId,
			leaveYear: vacationExternalLeaveNotice.leaveYear,
			deadline: vacationExternalLeaveNotice.deadline,
			timezone: vacationExternalLeaveNotice.timezone,
			deliveredOn: vacationExternalLeaveNotice.deliveredOn,
		})
		.from(vacationExternalLeaveNotice)
		.where(
			and(
				eq(vacationExternalLeaveNotice.id, input.noticeId),
				eq(vacationExternalLeaveNotice.organizationId, input.organizationId),
			),
		);
	if (external)
		return {
			source: "external",
			...external,
			deadlineDate: plainDateAt(instantFromDate(external.deadline), external.timezone),
			deliveredOn: Temporal.PlainDate.from(external.deliveredOn),
		};
	const [z8] = await database
		.select({
			id: vacationZ8LeaveNotice.id,
			employeeId: vacationZ8LeaveNotice.employeeId,
			leaveYear: vacationZ8LeaveNotice.leaveYear,
			deadline: vacationZ8LeaveNotice.deadline,
			timezone: vacationZ8LeaveNotice.timezone,
			deliveryState: vacationZ8LeaveNotice.deliveryState,
			deliveredAt: vacationZ8LeaveNotice.deliveredAt,
		})
		.from(vacationZ8LeaveNotice)
		.where(
			and(
				eq(vacationZ8LeaveNotice.id, input.noticeId),
				eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
			),
		);
	if (!z8) throw new LeaveNoticeRefused("notice_not_found", "Leave notice not found.");
	// Only a delivered notice gave the employee a deadline.
	if (z8.deliveryState !== "delivered" || !z8.deliveredAt)
		throw new LeaveNoticeRefused("notice_not_delivered", input.undeliveredMessage);
	return {
		source: "z8",
		id: z8.id,
		employeeId: z8.employeeId,
		leaveYear: z8.leaveYear,
		deadline: z8.deadline,
		timezone: z8.timezone,
		deadlineDate: plainDateAt(instantFromDate(z8.deadline), z8.timezone),
		deliveredOn: plainDateAt(instantFromDate(z8.deliveredAt), z8.timezone),
	};
}
