import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
	employee,
	locationSubarea,
	type shift as ShiftTable,
	type shiftTemplate as ShiftTemplateTable,
	shift,
	shiftTemplate,
} from "@/db/schema";
import type { AuthUserDisplayNameInput } from "@/lib/auth/derived-user-name";
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import { instantFromDate, plainDateAt, systemClock } from "@/lib/datetime/temporal-core";
import {
	AuthorizationError,
	type DatabaseError,
	NotFoundError,
	ValidationError,
} from "@/lib/effect/errors";
import {
	findEmployeesNotOnCurrentRoster,
	formerEmployeeRefusal,
} from "@/lib/employee-lifecycle/current-roster-guard";
import {
	type AssignmentContext,
	decideSkillOverride,
	insertSkillOverride,
	skillOverrideReasonRequiredError,
} from "@/lib/scheduling/skill-override";
import { isNewShiftCallIn } from "@/lib/scheduling/shift-assignment-change";
import type { SkillValidationResult } from "@/lib/scheduling/skill-validation";
import {
	STATUTORY_PUBLICATION_BLOCKED,
	statutoryShiftEditRefusalMessage,
	statutoryPublicationRefusal,
} from "@/lib/statutory/scheduling/publication-block";
import { StatutoryPublicationBlockedError } from "@/lib/statutory/scheduling/publication-blocked-error";
import {
	findingsBlockingDraftPublication,
	lockPublicationDrafts,
	type PublicationScope,
} from "@/lib/statutory/scheduling/publish-blocking";
import {
	guardPublishedShiftEdit,
	PublishedShiftEditBlocked,
} from "@/lib/statutory/scheduling/published-shift-edit";
import { DatabaseService } from "./database.service";

// Type definitions
type Shift = typeof ShiftTable.$inferSelect;
type ShiftTemplate = typeof ShiftTemplateTable.$inferSelect;
type ShiftStatus = "draft" | "published";

export interface CreateTemplateInput {
	organizationId: string;
	name: string;
	startTime: string; // "HH:mm" format
	endTime: string;
	color?: string;
	subareaId?: string; // Optional default subarea
	createdBy: string;
}

export interface UpdateTemplateInput {
	name?: string;
	startTime?: string;
	endTime?: string;
	color?: string;
	isActive?: boolean;
	subareaId?: string | null;
}

export interface UpsertShiftInput {
	id?: string; // If provided, update; otherwise create
	organizationId: string;
	employeeId?: string | null; // null = open shift
	templateId?: string | null;
	subareaId: string; // Required - every shift must be assigned to a subarea
	date: Date;
	timezone: string;
	startTime: string;
	endTime: string;
	notes?: string;
	color?: string;
	/**
	 * The planner's reason for assigning an employee without every required skill (#893).
	 * Needed only when the server finds an unmet required skill; ignored otherwise.
	 */
	skillOverrideReason?: string | null;
	/** The acting user, from the session: creates the shift and records any skill override. */
	createdBy: string;
}

export interface ShiftQuery {
	organizationId: string;
	startDate?: Date;
	endDateExclusive?: Date;
	employeeId?: string;
	subareaId?: string; // Filter by subarea
	status?: ShiftStatus;
	includeOpenShifts?: boolean;
}

export interface DeleteShiftActorScope {
	employeeId: string;
	organizationId: string;
	userId: string;
}

export interface DateRange {
	start: Date;
	endExclusive: Date;
}

/** The shift save warning: the skill check (`loadSkillValidation`) of the assigned employee. */
export interface SkillWarning extends SkillValidationResult {
	employeeId: string;
}

export interface ShiftMetadata {
	hasOverlap: boolean;
	overlappingShifts: Array<{
		id: string;
		date: Date;
		startTime: string;
		endTime: string;
	}>;
	skillWarning?: SkillWarning;
}

export interface IncompleteDayInfo {
	date: Date;
	openShiftCount: number;
}

export interface ShiftWithRelations extends Shift {
	employee?: {
		id: string;
		firstName: string | null;
		lastName: string | null;
		user?: AuthUserDisplayNameInput | null;
	} | null;
	template?: ShiftTemplate | null;
	subarea?: {
		id: string;
		name: string;
		location: {
			id: string;
			name: string;
		};
	} | null;
}

export class ShiftService extends Context.Service<
	ShiftService,
	{
		// Template operations
		readonly createTemplate: (
			input: CreateTemplateInput,
		) => Effect.Effect<ShiftTemplate, ValidationError | DatabaseError>;

		readonly updateTemplate: (
			id: string,
			input: UpdateTemplateInput,
		) => Effect.Effect<ShiftTemplate, NotFoundError | ValidationError | DatabaseError>;

		readonly deleteTemplate: (id: string) => Effect.Effect<void, NotFoundError | DatabaseError>;

		readonly getTemplates: (
			organizationId: string,
		) => Effect.Effect<ShiftTemplate[], DatabaseError>;

		// Shift operations
		readonly upsertShift: (
			input: UpsertShiftInput,
		) => Effect.Effect<
			{ shift: Shift; metadata: ShiftMetadata },
			ValidationError | NotFoundError | DatabaseError
		>;

		readonly deleteShift: (
			id: string,
			actorScope: DeleteShiftActorScope,
		) => Effect.Effect<void, NotFoundError | AuthorizationError | DatabaseError>;

		readonly getShifts: (query: ShiftQuery) => Effect.Effect<ShiftWithRelations[], DatabaseError>;

		readonly getShiftById: (id: string) => Effect.Effect<ShiftWithRelations | null, DatabaseError>;

		// Publishing workflow
		/**
		 * Publishes the range's drafts. They are judged by the JArbSchG publish block in the same
		 * transaction, as `statutory` describes the range (organization-local days of `dateRange`).
		 * A refusal of the publish block fails with `StatutoryPublicationBlockedError`.
		 */
		readonly publishShifts: (
			organizationId: string,
			dateRange: DateRange,
			publishedBy: string,
			statutory: Omit<PublicationScope, "organizationId">,
		) => Effect.Effect<
			{ count: number; affectedEmployeeIds: string[] },
			AuthorizationError | ValidationError | StatutoryPublicationBlockedError | DatabaseError
		>;

		// Analytics
		readonly getIncompleteDays: (
			organizationId: string,
			dateRange: DateRange,
			timezone: string,
		) => Effect.Effect<IncompleteDayInfo[], DatabaseError>;
	}
>()("ShiftService") {}

export const ShiftServiceLive = Layer.effect(
	ShiftService,
	Effect.gen(function* () {
		const dbService = yield* DatabaseService;

		return ShiftService.of({
			// Template operations
			createTemplate: (input) =>
				Effect.gen(function* () {
					// Validate time format
					if (!isValidTimeFormat(input.startTime) || !isValidTimeFormat(input.endTime)) {
						yield* Effect.fail(
							new ValidationError({
								message: "Invalid time format. Use HH:mm format.",
								field: "startTime/endTime",
							}),
						);
					}

					const createdTemplate = yield* dbService.query("createShiftTemplate", async () => {
						const [template] = await dbService.db
							.insert(shiftTemplate)
							.values({
								organizationId: input.organizationId,
								name: input.name,
								startTime: input.startTime,
								endTime: input.endTime,
								color: input.color,
								subareaId: input.subareaId,
								createdBy: input.createdBy,
								updatedAt: new Date(),
							})
							.returning();
						return template;
					});

					return createdTemplate;
				}),

			updateTemplate: (id, input) =>
				Effect.gen(function* () {
					// Verify template exists
					const existing = yield* dbService.query("getTemplateById", async () => {
						return await dbService.db.query.shiftTemplate.findFirst({
							where: eq(shiftTemplate.id, id),
						});
					});

					if (!existing) {
						yield* Effect.fail(
							new NotFoundError({
								message: "Shift template not found",
								entityType: "shiftTemplate",
								entityId: id,
							}),
						);
					}

					// Validate time format if provided
					if (input.startTime && !isValidTimeFormat(input.startTime)) {
						yield* Effect.fail(
							new ValidationError({
								message: "Invalid start time format. Use HH:mm format.",
								field: "startTime",
							}),
						);
					}

					if (input.endTime && !isValidTimeFormat(input.endTime)) {
						yield* Effect.fail(
							new ValidationError({
								message: "Invalid end time format. Use HH:mm format.",
								field: "endTime",
							}),
						);
					}

					const updatedTemplate = yield* dbService.query("updateShiftTemplate", async () => {
						const [template] = await dbService.db
							.update(shiftTemplate)
							.set({
								...(input.name && { name: input.name }),
								...(input.startTime && { startTime: input.startTime }),
								...(input.endTime && { endTime: input.endTime }),
								...(input.color !== undefined && { color: input.color }),
								...(input.isActive !== undefined && {
									isActive: input.isActive,
								}),
								...(input.subareaId !== undefined && {
									subareaId: input.subareaId,
								}),
							})
							.where(eq(shiftTemplate.id, id))
							.returning();
						return template;
					});

					return updatedTemplate;
				}),

			deleteTemplate: (id) =>
				Effect.gen(function* () {
					// Verify template exists
					const existing = yield* dbService.query("getTemplateById", async () => {
						return await dbService.db.query.shiftTemplate.findFirst({
							where: eq(shiftTemplate.id, id),
						});
					});

					if (!existing) {
						yield* Effect.fail(
							new NotFoundError({
								message: "Shift template not found",
								entityType: "shiftTemplate",
								entityId: id,
							}),
						);
					}

					// Soft delete by setting isActive to false
					yield* dbService.query("softDeleteShiftTemplate", async () => {
						await dbService.db
							.update(shiftTemplate)
							.set({ isActive: false })
							.where(eq(shiftTemplate.id, id));
					});
				}),

			getTemplates: (organizationId) =>
				Effect.gen(function* () {
					const templates = yield* dbService.query("getShiftTemplates", async () => {
						return await dbService.db.query.shiftTemplate.findMany({
							where: and(
								eq(shiftTemplate.organizationId, organizationId),
								eq(shiftTemplate.isActive, true),
							),
							orderBy: [desc(shiftTemplate.createdAt)],
						});
					});

					return templates;
				}),

			// Shift operations
			upsertShift: (input) =>
				Effect.gen(function* () {
					// Validate time format
					if (!isValidTimeFormat(input.startTime) || !isValidTimeFormat(input.endTime)) {
						yield* Effect.fail(
							new ValidationError({
								message: "Invalid time format. Use HH:mm format.",
								field: "startTime/endTime",
							}),
						);
					}

					const subareaRecord = yield* dbService.query("verifyShiftSubareaScope", async () => {
						return await dbService.db.query.locationSubarea.findFirst({
							where: eq(locationSubarea.id, input.subareaId),
							with: { location: { columns: { organizationId: true } } },
						});
					});
					if (!subareaRecord || subareaRecord.location.organizationId !== input.organizationId) {
						yield* Effect.fail(
							new ValidationError({
								message: "Subarea is outside the active organization",
								field: "subareaId",
							}),
						);
					}

					if (input.templateId) {
						const templateRecord = yield* dbService.query("verifyShiftTemplateScope", async () => {
							return await dbService.db.query.shiftTemplate.findFirst({
								where: and(
									eq(shiftTemplate.id, input.templateId as string),
									eq(shiftTemplate.organizationId, input.organizationId),
								),
							});
						});
						if (!templateRecord) {
							yield* Effect.fail(
								new NotFoundError({
									message: "Shift template not found",
									entityType: "shiftTemplate",
									entityId: input.templateId,
								}),
							);
						}
					}

					// Check for overlapping shifts if employee is assigned
					let overlappingShifts: Array<{
						id: string;
						date: Date;
						startTime: string;
						endTime: string;
					}> = [];

					if (input.employeeId) {
						const employeeId = input.employeeId;
						// Verify employee exists
						const employeeRecord = yield* dbService.query("verifyEmployeeExists", async () => {
							return await dbService.db.query.employee.findFirst({
								where: and(
									eq(employee.id, employeeId),
									eq(employee.organizationId, input.organizationId),
								),
							});
						});

						if (!employeeRecord) {
							yield* Effect.fail(
								new NotFoundError({
									message: "Employee not found",
									entityType: "employee",
									entityId: input.employeeId,
								}),
							);
						}

						// Check for overlapping shifts
						overlappingShifts = yield* dbService.query("checkOverlappingShifts", async () => {
							const dateKey = instantFromDate(input.date)
								.toZonedDateTimeISO(input.timezone)
								.toPlainDate()
								.toString();
							const dayRange = localDayRange(dateKey, input.timezone);
							const dayStart = new Date(dayRange.start.epochMilliseconds);
							const dayEndExclusive = new Date(dayRange.endExclusive.epochMilliseconds);

							const existingShifts = await dbService.db.query.shift.findMany({
								where: and(
									eq(shift.employeeId, employeeId),
									gte(shift.date, dayStart),
									lt(shift.date, dayEndExclusive),
									input.id ? sql`${shift.id} != ${input.id}` : undefined,
								),
							});

							// Check for time overlaps
							return existingShifts.flatMap((s) =>
								timesOverlap(input.startTime, input.endTime, s.startTime, s.endTime)
									? [
											{
												id: s.id,
												date: s.date,
												startTime: s.startTime,
												endTime: s.endTime,
											},
										]
									: [],
							);
						});
					}

					// The skill check, any skill override and the write share one transaction, so the
					// check runs at commit time and the override commits with the assignment (#893).
					const outcome = yield* dbService.query("saveShift", () =>
						dbService.db
							.transaction(async (tx) => {
								const existing = input.id
									? await tx
											.select()
											.from(shift)
											.where(
												and(eq(shift.id, input.id), eq(shift.organizationId, input.organizationId)),
											)
											.for("update")
											.then((rows) => rows[0])
									: undefined;
								if (input.id && !existing) return { kind: "not_found" } as const;

								// Fields left out keep their stored value.
								const employeeId =
									input.employeeId === undefined
										? (existing?.employeeId ?? null)
										: input.employeeId;
								const templateId =
									input.templateId === undefined
										? (existing?.templateId ?? null)
										: input.templateId;

								// A former employee is never newly assigned (#1438). Editing a shift
								// that keeps its assignee, such as a past one, still saves.
								if (employeeId && employeeId !== existing?.employeeId) {
									const former = await findEmployeesNotOnCurrentRoster(tx, {
										organizationId: input.organizationId,
										employeeIds: [employeeId],
									});
									if (former.length > 0) return { kind: "former_employee", former } as const;
								}

								let skillWarning: SkillWarning | undefined;
								let override:
									| { context: AssignmentContext; missingSkillIds: string[]; reason: string }
									| undefined;
								if (employeeId) {
									const context: AssignmentContext = {
										employeeId,
										shiftDate: input.date,
										subareaId: input.subareaId,
										templateId,
									};
									const previous: AssignmentContext | null = existing?.employeeId
										? {
												employeeId: existing.employeeId,
												shiftDate: existing.date,
												subareaId: existing.subareaId,
												templateId: existing.templateId,
											}
										: null;
									const { validation, decision } = await decideSkillOverride(tx, {
										organizationId: input.organizationId,
										organizationTimezone: input.timezone,
										shiftId: existing?.id ?? null,
										context,
										previous,
										reason: input.skillOverrideReason,
									});
									if (decision.kind === "reason_required") {
										return { kind: "reason_required", decision } as const;
									}
									if (decision.kind === "record") {
										override = { context, ...decision };
									}
									if (validation.missingSkills.length > 0 || validation.expiredSkills.length > 0) {
										skillWarning = { employeeId, ...validation };
									}
								}

								const [saved] = existing
									? // A published shift stays published: its edit passes the publish block (#1993).
										await guardPublishedShiftEdit<(typeof shift.$inferSelect)[]>(
											tx,
											{
												organizationId: input.organizationId,
												timezone: input.timezone,
												shiftId: existing.id,
												published: existing.status === "published",
												employeeId,
												date: plainDateAt(instantFromDate(input.date), input.timezone),
												previousDate: plainDateAt(instantFromDate(existing.date), input.timezone),
												now: systemClock.nowInstant(),
											},
											() =>
												tx
													.update(shift)
													.set({
														employeeId,
														templateId,
														subareaId: input.subareaId,
														date: input.date,
														startTime: input.startTime,
														endTime: input.endTime,
														notes: input.notes,
														color: input.color,
														// § 12 TzBfG notice runs from the last reassignment, or the last
														// material change before the shift starts; a later time correction
														// announces nothing (#1992).
														...(isNewShiftCallIn(
															existing,
															{
																employeeId,
																date: input.date,
																startTime: input.startTime,
																endTime: input.endTime,
															},
															{ timezone: input.timezone, now: systemClock.nowInstant() },
														)
															? { assignmentChangedAt: new Date() }
															: {}),
													})
													.where(
														and(
															eq(shift.id, existing.id),
															eq(shift.organizationId, input.organizationId),
														),
													)
													.returning(),
										)
									: await tx
											.insert(shift)
											.values({
												organizationId: input.organizationId,
												employeeId,
												templateId,
												subareaId: input.subareaId,
												date: input.date,
												startTime: input.startTime,
												endTime: input.endTime,
												notes: input.notes,
												color: input.color,
												status: "draft",
												createdBy: input.createdBy,
												updatedAt: new Date(),
											})
											.returning();

								if (override) {
									await insertSkillOverride(tx, {
										organizationId: input.organizationId,
										shiftId: saved.id,
										context: override.context,
										missingSkillIds: override.missingSkillIds,
										reason: override.reason,
										overriddenBy: input.createdBy,
									});
								}

								return { kind: "saved", shift: saved, skillWarning } as const;
							})
							.catch((error: unknown) => {
								// The publish block refused the edit; the transaction rolled back.
								if (error instanceof PublishedShiftEditBlocked) {
									return { kind: "statutory_blocked", blocking: error.blocking } as const;
								}
								throw error;
							}),
					);

					if (outcome.kind === "not_found") {
						return yield* Effect.fail(
							new NotFoundError({
								message: "Shift not found",
								entityType: "shift",
								entityId: input.id ?? "",
							}),
						);
					}
					if (outcome.kind === "reason_required") {
						return yield* Effect.fail(
							skillOverrideReasonRequiredError(outcome.decision.missingSkillIds),
						);
					}
					if (outcome.kind === "statutory_blocked") {
						return yield* Effect.fail(
							new ValidationError({
								message: statutoryShiftEditRefusalMessage(outcome.blocking),
								field: "shift",
								refusal: STATUTORY_PUBLICATION_BLOCKED,
							}),
						);
					}
					if (outcome.kind === "former_employee") {
						return yield* Effect.fail(
							formerEmployeeRefusal({ field: "employeeId" }, outcome.former),
						);
					}

					return {
						shift: outcome.shift,
						metadata: {
							hasOverlap: overlappingShifts.length > 0,
							overlappingShifts,
							skillWarning: outcome.skillWarning,
						},
					};
				}),

			deleteShift: (id, actorScope) =>
				Effect.gen(function* () {
					const actingEmployee = yield* dbService.query("getActingEmployee", async () => {
						return await dbService.db.query.employee.findFirst({
							where: and(
								eq(employee.id, actorScope.employeeId),
								eq(employee.userId, actorScope.userId),
								eq(employee.organizationId, actorScope.organizationId),
								eq(employee.isActive, true),
							),
						});
					});

					if (
						!actingEmployee ||
						actingEmployee.id !== actorScope.employeeId ||
						actingEmployee.userId !== actorScope.userId ||
						actingEmployee.organizationId !== actorScope.organizationId ||
						!actingEmployee.isActive
					) {
						return yield* Effect.fail(
							new AuthorizationError({
								message: "Employee context is required to delete shifts",
								userId: actorScope.userId,
								resource: "shift",
								action: "delete",
							}),
						);
					}

					if (actingEmployee.role !== "manager" && actingEmployee.role !== "admin") {
						yield* Effect.fail(
							new AuthorizationError({
								message: "Only managers and admins can delete shifts",
								userId: actorScope.userId,
								resource: "shift",
								action: "delete",
							}),
						);
					}

					const existing = yield* dbService.query("getShiftById", async () => {
						return await dbService.db.query.shift.findFirst({
							where: and(eq(shift.id, id), eq(shift.organizationId, actorScope.organizationId)),
						});
					});

					if (!existing || existing.organizationId !== actorScope.organizationId) {
						return yield* Effect.fail(
							new NotFoundError({
								message: "Shift not found",
								entityType: "shift",
								entityId: id,
							}),
						);
					}

					if (existing.status === "published") {
						yield* Effect.fail(
							new AuthorizationError({
								message: "Cannot delete published shifts",
								userId: actorScope.userId,
								resource: "shift",
								action: "delete",
							}),
						);
					}

					const deleted = yield* dbService.query("deleteShift", async () => {
						return await dbService.db
							.delete(shift)
							.where(
								and(
									eq(shift.id, id),
									eq(shift.organizationId, actorScope.organizationId),
									eq(shift.status, "draft"),
								),
							)
							.returning({ id: shift.id });
					});

					if (deleted.length !== 1 || deleted[0]?.id !== id) {
						return yield* Effect.fail(
							new NotFoundError({
								message: "Shift not found",
								entityType: "shift",
								entityId: id,
							}),
						);
					}
				}),

			getShifts: (query) =>
				Effect.gen(function* () {
					const shifts = yield* dbService.query("getShifts", async () => {
						const conditions = [eq(shift.organizationId, query.organizationId)];

						if (query.startDate) {
							conditions.push(gte(shift.date, query.startDate));
						}
						if (query.endDateExclusive) {
							conditions.push(lt(shift.date, query.endDateExclusive));
						}
						if (query.employeeId) {
							conditions.push(eq(shift.employeeId, query.employeeId));
						}
						if (query.subareaId) {
							conditions.push(eq(shift.subareaId, query.subareaId));
						}
						if (query.status) {
							conditions.push(eq(shift.status, query.status));
						}
						if (query.includeOpenShifts) {
							// Include shifts where employeeId is null
						} else if (query.employeeId) {
							// Already filtered by employeeId
						}

						return await dbService.db.query.shift.findMany({
							where: and(...conditions),
							with: {
								employee: {
									columns: {
										id: true,
										firstName: true,
										lastName: true,
									},
									// The display name derives from the user, not the deprecated employee columns.
									with: {
										user: { columns: { name: true, firstName: true, lastName: true, email: true } },
									},
								},
								template: true,
								subarea: {
									columns: {
										id: true,
										name: true,
									},
									with: {
										location: {
											columns: {
												id: true,
												name: true,
											},
										},
									},
								},
							},
							orderBy: [desc(shift.date), desc(shift.startTime)],
						});
					});

					return shifts as ShiftWithRelations[];
				}),

			getShiftById: (id) =>
				Effect.gen(function* () {
					const result = yield* dbService.query("getShiftById", async () => {
						return await dbService.db.query.shift.findFirst({
							where: eq(shift.id, id),
							with: {
								employee: {
									columns: {
										id: true,
										firstName: true,
										lastName: true,
									},
									// The display name derives from the user, not the deprecated employee columns.
									with: {
										user: { columns: { name: true, firstName: true, lastName: true, email: true } },
									},
								},
								template: true,
								subarea: {
									columns: {
										id: true,
										name: true,
									},
									with: {
										location: {
											columns: {
												id: true,
												name: true,
											},
										},
									},
								},
							},
						});
					});

					return result as ShiftWithRelations | null;
				}),

			publishShifts: (organizationId, dateRange, publishedBy, statutory) =>
				Effect.gen(function* () {
					// The publish block (#1993) judges the drafts it publishes in the publication's
					// transaction, with those drafts locked: a draft saved or edited after the check
					// is never published unchecked.
					const outcome = yield* dbService.query("publishShifts", () =>
						dbService.db.transaction(async (tx) => {
							const drafts = await lockPublicationDrafts(tx, organizationId, dateRange);
							if (drafts.length === 0) {
								return { kind: "published", count: 0, affectedEmployeeIds: [] } as const;
							}
							const blocking = await findingsBlockingDraftPublication(
								tx,
								{ organizationId, ...statutory },
								drafts,
							);
							const refusal = statutoryPublicationRefusal(blocking);
							if (refusal) return { kind: "statutory_blocked", refusal, blocking } as const;

							await tx
								.update(shift)
								.set({ status: "published", publishedAt: new Date(), publishedBy })
								.where(
									and(
										eq(shift.organizationId, organizationId),
										inArray(
											shift.id,
											drafts.map((draft) => draft.id),
										),
									),
								);
							return {
								kind: "published",
								count: drafts.length,
								// Open shifts have no assignee.
								affectedEmployeeIds: [
									...new Set(drafts.flatMap((draft) => draft.employeeId ?? [])),
								],
							} as const;
						}),
					);

					if (outcome.kind === "statutory_blocked") {
						return yield* Effect.fail(
							// The Scheduling action lists them for its viewer (#2026); unscoped, they
							// never reach a result.
							new StatutoryPublicationBlockedError({
								message: outcome.refusal,
								blockingFindings: outcome.blocking,
							}),
						);
					}
					return { count: outcome.count, affectedEmployeeIds: [...outcome.affectedEmployeeIds] };
				}),

			getIncompleteDays: (organizationId, dateRange, timezone) =>
				Effect.gen(function* () {
					const result = yield* dbService.query("getIncompleteDays", async () => {
						// Get open shifts (no employee assigned) grouped by date
						const openShifts = await dbService.db.query.shift.findMany({
							where: and(
								eq(shift.organizationId, organizationId),
								isNull(shift.employeeId),
								gte(shift.date, dateRange.start),
								lt(shift.date, dateRange.endExclusive),
							),
						});

						// Group by date
						const dayMap = new Map<string, number>();
						for (const s of openShifts) {
							const dateKey = instantFromDate(s.date)
								.toZonedDateTimeISO(timezone)
								.toPlainDate()
								.toString();
							dayMap.set(dateKey, (dayMap.get(dateKey) || 0) + 1);
						}

						return Array.from(dayMap.entries()).map(([dateStr, count]) => ({
							date: new Date(dateStr),
							openShiftCount: count,
						}));
					});

					return result;
				}),
		});
	}),
);

// Helper functions
function isValidTimeFormat(time: string): boolean {
	const regex = /^([01]\d|2[0-3]):([0-5]\d)$/;
	return regex.test(time);
}

function timesOverlap(start1: string, end1: string, start2: string, end2: string): boolean {
	// Convert HH:mm to minutes for comparison
	const toMinutes = (time: string) => {
		const [hours, minutes] = time.split(":").map(Number);
		return hours * 60 + minutes;
	};

	const s1 = toMinutes(start1);
	const e1 = toMinutes(end1);
	const s2 = toMinutes(start2);
	const e2 = toMinutes(end2);

	// Check if ranges overlap
	return s1 < e2 && s2 < e1;
}
