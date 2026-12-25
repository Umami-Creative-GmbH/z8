import { FormatIcu } from "@tolgee/format-icu";
import { TolgeeCore } from "@tolgee/react";
import { PgDialect, type SQL } from "drizzle-orm/pg-core";
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it, vi } from "vitest";
import { absenceEntry, approvalRequest } from "@/db/schema";
import {
	AuthorizationError,
	ConflictError,
	NotFoundError,
	ValidationError,
} from "@/lib/effect/errors";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { resolveReviewText } from "../inbox/summary-text";
import {
	AbsenceRequestHandler,
	redactNonSickAbsenceSickDetail,
} from "./absence-request.handler";

const absenceDaysMocks = vi.hoisted(() => ({
	getAbsenceDays: vi.fn(async () => 4),
	getAbsenceDaysByAbsenceId: vi.fn(
		async (_database: unknown, input: { absences: Array<{ id: string }> }) =>
			new Map(input.absences.map((absence) => [absence.id, 4])),
	),
}));

vi.mock("@/lib/absences/absence-days-resolver", () => absenceDaysMocks);

function collectColumnNames(value: unknown): string[] {
	if (!value || typeof value !== "object") return [];
	const candidate = value as {
		config?: { name?: unknown };
		queryChunks?: unknown[];
	};
	return [
		...(typeof candidate.config?.name === "string"
			? [candidate.config.name]
			: []),
		...(candidate.queryChunks?.flatMap(collectColumnNames) ?? []),
	];
}

const absence = {
	id: "absence-1",
	employeeId: "employee-1",
	organizationId: "org-1",
	startDate: "2026-06-01",
	startPeriod: "full_day" as const,
	endDate: "2026-06-01",
	endPeriod: "full_day" as const,
	notes: null,
	sickDetail: null,
	status: "pending" as const,
	createdAt: new Date("2026-05-01T00:00:00.000Z"),
	employee: {
		id: "employee-1",
		userId: "user-1",
		teamId: null,
		organizationId: "org-1",
		user: {
			id: "user-1",
			name: "Ada Lovelace",
			email: "ada@example.com",
			image: null,
		},
	},
	category: {
		id: "category-vacation",
		name: "Vacation",
		type: "vacation",
		color: null,
	},
};

const approval = {
	id: "approval-1",
	entityType: "absence_entry" as const,
	entityId: "absence-1",
	requestedBy: "employee-1",
	approverId: "employee-2",
	organizationId: "org-1",
	status: "pending" as const,
	createdAt: new Date("2026-05-01T00:00:00.000Z"),
	approvedAt: null,
	rejectionReason: null,
	reason: null,
	metadata: null,
	requester: absence.employee,
	approver: null,
};

function createCountQueryDb(aggregateCount: number) {
	const approvalFindMany = vi.fn();
	const absenceFindMany = vi.fn();
	const where = vi.fn().mockResolvedValue([{ count: aggregateCount }]);
	const innerJoin = vi.fn(() => ({ where }));
	const from = vi.fn(() => ({ innerJoin }));
	const select = vi.fn((_selection?: unknown) => ({ from }));
	const dbService = DatabaseService.of({
		db: {
			query: {
				approvalRequest: { findMany: approvalFindMany },
				absenceEntry: { findMany: absenceFindMany },
			},
			select,
		},
		query: (_name: string, operation: () => Promise<unknown>) =>
			Effect.promise(operation),
	});

	return {
		absenceFindMany,
		approvalFindMany,
		dbService,
		from,
		innerJoin,
		select,
		where,
	};
}

describe("redactNonSickAbsenceSickDetail", () => {
	it("redacts stale sick detail from non-sick absence entities", () => {
		const absence = redactNonSickAbsenceSickDetail({
			id: "absence-vacation",
			startDate: "2026-06-01",
			startPeriod: "full_day",
			endDate: "2026-06-01",
			endPeriod: "full_day",
			notes: null,
			sickDetail: "with_certificate",
			status: "pending",
			createdAt: new Date("2026-05-01T00:00:00.000Z"),
			absenceDays: 1,
			employee: {
				id: "employee-1",
				userId: "user-1",
				teamId: null,
				organizationId: "org-1",
				user: {
					id: "user-1",
					name: "Ada Lovelace",
					email: "ada@example.com",
					image: null,
				},
			},
			category: {
				id: "category-vacation",
				name: "Vacation",
				type: "vacation",
				color: null,
			},
		});

		expect(absence.sickDetail).toBeNull();
	});
});

describe("absence request summary in the viewer's language (#1978)", () => {
	async function translatorFor(
		language: string,
		translations: Record<string, string> = {},
	) {
		const tolgee = TolgeeCore()
			.use(FormatIcu())
			.init({ language, staticData: { [language]: translations } });
		await tolgee.run();
		return (key: string, fallback: string, params?: Record<string, string | number>) =>
			tolgee.t(key, fallback, params);
	}

	const display = (days: number, endDate: string) =>
		AbsenceRequestHandler.getDisplayMetadata({
			...absence,
			endDate,
			absenceDays: days,
		});

	it("writes the fallback text in English, whatever the server's language is", () => {
		const { subtitle, summary } = display(4, "2026-06-04");

		expect(subtitle).toMatch(/ - Jun 4, 2026$/);
		expect(summary).toMatch(/^4 days off - .* - Jun 4, 2026$/);
	});

	it("renders the category, dates and days in German with German date formats", async () => {
		const de = await translatorFor("de", {
			"approvals:approvals.absenceRequest.summary":
				"{days, plural, one {# Tag} other {# Tage}} frei – {range}",
		});
		const { localized } = display(4, "2026-06-04");

		expect(localized).toBeDefined();
		if (!localized) return;
		expect(resolveReviewText(localized.title, de, "de")).toBe("Vacation");
		expect(resolveReviewText(localized.subtitle, de, "de")).toBe("01.06.2026 – 04.06.2026");
		expect(resolveReviewText(localized.summary, de, "de")).toBe(
			"4 Tage frei – 01.06.2026 – 04.06.2026",
		);
		expect(resolveReviewText(display(1, "2026-06-01").localized!.summary, de, "de")).toBe(
			"1 Tag frei – 01.06.2026",
		);
	});

	it("falls back to the English summary in the viewer's date format", async () => {
		const en = await translatorFor("en");

		expect(resolveReviewText(display(4, "2026-06-04").localized!.summary, en, "en")).toBe(
			"4 days off - Jun 1, 2026 – Jun 4, 2026",
		);
		expect(resolveReviewText(display(1, "2026-06-01").localized!.summary, en, "en")).toBe(
			"1 day off - Jun 1, 2026",
		);
	});
});

describe("absence approval handler tenant scope", () => {
	it("scopes batch absence reads to the requested organization", async () => {
		const requestFindMany = vi.fn().mockResolvedValue([approval]);
		const absenceFindMany = vi.fn().mockResolvedValue([absence]);
		const dbService = DatabaseService.of({
			db: {
				query: {
					approvalRequest: { findMany: requestFindMany },
					absenceEntry: { findMany: absenceFindMany },
				},
			},
			query: (_name: string, operation: () => Promise<unknown>) =>
				Effect.promise(operation),
		});

		const result = await Effect.runPromise(
			AbsenceRequestHandler.getApprovals({
				approverId: "employee-2",
				organizationId: "org-1",
			}).pipe(Effect.provideService(DatabaseService, dbService)),
		);

		expect(result).toHaveLength(1);
		expect(
			collectColumnNames(absenceFindMany.mock.calls[0]?.[0]?.where),
		).toEqual(expect.arrayContaining(["id", "organization_id"]));
		// The summary shows the absence days resolved for the requester (#979).
		expect(absenceDaysMocks.getAbsenceDaysByAbsenceId).toHaveBeenCalledWith(
			expect.anything(),
			{
				organizationId: "org-1",
				absences: [expect.objectContaining({ id: "absence-1" })],
			},
		);
		expect(result[0]?.display.summary).toMatch(/^4 days off - /);
	});

	it.each(["approved", "rejected"] as const)(
		"omits a pending approval request whose absence is already %s",
		async (status) => {
			const dbService = DatabaseService.of({
				db: {
					query: {
						approvalRequest: {
							findMany: vi.fn().mockResolvedValue([approval]),
						},
						absenceEntry: {
							findMany: vi.fn().mockResolvedValue([{ ...absence, status }]),
						},
					},
				},
				query: (_name: string, operation: () => Promise<unknown>) =>
					Effect.promise(operation),
			});

			const result = await Effect.runPromise(
				AbsenceRequestHandler.getApprovals({
					approverId: "employee-2",
					organizationId: "org-1",
				}).pipe(Effect.provideService(DatabaseService, dbService)),
			);

			expect(result).toEqual([]);
		},
	);

	it("counts visible pending absences in an organization-scoped SQL join", async () => {
		const {
			absenceFindMany,
			approvalFindMany,
			dbService,
			from,
			innerJoin,
			select,
			where,
		} = createCountQueryDb(2);

		const result = await Effect.runPromise(
			AbsenceRequestHandler.getCount("employee-2", "org-1", {
				includeAllApprovers: false,
				eligibleApprovalScopes: [
					{
						requesterEmployeeId: "employee-3",
						eligibleApproverIds: ["employee-4"],
					},
				],
			}).pipe(Effect.provideService(DatabaseService, dbService)),
		);

		expect(result).toBe(2);
		expect(select).toHaveBeenCalledTimes(1);
		expect(from).toHaveBeenCalledWith(approvalRequest);
		expect(innerJoin).toHaveBeenCalledWith(absenceEntry, expect.anything());
		expect(approvalFindMany).not.toHaveBeenCalled();
		expect(absenceFindMany).not.toHaveBeenCalled();

		const dialect = new PgDialect();
		const selection = select.mock.calls[0]?.[0] as { count: SQL };
		expect(dialect.sqlToQuery(selection.count)).toEqual({
			sql: "count(*)",
			params: [],
		});
		const joinQuery = dialect.sqlToQuery(innerJoin.mock.calls[0]?.[1] as SQL);
		expect(joinQuery.sql).toContain('"absence_entry"."id"');
		expect(joinQuery.sql).toContain('"approval_request"."entity_id"');
		expect(joinQuery.sql).toContain('"absence_entry"."organization_id"');
		expect(joinQuery.params).toEqual(["org-1"]);

		const whereQuery = dialect.sqlToQuery(where.mock.calls[0]?.[0] as SQL);
		expect(whereQuery.sql).toContain('"approval_request"."entity_type"');
		expect(whereQuery.sql).toContain('"approval_request"."organization_id"');
		expect(whereQuery.sql).toContain('"approval_request"."status"');
		expect(whereQuery.sql).toContain('"absence_entry"."status"');
		expect(whereQuery.params).toEqual([
			"absence_entry",
			"org-1",
			"pending",
			"employee-2",
			"employee-3",
			"employee-4",
			"absence_entry",
			"absence",
			"pending",
		]);
		expect(whereQuery.sql).toContain(
			'("approval_request"."approver_id" = $4 or ("approval_request"."requested_by" = $5 and "approval_request"."approver_id" in ($6)))',
		);
	});

	it("counts all approvers without assigned or eligible visibility restrictions", async () => {
		const { absenceFindMany, approvalFindMany, dbService, innerJoin, where } =
			createCountQueryDb(4);

		const result = await Effect.runPromise(
			AbsenceRequestHandler.getCount("employee-2", "org-1", {
				includeAllApprovers: true,
				eligibleApprovalScopes: [
					{
						requesterEmployeeId: "employee-3",
						eligibleApproverIds: ["employee-4"],
					},
				],
			}).pipe(Effect.provideService(DatabaseService, dbService)),
		);

		expect(result).toBe(4);
		expect(approvalFindMany).not.toHaveBeenCalled();
		expect(absenceFindMany).not.toHaveBeenCalled();

		const dialect = new PgDialect();
		const joinQuery = dialect.sqlToQuery(innerJoin.mock.calls[0]?.[1] as SQL);
		expect(joinQuery.sql).toContain('"absence_entry"."id"');
		expect(joinQuery.sql).toContain('"approval_request"."entity_id"');
		expect(joinQuery.sql).toContain('"absence_entry"."organization_id"');
		expect(joinQuery.params).toEqual(["org-1"]);

		const whereQuery = dialect.sqlToQuery(where.mock.calls[0]?.[0] as SQL);
		expect(whereQuery.sql).toContain('"approval_request"."entity_type"');
		expect(whereQuery.sql).toContain('"approval_request"."organization_id"');
		expect(whereQuery.sql).toContain('"approval_request"."status"');
		expect(whereQuery.sql).toContain('"absence_entry"."status"');
		expect(whereQuery.sql).not.toContain('"approver_id"');
		expect(whereQuery.sql).not.toContain('"requested_by"');
		expect(whereQuery.params).toEqual([
			"absence_entry",
			"org-1",
			"pending",
			"absence_entry",
			"absence",
			"pending",
		]);
	});

	it("scopes both detail reads to the requested organization", async () => {
		const absenceFindFirst = vi.fn().mockResolvedValue(absence);
		const requestFindFirst = vi.fn().mockResolvedValue(approval);
		const dbService = DatabaseService.of({
			db: {
				query: {
					absenceEntry: { findFirst: absenceFindFirst },
					approvalRequest: { findFirst: requestFindFirst },
				},
			},
			query: (_name: string, operation: () => Promise<unknown>) =>
				Effect.promise(operation),
		});

		const result = await Effect.runPromise(
			AbsenceRequestHandler.getDetail("absence-1", "org-1").pipe(
				Effect.provideService(DatabaseService, dbService),
			),
		);

		expect(result.approval.organizationId).toBe("org-1");
		expect(absenceDaysMocks.getAbsenceDays).toHaveBeenCalledWith(
			expect.anything(),
			{
				organizationId: "org-1",
				employeeId: "employee-1",
				absence: expect.objectContaining({ id: "absence-1" }),
			},
		);
		expect(result.entity.absenceDays).toBe(4);
		expect(result.approval.display.summary).toMatch(/^4 days off - /);
		expect(
			collectColumnNames(absenceFindFirst.mock.calls[0]?.[0]?.where),
		).toEqual(expect.arrayContaining(["id", "organization_id"]));
		expect(
			collectColumnNames(requestFindFirst.mock.calls[0]?.[0]?.where),
		).toEqual(
			expect.arrayContaining(["organization_id", "entity_type", "entity_id"]),
		);
	});

	it.each([
		["approve", undefined],
		["reject", "Needs clarification"],
	] as const)(
		"dispatches %s through authenticated identity resolution",
		async (action, reason) => {
			const executeAuthenticatedAbsenceDecision = vi
				.fn()
				.mockResolvedValue(undefined);
			vi.doMock("@/lib/approvals/server/absence-approvals", () => ({
				executeAuthenticatedAbsenceDecision,
			}));

			if (action === "approve") {
				await Effect.runPromise(
					AbsenceRequestHandler.approve("absence-1", "caller-employee", {
						approvalRequestId: "approval-1",
					}),
				);
			} else {
				await Effect.runPromise(
					AbsenceRequestHandler.reject("absence-1", "caller-employee", reason, {
						approvalRequestId: "approval-1",
					}),
				);
			}

			expect(executeAuthenticatedAbsenceDecision).toHaveBeenCalledWith(
				"absence-1",
				action,
				reason,
				{ approvalRequestId: "approval-1" },
			);
			expect(executeAuthenticatedAbsenceDecision.mock.calls[0]).not.toContain(
				"caller-employee",
			);
			vi.doUnmock("@/lib/approvals/server/absence-approvals");
		},
	);

	it.each([
		new NotFoundError({
			message: "Approval not found",
			entityType: "approval_request",
		}),
		new AuthorizationError({
			message: "Forbidden",
			resource: "Approval",
			action: "approve",
		}),
		new ConflictError({
			message: "Already approved",
			conflictType: "approval_status",
		}),
		new ValidationError({ message: "Invalid decision" }),
	])("preserves typed handler error $name", async (error) => {
		const executeAuthenticatedAbsenceDecision = vi
			.fn()
			.mockRejectedValue(error);
		vi.doMock("@/lib/approvals/server/absence-approvals", () => ({
			executeAuthenticatedAbsenceDecision,
		}));

		const exit = await Effect.runPromiseExit(
			AbsenceRequestHandler.approve("absence-1", "caller-employee", {
				approvalRequestId: "approval-1",
			}),
		);
		expect(Exit.isFailure(exit)).toBe(true);
		if (Exit.isFailure(exit)) {
			expect(Option.getOrNull(Cause.findErrorOption(exit.cause))).toBe(error);
		}
		vi.doUnmock("@/lib/approvals/server/absence-approvals");
	});
});
