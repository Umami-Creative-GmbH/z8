"use server";
import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dateFromInstant, systemClock } from "@/lib/datetime/temporal-core";
import { plainDateInput, revalidateLeaveRecordViews } from "./leave-record-views";
import { LeaveNoticeRefused } from "@/lib/absences/leave-notice-refusal";
import {
	acknowledgeLeaveNotice as acknowledgeLeaveNoticeInStore,
	discardZ8LeaveNotice as discardZ8LeaveNoticeInStore,
	loadOwnLeaveNotices,
	prepareZ8LeaveNotice as prepareZ8LeaveNoticeInStore,
	sendZ8LeaveNotice as sendZ8LeaveNoticeInStore,
} from "@/lib/absences/z8-leave-notice-store";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { findManagedEmployee } from "./managed-employee";

const prepareSchema = z.object({
	employeeId: z.string().uuid(),
	leaveYear: z.number().int().min(2000).max(2100),
	deadline: plainDateInput,
	deadlineBasis: z.string().max(2000),
	/** The deadline correction this notice gives as the corrected notice (#2086). */
	correctionId: z.string().uuid().nullable().optional(),
});

const noticeSchema = z.object({ noticeId: z.string().uuid() });

/**
 * Z8 prepares an employee's leave notice for one leave year of the active organization (#2083):
 * the outstanding days, the deadline HR confirms and the basis HR records for it, written in the
 * employee's language. Org admin, like the other leave notice decisions. Nothing is sent yet.
 */
export const prepareZ8LeaveNotice = organizationAction(
	{ name: "vacation.prepareZ8LeaveNotice", requires: "orgAdmin", schema: prepareSchema },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			yield* findManagedEmployee(
				actor,
				organizationId,
				input.employeeId,
				"vacation_leave_notice",
				"create",
			);
			const prepared = yield* storeStep(
				"vacation.prepareZ8LeaveNotice",
				async (db) =>
					prepareZ8LeaveNoticeInStore(db, {
						organizationId,
						...input,
						timezone: await loadOrganizationTimezone(db, organizationId),
						preparedBy: actor.userId,
						preparedAt: dateFromInstant(systemClock.nowInstant()),
					}),
				{ refusal: LeaveNoticeRefused },
			);
			revalidateLeaveRecordViews();
			return prepared;
		}),
);

/**
 * HR sends a prepared Z8 leave notice of the active organization when they choose (#2083). It is
 * sent at most once; only a confirmed delivery establishes the notice.
 */
export const sendZ8LeaveNotice = organizationAction(
	{ name: "vacation.sendZ8LeaveNotice", requires: "orgAdmin", schema: noticeSchema },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const sent = yield* storeStep(
				"vacation.sendZ8LeaveNotice",
				(db) =>
					sendZ8LeaveNoticeInStore(db, {
						organizationId,
						noticeId: input.noticeId,
						sentBy: actor.userId,
					}),
				{ refusal: LeaveNoticeRefused },
			);
			revalidateLeaveRecordViews();
			return sent;
		}),
);

/** HR discards a prepared Z8 leave notice of the active organization without sending it. */
export const discardZ8LeaveNotice = organizationAction(
	{ name: "vacation.discardZ8LeaveNotice", requires: "orgAdmin", schema: noticeSchema },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const discarded = yield* storeStep(
				"vacation.discardZ8LeaveNotice",
				(db) =>
					discardZ8LeaveNoticeInStore(db, {
						organizationId,
						noticeId: input.noticeId,
						discardedBy: actor.userId,
						discardedAt: dateFromInstant(systemClock.nowInstant()),
					}),
				{ refusal: LeaveNoticeRefused },
			);
			revalidateLeaveRecordViews();
			return discarded;
		}),
);

/** The signed-in employee's own delivered Z8 leave notices in the active organization. */
export const getMyLeaveNotices = organizationAction(
	{ name: "vacation.myLeaveNotices", requires: "member", schema: noInput },
	({ actor, organizationId }) =>
		Effect.gen(function* () {
			const employeeId = actor.employee?.id;
			if (!employeeId) return [];
			return yield* storeStep("vacation.myLeaveNotices", (db) =>
				loadOwnLeaveNotices(db, { organizationId, employeeId }),
			);
		}),
);

/**
 * The signed-in employee acknowledges their own delivered Z8 leave notice (#2083). Optional:
 * delivery establishes the notice, the acknowledgement does not.
 */
export const acknowledgeLeaveNotice = organizationAction(
	{ name: "vacation.acknowledgeLeaveNotice", requires: "member", schema: noticeSchema },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const employeeId = actor.employee?.id;
			const acknowledged = yield* storeStep(
				"vacation.acknowledgeLeaveNotice",
				async (db) => {
					if (!employeeId)
						throw new LeaveNoticeRefused("notice_not_found", "Leave notice not found.");
					return acknowledgeLeaveNoticeInStore(db, {
						organizationId,
						employeeId,
						noticeId: input.noticeId,
						acknowledgedAt: dateFromInstant(systemClock.nowInstant()),
					});
				},
				{ refusal: LeaveNoticeRefused },
			);
			revalidatePath("/[locale]/(app)/absences", "page");
			return acknowledged;
		}),
);
