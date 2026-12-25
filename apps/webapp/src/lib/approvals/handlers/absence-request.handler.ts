/**
 * Absence Request Approval Handler
 *
 * Implements ApprovalTypeHandler for absence (time-off) requests.
 * Integrates with existing absence approval logic.
 */

import { IconCalendarOff } from "@tabler/icons-react";
import { and, count, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { DateTime } from "luxon";
import { absenceEntry, approvalRequest } from "@/db/schema";
import {
	getAbsenceDays,
	getAbsenceDaysByAbsenceId,
} from "@/lib/absences/absence-days-resolver";
import { formatDateRange } from "@/lib/absences/date-utils";
import type { AbsenceDeputyView } from "@/lib/absences/deputy";
import { loadAbsenceDeputyViews } from "@/lib/absences/deputy-store";
import type { SickDetail } from "@/lib/absences/types";
import { type AnyAppError, NotFoundError } from "@/lib/effect/errors";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { calculateSLADeadline } from "../domain/sla-calculator";
import type {
	ApprovalDetail,
	ApprovalQueryParams,
	ApprovalTimelineEvent,
	ApprovalTypeHandler,
} from "../domain/types";
import {
	buildBaseConditions,
	buildSLAInfo,
	fetchApprovals,
} from "./base-handler";

// Type for absence entity with relations
interface AbsenceWithRelations {
	id: string;
	startDate: string;
	startPeriod: "full_day" | "am" | "pm";
	endDate: string;
	endPeriod: "full_day" | "am" | "pm";
	notes: string | null;
	sickDetail: SickDetail | null;
	deputyEmployeeId?: string | null;
	/** Set on the detail only (#1011). */
	deputy?: AbsenceDeputyView | null;
	status: "pending" | "approved" | "rejected";
	createdAt: Date;
	/** The absence's absence days for the employee (Absences ADR 0001). */
	absenceDays: number;
	employee: {
		id: string;
		userId: string;
		teamId: string | null;
		organizationId: string;
		user: {
			id: string;
			name: string;
			email: string;
			image: string | null;
		};
	};
	category: {
		id: string;
		name: string;
		type: string;
		color: string | null;
	};
}

export function redactNonSickAbsenceSickDetail<T extends AbsenceWithRelations>(
	absence: T,
): T {
	return {
		...absence,
		sickDetail: absence.category.type === "sick" ? absence.sickDetail : null,
	};
}

/**
 * Absence Request Approval Handler
 */
export const AbsenceRequestHandler: ApprovalTypeHandler<AbsenceWithRelations> =
	{
		type: "absence_entry",
		displayName: "Absence Request",
		icon: IconCalendarOff,
		supportsBulkApprove: true,

		getApprovals: (params: ApprovalQueryParams) =>
			fetchApprovals({
				entityType: "absence_entry",
				params,
				fetchEntitiesByIds: (entityIds) =>
					Effect.gen(function* () {
						const dbService = yield* DatabaseService;

						const absences = yield* dbService.query(
							"batchGetAbsences",
							async () => {
								return await dbService.db.query.absenceEntry.findMany({
									where: and(
										inArray(absenceEntry.id, entityIds),
										eq(absenceEntry.organizationId, params.organizationId),
									),
									with: {
										category: true,
										employee: { with: { user: true } },
									},
								});
							},
						);

						const absenceDays = yield* dbService.query(
							"batchGetAbsenceDays",
							() =>
								getAbsenceDaysByAbsenceId(dbService.db, {
									organizationId: params.organizationId,
									absences,
								}),
						);

						const map = new Map<string, AbsenceWithRelations>();
						for (const absence of absences) {
							map.set(
								absence.id,
								redactNonSickAbsenceSickDetail({
									...absence,
									absenceDays: absenceDays.get(absence.id) ?? 0,
								} as AbsenceWithRelations),
							);
						}
						return map;
					}),
				filterEntity: (entity, params) => {
					if (entity.status !== (params.status ?? "pending")) {
						return false;
					}

					// Apply team filter
					if (params.teamId && entity.employee.teamId !== params.teamId) {
						return false;
					}

					// Apply search filter
					if (params.search) {
						const searchLower = params.search.toLowerCase();
						const nameMatch = entity.employee.user.name
							.toLowerCase()
							.includes(searchLower);
						const emailMatch = entity.employee.user.email
							.toLowerCase()
							.includes(searchLower);
						if (!nameMatch && !emailMatch) return false;
					}

					return true;
				},
				transformToItem: (request, entity) => {
					const priority = AbsenceRequestHandler.calculatePriority(
						entity,
						request.createdAt,
					);
					const slaDeadline = AbsenceRequestHandler.calculateSLADeadline(
						entity,
						request.createdAt,
					);

					return {
						id: request.id,
						approvalType: "absence_entry",
						entityId: request.entityId,
						typeName: "Absence Request",
						requester: {
							id: entity.employee.id,
							userId: entity.employee.userId,
							name: entity.employee.user.name,
							email: entity.employee.user.email,
							image: entity.employee.user.image,
							teamId: entity.employee.teamId,
						},
						approverId: request.approverId,
						organizationId: request.organizationId,
						status: request.status,
						createdAt: request.createdAt,
						resolvedAt: request.approvedAt,
						priority,
						sla: buildSLAInfo(slaDeadline),
						display: AbsenceRequestHandler.getDisplayMetadata(entity),
					};
				},
			}),

		getCount: (approverId, organizationId, visibility) =>
			Effect.gen(function* () {
				const dbService = yield* DatabaseService;
				const conditions = buildBaseConditions("absence_entry", {
					approverId,
					organizationId,
					status: "pending",
					limit: 1,
					...visibility,
				});

				const result = yield* dbService.query(
					"getabsence_entryCount",
					async () => {
						return await dbService.db
							.select({ count: count() })
							.from(approvalRequest)
							.innerJoin(
								absenceEntry,
								and(
									eq(absenceEntry.id, approvalRequest.entityId),
									eq(absenceEntry.organizationId, organizationId),
								),
							)
							.where(and(...conditions, eq(absenceEntry.status, "pending")));
					},
				);

				return result[0]?.count ?? 0;
			}),

		getDetail: (entityId, organizationId) =>
			Effect.gen(function* () {
				if (!organizationId) {
					return yield* Effect.fail(
						new NotFoundError({
							message: "Absence not found in this organization",
							entityType: "absence_entry",
							entityId,
						}),
					);
				}
				const dbService = yield* DatabaseService;

				// Fetch absence with full details
				const absenceRow = yield* dbService
					.query("getAbsenceDetail", async () => {
						return await dbService.db.query.absenceEntry.findFirst({
							where: and(
								eq(absenceEntry.id, entityId),
								eq(absenceEntry.organizationId, organizationId),
							),
							with: {
								category: true,
								employee: { with: { user: true } },
							},
						});
					})
					.pipe(
						Effect.flatMap((a) =>
							a
								? Effect.succeed(a)
								: Effect.fail(
										new NotFoundError({
											message: "Absence not found",
											entityType: "absence_entry",
											entityId,
										}),
									),
						),
					);

				if (absenceRow.employee.organizationId !== organizationId) {
					return yield* Effect.fail(
						new NotFoundError({
							message: "Absence not found in this organization",
							entityType: "absence_entry",
							entityId,
						}),
					);
				}
				const absenceDays = yield* dbService.query("getAbsenceDetailDays", () =>
					getAbsenceDays(dbService.db, {
						organizationId,
						employeeId: absenceRow.employeeId,
						absence: absenceRow,
					}),
				);
				const absence = { ...absenceRow, absenceDays } as AbsenceWithRelations;

				// Fetch approval request
				const request = yield* dbService
					.query("getApprovalRequest", async () => {
						return await dbService.db.query.approvalRequest.findFirst({
							where: and(
								eq(approvalRequest.organizationId, organizationId),
								eq(approvalRequest.entityType, "absence_entry"),
								eq(approvalRequest.entityId, entityId),
							),
							with: {
								approver: { with: { user: true } },
							},
						});
					})
					.pipe(
						Effect.flatMap((r) =>
							r
								? Effect.succeed(r)
								: Effect.fail(
										new NotFoundError({
											message: "Approval request not found",
											entityType: "approval_request",
										}),
									),
						),
					);

				const priority = AbsenceRequestHandler.calculatePriority(
					absence,
					request.createdAt,
				);
				const slaDeadline = AbsenceRequestHandler.calculateSLADeadline(
					absence,
					request.createdAt,
				);
				// Who covers, so the approver can reject when the cover does not work (#1011).
				const deputyEmployeeId = absence.deputyEmployeeId;
				const deputy = deputyEmployeeId
					? ((yield* dbService.query("approvals.getAbsenceDeputy", () =>
							loadAbsenceDeputyViews(dbService.db, {
								organizationId,
								deputyEmployeeIds: [deputyEmployeeId],
							}),
						)).get(deputyEmployeeId) ?? null)
					: null;

				// Build timeline
				const timeline: ApprovalTimelineEvent[] = [
					{
						id: `${request.id}-created`,
						type: "created",
						performedBy: {
							name: absence.employee.user.name,
							image: absence.employee.user.image,
						},
						timestamp: request.createdAt,
						message: `${absence.employee.user.name} requested ${absence.category.name}`,
					},
				];

				if (request.status === "approved" && request.approvedAt) {
					timeline.push({
						id: `${request.id}-approved`,
						type: "approved",
						performedBy: request.approver
							? {
									name: request.approver.user.name,
									image: request.approver.user.image,
								}
							: null,
						timestamp: request.approvedAt,
						message: "Request approved",
					});
				}

				if (request.status === "rejected" && request.approvedAt) {
					timeline.push({
						id: `${request.id}-rejected`,
						type: "rejected",
						performedBy: request.approver
							? {
									name: request.approver.user.name,
									image: request.approver.user.image,
								}
							: null,
						timestamp: request.approvedAt,
						message: request.rejectionReason
							? `Request rejected: ${request.rejectionReason}`
							: "Request rejected",
					});
				}

				return {
					approval: {
						id: request.id,
						approvalType: "absence_entry",
						entityId: absence.id,
						typeName: "Absence Request",
						requester: {
							id: absence.employee.id,
							userId: absence.employee.userId,
							name: absence.employee.user.name,
							email: absence.employee.user.email,
							image: absence.employee.user.image,
							teamId: absence.employee.teamId,
						},
						approverId: request.approverId,
						organizationId: absence.employee.organizationId,
						status: request.status,
						createdAt: request.createdAt,
						resolvedAt: request.approvedAt,
						priority,
						sla: buildSLAInfo(slaDeadline),
						display: AbsenceRequestHandler.getDisplayMetadata(absence),
					},
					entity: { ...redactNonSickAbsenceSickDetail(absence), deputy },
					timeline,
				} as ApprovalDetail<AbsenceWithRelations>;
			}),

		approve: (entityId, _approverId, options) =>
			Effect.gen(function* () {
				const { executeAuthenticatedAbsenceDecision } = yield* Effect.promise(
					async () => import("@/lib/approvals/server/absence-approvals"),
				);
				yield* Effect.tryPromise({
					try: () =>
						executeAuthenticatedAbsenceDecision(
							entityId,
							"approve",
							undefined,
							options,
						),
					catch: (error) => error as AnyAppError,
				});
			}),

		reject: (entityId, _approverId, reason, options) =>
			Effect.gen(function* () {
				const { executeAuthenticatedAbsenceDecision } = yield* Effect.promise(
					async () => import("@/lib/approvals/server/absence-approvals"),
				);
				yield* Effect.tryPromise({
					try: () =>
						executeAuthenticatedAbsenceDecision(
							entityId,
							"reject",
							reason,
							options,
						),
					catch: (error) => error as AnyAppError,
				});
			}),

		calculatePriority: (entity, createdAt) => {
			// Priority based on:
			// 1. How soon the absence starts (urgent if <24h, high if <3 days)
			// 2. Age of the request (older = higher priority)
			// 3. Category type (sick leave often needs faster response)

			const now = DateTime.now();
			const startDate = DateTime.fromISO(entity.startDate);
			const requestAge = now.diff(
				DateTime.fromJSDate(createdAt),
				"hours",
			).hours;
			const hoursUntilStart = startDate.diff(now, "hours").hours;

			// Very soon = urgent
			if (hoursUntilStart < 24) return "urgent";

			// Starting within 3 days = high
			if (hoursUntilStart < 72) return "high";

			// Old requests get bumped up
			if (requestAge > 48) return "high";
			if (requestAge > 24) return "normal";

			// Starting within a week = normal
			if (hoursUntilStart < 168) return "normal";

			// Everything else = low
			return "low";
		},

		calculateSLADeadline: (entity, createdAt) => {
			const priority = AbsenceRequestHandler.calculatePriority(
				entity,
				createdAt,
			);
			return calculateSLADeadline("absence_entry", priority, createdAt);
		},

		getDisplayMetadata: (entity) => {
			const days = entity.absenceDays;
			const daysText = days === 1 ? "1 day" : `${days} days`;
			// English like the fallback text around it; `localized` follows the viewer's language.
			const dateRange = formatDateRange(entity.startDate, entity.endDate, "en");
			// Calendar days as entered; the viewer's locale formats them (#1978).
			const range = {
				kind: "plain_date_range" as const,
				start: entity.startDate,
				end: entity.endDate,
			};

			return {
				title: entity.category.name,
				subtitle: dateRange,
				summary: `${daysText} off - ${dateRange}`,
				localized: {
					title: {
						key: "approvals:approvals.canonicalAbsenceCategory",
						fallback: "{category}",
						params: { category: entity.category.name },
					},
					subtitle: {
						key: "approvals:approvals.canonicalAbsenceRange",
						fallback: "{range}",
						params: { range },
					},
					summary: {
						key: "approvals:approvals.absenceRequest.summary",
						fallback: "{days, plural, one {# day} other {# days}} off - {range}",
						params: { days, range },
					},
				},
				badge: {
					label: entity.category.name,
					color: entity.category.color,
				},
				icon: "calendar-off",
			};
		},
	};
