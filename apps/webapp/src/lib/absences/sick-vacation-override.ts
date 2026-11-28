import { and, eq, or } from "drizzle-orm";
import type { db } from "@/db";
import { absenceEntry, approvalRequest, timeRecord, timeRecordAbsence } from "@/db/schema";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import {
	comparePlainDates,
	dateFromInstant,
	parsePlainDate,
	systemClock,
} from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { returnReleasedLeaveToReview, snapshotLeaveHeldPastDeadline } from "./leave-review";
import type { DayPeriod } from "./types";

/** The rejection reason of a vacation request a sick absence overrode: the system's, not an approver's. */
export const SICK_OVERRIDE_REJECTION_REASON = "Overridden by sick absence";

export type VacationSegment = { startDate: string; endDate: string };
export type AbsenceStatus = "pending" | "approved" | "rejected";
export type VacationOverrideSummary = {
	updatedAbsenceIds: string[];
	createdAbsenceIds: string[];
	deletedAbsenceIds: string[];
	/** The deleted (rejected) ones that were approved, so their deputies are told (#1013). */
	overriddenApprovedAbsenceIds?: string[];
};

type AbsenceTransaction = Pick<
	Parameters<Parameters<typeof db.transaction>[0]>[0],
	"delete" | "insert" | "query" | "update"
>;

type CanonicalAbsenceRangeInput = {
	organizationId: string;
	canonicalRecordId: string | null;
	startDate: string;
	startPeriod: DayPeriod;
	endDate: string;
	endPeriod: DayPeriod;
	updatedBy: string;
};

function isoDatePlusDays(date: string, days: number): string {
	return parsePlainDate(date).add({ days }).toString();
}

function isoDateRangesOverlap(start1: string, end1: string, start2: string, end2: string): boolean {
	return (
		comparePlainDates(parsePlainDate(start1), parsePlainDate(end2)) <= 0 &&
		comparePlainDates(parsePlainDate(start2), parsePlainDate(end1)) <= 0
	);
}

function mapAbsenceRangeToCanonicalTimestamps(input: {
	startDate: string;
	endDate: string;
	startPeriod: DayPeriod;
	endPeriod: DayPeriod;
}): { startAt: Date; endAt: Date } {
	const startOfStartDate = parsePlainDate(input.startDate).toZonedDateTime("UTC").toInstant();
	const endOfEndDate = parsePlainDate(input.endDate)
		.add({ days: 1 })
		.toZonedDateTime("UTC")
		.toInstant()
		.subtract({ milliseconds: 1 });

	const startAt =
		input.startPeriod === "pm" ? startOfStartDate.add({ hours: 12 }) : startOfStartDate;
	const endAt = input.endPeriod === "am" ? endOfEndDate.subtract({ hours: 12 }) : endOfEndDate;

	return { startAt: dateFromInstant(startAt), endAt: dateFromInstant(endAt) };
}

async function updateCanonicalAbsenceRangeInTransaction(
	tx: AbsenceTransaction,
	input: CanonicalAbsenceRangeInput,
): Promise<void> {
	if (!input.canonicalRecordId) return;

	const { startAt, endAt } = mapAbsenceRangeToCanonicalTimestamps(input);

	await tx
		.update(timeRecord)
		.set({
			startAt,
			endAt,
			durationMinutes: Math.max(0, Math.floor((endAt.getTime() - startAt.getTime()) / 60000)),
			updatedAt: currentTimestamp(),
			updatedBy: input.updatedBy,
		})
		.where(
			and(
				eq(timeRecord.id, input.canonicalRecordId),
				eq(timeRecord.organizationId, input.organizationId),
				eq(timeRecord.recordKind, "absence"),
			),
		);

	await tx
		.update(timeRecordAbsence)
		.set({ startPeriod: input.startPeriod, endPeriod: input.endPeriod })
		.where(
			and(
				eq(timeRecordAbsence.recordId, input.canonicalRecordId),
				eq(timeRecordAbsence.organizationId, input.organizationId),
				eq(timeRecordAbsence.recordKind, "absence"),
			),
		);
}

async function rejectCanonicalAbsenceInTransaction(
	tx: AbsenceTransaction,
	input: {
		organizationId: string;
		canonicalRecordId: string | null;
		updatedBy: string;
	},
): Promise<void> {
	if (!input.canonicalRecordId) return;

	await tx
		.update(timeRecord)
		.set({
			approvalState: "rejected",
			updatedAt: currentTimestamp(),
			updatedBy: input.updatedBy,
		})
		.where(
			and(
				eq(timeRecord.id, input.canonicalRecordId),
				eq(timeRecord.organizationId, input.organizationId),
				eq(timeRecord.recordKind, "absence"),
			),
		);

	await tx
		.update(timeRecordAbsence)
		.set({ countsAgainstVacation: false })
		.where(
			and(
				eq(timeRecordAbsence.recordId, input.canonicalRecordId),
				eq(timeRecordAbsence.organizationId, input.organizationId),
				eq(timeRecordAbsence.recordKind, "absence"),
			),
		);
}

async function createCanonicalAbsenceInTransaction(
	tx: AbsenceTransaction,
	input: {
		organizationId: string;
		employeeId: string;
		absenceCategoryId: string;
		startDate: string;
		startPeriod: DayPeriod;
		endDate: string;
		endPeriod: DayPeriod;
		countsAgainstVacation: boolean;
		requiresApproval: boolean;
		approvalState?: "pending" | "approved";
		createdBy: string;
	},
): Promise<string> {
	const { startAt, endAt } = mapAbsenceRangeToCanonicalTimestamps(input);
	const [record] = await tx
		.insert(timeRecord)
		.values({
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			recordKind: "absence",
			startAt,
			endAt,
			durationMinutes: Math.max(0, Math.floor((endAt.getTime() - startAt.getTime()) / 60000)),
			approvalState: input.approvalState ?? (input.requiresApproval ? "pending" : "approved"),
			origin: "manual",
			createdBy: input.createdBy,
			updatedBy: input.createdBy,
		})
		.returning({ id: timeRecord.id });

	await tx.insert(timeRecordAbsence).values({
		recordId: record.id,
		organizationId: input.organizationId,
		recordKind: "absence",
		absenceCategoryId: input.absenceCategoryId,
		startPeriod: input.startPeriod,
		endPeriod: input.endPeriod,
		countsAgainstVacation: input.countsAgainstVacation,
	});

	return record.id;
}

export function splitVacationAroundSickRange(input: {
	vacationStartDate: string;
	vacationEndDate: string;
	sickStartDate: string;
	sickEndDate: string;
}): VacationSegment[] {
	if (input.sickEndDate < input.vacationStartDate || input.sickStartDate > input.vacationEndDate) {
		return [{ startDate: input.vacationStartDate, endDate: input.vacationEndDate }];
	}

	const segments: VacationSegment[] = [];

	if (input.vacationStartDate < input.sickStartDate) {
		segments.push({
			startDate: input.vacationStartDate,
			endDate: isoDatePlusDays(input.sickStartDate, -1),
		});
	}

	if (input.vacationEndDate > input.sickEndDate) {
		segments.push({
			startDate: isoDatePlusDays(input.sickEndDate, 1),
			endDate: input.vacationEndDate,
		});
	}

	return segments.filter((segment) => segment.startDate <= segment.endDate);
}

export function getBlockingOverlapMessage(input: {
	newCategoryType: string;
	newStartPeriod: DayPeriod;
	newEndPeriod: DayPeriod;
	existingStartPeriod: DayPeriod;
	existingEndPeriod: DayPeriod;
	existingStatus: AbsenceStatus;
	existingCountsAgainstVacation: boolean;
	incomingRequiresApproval?: boolean;
	hasManagerApprovalWorkflow?: boolean;
}): string | null {
	const isEligibleSickVacationOverride =
		input.newCategoryType === "sick" &&
		input.newStartPeriod === "full_day" &&
		input.newEndPeriod === "full_day" &&
		input.existingStartPeriod === "full_day" &&
		input.existingEndPeriod === "full_day" &&
		input.existingCountsAgainstVacation;

	if (isEligibleSickVacationOverride) return null;

	return input.existingStatus === "pending"
		? "Absence request overlaps with an existing pending request"
		: "Absence request overlaps with an existing approved absence";
}

export async function adjustVacationAbsencesForSickness(input: {
	/**
	 * The caller's database or transaction: the overrides and the review of released days commit
	 * together. Typed by the writes it makes here for the approval write-boundary analyzer.
	 */
	tx: AbsenceTransaction;
	organizationId: string;
	employeeId: string;
	sickStartDate: string;
	sickEndDate: string;
	updatedBy: string;
}): Promise<VacationOverrideSummary> {
	const overlappingVacations = await input.tx.query.absenceEntry.findMany({
		where: and(
			eq(absenceEntry.employeeId, input.employeeId),
			eq(absenceEntry.organizationId, input.organizationId),
			or(eq(absenceEntry.status, "pending"), eq(absenceEntry.status, "approved")),
		),
		with: { category: true },
	});
	// Sickness releases vacation days like a cancellation: days a timely request held beyond a
	// passed deadline return to HR review instead of lapsing silently (#2081).
	const released = overlappingVacations.filter(
		(vacation) =>
			(vacation.status === "pending" || vacation.status === "approved") &&
			vacation.category.countsAgainstVacation &&
			vacation.startPeriod === "full_day" &&
			vacation.endPeriod === "full_day" &&
			isoDateRangesOverlap(
				input.sickStartDate,
				input.sickEndDate,
				vacation.startDate,
				vacation.endDate,
			),
	);
	// Every caller passes its full database or transaction (`AbsenceDaysDatabase`).
	const reviewDatabase = input.tx as AbsenceDaysDatabase;
	const heldBeforeSickness = released.length
		? await snapshotLeaveHeldPastDeadline(reviewDatabase, {
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				dates: released,
				at: systemClock.nowInstant(),
			})
		: null;

	const adjustVacation = async (
		vacation: (typeof overlappingVacations)[number],
	): Promise<VacationOverrideSummary> => {
		const summary: VacationOverrideSummary = {
			updatedAbsenceIds: [],
			createdAbsenceIds: [],
			deletedAbsenceIds: [],
		};

		if (vacation.status !== "pending" && vacation.status !== "approved") return summary;
		if (!vacation.category.countsAgainstVacation) return summary;
		if (vacation.startPeriod !== "full_day" || vacation.endPeriod !== "full_day") return summary;
		if (
			!isoDateRangesOverlap(
				input.sickStartDate,
				input.sickEndDate,
				vacation.startDate,
				vacation.endDate,
			)
		) {
			return summary;
		}

		const segments = splitVacationAroundSickRange({
			vacationStartDate: vacation.startDate,
			vacationEndDate: vacation.endDate,
			sickStartDate: input.sickStartDate,
			sickEndDate: input.sickEndDate,
		});

		if (segments.length === 0) {
			if (vacation.status === "pending") {
				await input.tx
					.update(approvalRequest)
					.set({
						status: "rejected",
						approvedAt: currentTimestamp(),
						rejectionReason: SICK_OVERRIDE_REJECTION_REASON,
					})
					.where(
						and(
							eq(approvalRequest.entityType, "absence_entry"),
							eq(approvalRequest.entityId, vacation.id),
							eq(approvalRequest.organizationId, input.organizationId),
							eq(approvalRequest.status, "pending"),
						),
					);
			}
			await input.tx
				.update(absenceEntry)
				.set({
					status: "rejected",
					rejectionReason: SICK_OVERRIDE_REJECTION_REASON,
				})
				.where(
					and(
						eq(absenceEntry.id, vacation.id),
						eq(absenceEntry.organizationId, input.organizationId),
					),
				);
			await rejectCanonicalAbsenceInTransaction(input.tx, {
				organizationId: input.organizationId,
				canonicalRecordId: vacation.canonicalRecordId,
				updatedBy: input.updatedBy,
			});
			summary.deletedAbsenceIds.push(vacation.id);
			if (vacation.status === "approved") {
				summary.overriddenApprovedAbsenceIds = [vacation.id];
			}
			return summary;
		}

		const [firstSegment, secondSegment] = segments;
		await input.tx
			.update(absenceEntry)
			.set({
				startDate: firstSegment.startDate,
				startPeriod: "full_day",
				endDate: firstSegment.endDate,
				endPeriod: "full_day",
			})
			.where(
				and(
					eq(absenceEntry.id, vacation.id),
					eq(absenceEntry.organizationId, input.organizationId),
				),
			);
		await updateCanonicalAbsenceRangeInTransaction(input.tx, {
			organizationId: input.organizationId,
			canonicalRecordId: vacation.canonicalRecordId,
			startDate: firstSegment.startDate,
			startPeriod: "full_day",
			endDate: firstSegment.endDate,
			endPeriod: "full_day",
			updatedBy: input.updatedBy,
		});
		summary.updatedAbsenceIds.push(vacation.id);

		if (secondSegment) {
			const canonicalRecordId = await createCanonicalAbsenceInTransaction(input.tx, {
				organizationId: input.organizationId,
				employeeId: vacation.employeeId,
				absenceCategoryId: vacation.categoryId,
				startDate: secondSegment.startDate,
				startPeriod: "full_day",
				endDate: secondSegment.endDate,
				endPeriod: "full_day",
				countsAgainstVacation: vacation.category.countsAgainstVacation,
				requiresApproval: vacation.category.requiresApproval,
				approvalState: vacation.status,
				createdBy: input.updatedBy,
			});
			const [created] = await input.tx
				.insert(absenceEntry)
				.values({
					employeeId: vacation.employeeId,
					organizationId: input.organizationId,
					categoryId: vacation.categoryId,
					startDate: secondSegment.startDate,
					startPeriod: "full_day",
					endDate: secondSegment.endDate,
					endPeriod: "full_day",
					status: vacation.status,
					notes: vacation.notes,
					// The deputy covers the split-off part too (#1013).
					deputyEmployeeId: vacation.deputyEmployeeId,
					deputyAssignedAt: vacation.deputyAssignedAt,
					approvedBy: vacation.approvedBy,
					approvedAt: vacation.approvedAt,
					// The split-off part keeps the request's submission time, so a request made by a
					// deadline still protects its days (#2081).
					createdAt: vacation.createdAt,
					requestSubmittedAt: vacation.requestSubmittedAt,
					canonicalRecordId,
				})
				.returning({ id: absenceEntry.id });
			summary.createdAbsenceIds.push(created.id);

			if (vacation.status === "pending") {
				const existingApproval = await input.tx.query.approvalRequest.findFirst({
					where: and(
						eq(approvalRequest.organizationId, input.organizationId),
						eq(approvalRequest.entityType, "absence_entry"),
						eq(approvalRequest.entityId, vacation.id),
					),
				});

				if (existingApproval) {
					await input.tx.insert(approvalRequest).values({
						organizationId: input.organizationId,
						entityType: existingApproval.entityType,
						entityId: created.id,
						canonicalRecordId,
						requestedBy: existingApproval.requestedBy,
						approverId: existingApproval.approverId,
						status: existingApproval.status,
						reason: existingApproval.reason,
						notes: existingApproval.notes,
						approvedAt: existingApproval.approvedAt,
						rejectionReason: existingApproval.rejectionReason,
					});
				}
			}
		}

		return summary;
	};

	// One after another: `input.tx` is one connection, and pg@9 refuses a query while another is executing.
	const summaries: VacationOverrideSummary[] = [];
	for (const vacation of overlappingVacations) {
		summaries.push(await adjustVacation(vacation));
	}
	await returnReleasedLeaveToReview(reviewDatabase, heldBeforeSickness, {
		reason: "cancelled_after_deadline",
		absenceId: released.length === 1 ? released[0].id : null,
		returnedBy: input.updatedBy,
	});

	return summaries.reduce<VacationOverrideSummary>(
		(summary, vacationSummary) => ({
			updatedAbsenceIds: [...summary.updatedAbsenceIds, ...vacationSummary.updatedAbsenceIds],
			createdAbsenceIds: [...summary.createdAbsenceIds, ...vacationSummary.createdAbsenceIds],
			deletedAbsenceIds: [...summary.deletedAbsenceIds, ...vacationSummary.deletedAbsenceIds],
			overriddenApprovedAbsenceIds: [
				...(summary.overriddenApprovedAbsenceIds ?? []),
				...(vacationSummary.overriddenApprovedAbsenceIds ?? []),
			],
		}),
		{ updatedAbsenceIds: [], createdAbsenceIds: [], deletedAbsenceIds: [] },
	);
}
