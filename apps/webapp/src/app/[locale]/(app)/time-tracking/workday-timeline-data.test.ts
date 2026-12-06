import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type { TimeCorrectionOwnRequest } from "@/lib/self-service-requests/own-request";

const source = readFileSync(
	fileURLToPath(new URL("./workday-timeline-data.ts", import.meta.url)),
	"utf8",
);

const mocks = vi.hoisted(() => ({
	workPeriodFindMany: vi.fn(),
	shiftFindMany: vi.fn(),
	absenceFindMany: vi.fn(),
	getSelfServiceRequests: vi.fn(),
	/** The work periods Approvals has a pending time correction on: keyed by work period. */
	workPeriodsWithPendingCorrection: new Set<string>(),
	findOwnPendingTimeCorrections: vi.fn(),
	loggerWarn: vi.fn(),
	loggerError: vi.fn(),
	normalizeWorkdayTimeline: vi.fn(),
}));

// The real normalizer, observed: it also hides non-pending requests, so the requests handed to it
// show what the data loader itself lets through.
vi.mock("./workday-timeline-normalize", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./workday-timeline-normalize")>();
	mocks.normalizeWorkdayTimeline.mockImplementation(actual.normalizeWorkdayTimeline);
	return { ...actual, normalizeWorkdayTimeline: mocks.normalizeWorkdayTimeline };
});

vi.mock("@/db", () => ({
	db: {
		// The organization's timezone lookup.
		select: () => ({
			from: () => ({ where: () => ({ limit: async () => [{ timezone: "Europe/Berlin" }] }) }),
		}),
		query: {
			workPeriod: { findMany: mocks.workPeriodFindMany },
			shift: { findMany: mocks.shiftFindMany },
			absenceEntry: { findMany: mocks.absenceFindMany },
		},
	},
}));

vi.mock("@/lib/self-service-requests/get-self-service-requests", () => ({
	getSelfServiceRequests: mocks.getSelfServiceRequests,
}));

// Approvals' targeted read of the employee's own pending time corrections (#2238).
vi.mock("@/lib/approvals/server/own-time-corrections", () => ({
	findOwnPendingTimeCorrections: mocks.findOwnPendingTimeCorrections,
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => ({
		warn: mocks.loggerWarn,
		error: mocks.loggerError,
	}),
}));

import {
	getWorkdayTimelineData,
	isRequestRelevantToSelectedDate,
	isWorkPeriodRelevantToSelectedDate,
} from "./workday-timeline-data";

describe("getWorkdayTimelineData", () => {
	beforeEach(() => {
		mocks.workPeriodFindMany.mockReset();
		mocks.shiftFindMany.mockReset();
		mocks.absenceFindMany.mockReset();
		mocks.getSelfServiceRequests.mockReset();
		mocks.findOwnPendingTimeCorrections.mockReset();
		mocks.workPeriodsWithPendingCorrection.clear();
		mocks.loggerWarn.mockReset();
		mocks.loggerError.mockReset();

		mocks.workPeriodFindMany.mockResolvedValue([]);
		// As the real read: the pending corrections on the asked work periods, as typed items.
		mocks.findOwnPendingTimeCorrections.mockImplementation(
			async (_database: unknown, input: { workPeriodIds: readonly string[] }) =>
				input.workPeriodIds
					.filter((id) => mocks.workPeriodsWithPendingCorrection.has(id))
					.map(createPendingCorrection),
		);
		mocks.shiftFindMany.mockResolvedValue([]);
		mocks.absenceFindMany.mockResolvedValue([]);
		mocks.getSelfServiceRequests.mockResolvedValue({
			items: [],
			counts: { pending: 0, requiredFixes: 0, recentDecisions: 0, total: 0 },
			sourceErrors: [],
		});
	});

	it("loads all timeline sources for the selected employee and organization", async () => {
		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "America/New_York",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		expect(mocks.workPeriodFindMany).toHaveBeenCalledTimes(1);
		expect(mocks.shiftFindMany).toHaveBeenCalledTimes(1);
		expect(mocks.absenceFindMany).toHaveBeenCalledTimes(1);
		expect(mocks.getSelfServiceRequests).toHaveBeenCalledWith({
			employeeId: "employee-1",
			organizationId: "org-1",
			filters: { status: "pending" },
			// Expense reports and compliance exceptions are not tied to a working day (#1979), nor
			// are earlier expense claims; a pending time correction is its work period's warning (#2234).
			sources: ["absence"],
			// Request dates read in the viewer's zone, as on /my-requests, not the organization's.
			timeZone: "America/New_York",
		});
	});

	it("scopes DB source queries to the selected employee and organization", async () => {
		await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		const workPeriodOptions = mocks.workPeriodFindMany.mock.calls[0]?.[0];
		const shiftOptions = mocks.shiftFindMany.mock.calls[0]?.[0];
		const absenceOptions = mocks.absenceFindMany.mock.calls[0]?.[0];

		// Drizzle condition internals are intentionally opaque in unit tests; integration
		// tests cover the generated SQL shape. These assertions still guard that every
		// source query is built with scoped filters rather than accidentally unfiltered.
		expect(workPeriodOptions).toEqual(expect.objectContaining({ where: expect.any(Object) }));
		expect(shiftOptions).toEqual(expect.objectContaining({ where: expect.any(Object) }));
		expect(absenceOptions).toEqual(expect.objectContaining({ where: expect.any(Object) }));
	});

	it("excludes deleted work periods from the normal timeline read", () => {
		const body = source.slice(
			source.indexOf("async function loadWorkPeriods"),
			source.indexOf("async function loadShifts"),
		);

		expect(body).toContain("isNull(workPeriod.deletedAt)");
	});

	it("filters pending requests to the selected workday before normalization", async () => {
		mocks.getSelfServiceRequests.mockResolvedValue({
			items: [
				createRequest({
					id: "current-day-submitted",
					sourceType: "absence",
					subtitle: "Submitted for review",
					submittedAt: new Date("2026-05-03T08:00:00.000Z"),
				}),
				createRequest({
					id: "current-day-subtitle",
					sourceType: "absence",
					subtitle: "Correction for 2026-05-03",
					submittedAt: new Date("2026-05-01T08:00:00.000Z"),
				}),
				createRequest({
					id: "other-day",
					sourceType: "absence",
					subtitle: "Correction for 2026-05-04",
					submittedAt: new Date("2026-05-04T08:00:00.000Z"),
				}),
			],
			counts: { pending: 3, requiredFixes: 0, recentDecisions: 0, total: 3 },
			sourceErrors: [],
		});

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.items.map((item) => item.id).sort()).toEqual([
				"pending-request:current-day-submitted",
				"pending-request:current-day-subtitle",
			]);
		}
	});

	it("shows only pending day requests, never expense reports, compliance exceptions, returned or expired ones (#1979)", async () => {
		const sameDay = { submittedAt: new Date("2026-05-03T08:00:00.000Z"), subtitle: "" };
		mocks.getSelfServiceRequests.mockResolvedValue({
			items: [
				createRequest({ ...sameDay, id: "absence-pending", sourceType: "absence" }),
				createRequest({
					...sameDay,
					id: "report-pending",
					sourceType: "travel_expense_report",
				}),
				createRequest({
					...sameDay,
					id: "exception-pending",
					sourceType: "compliance_exception",
				}),
				createRequest({
					...sameDay,
					id: "claim-returned",
					sourceType: "travel_expense_claim",
					status: "returned",
				}),
				createRequest({
					...sameDay,
					id: "absence-expired",
					sourceType: "absence",
					status: "expired",
				}),
			],
			counts: { pending: 3, requiredFixes: 0, recentDecisions: 0, total: 5 },
			sourceErrors: [],
		});

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.items.map((item) => item.id)).toEqual(["pending-request:absence-pending"]);
		}
		const [{ pendingRequests }] = mocks.normalizeWorkdayTimeline.mock.lastCall ?? [{}];
		expect(pendingRequests.map((request: { id: string }) => request.id)).toEqual([
			"absence-pending",
		]);
	});

	it("links a work period's pending edit warning to the pending correction Approvals finds on it (#2234, #2238)", async () => {
		mocks.workPeriodFindMany.mockResolvedValue([
			createWorkPeriod({ id: "period-overlap" }),
			createWorkPeriod({
				id: "period-unlisted",
				startTime: new Date("2026-05-03T12:00:00.000Z"),
				endTime: new Date("2026-05-03T14:00:00.000Z"),
				pendingChanges: '{"reason":"corrected clock out"}',
			}),
		]);
		// A correction is found by its work period, never by an approval request.
		mocks.workPeriodsWithPendingCorrection.add("period-overlap");

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.dayWarnings.map(({ id, link }) => ({ id, href: link?.href }))).toEqual([
			{
				id: "warning:pending-edit:period-overlap",
				href: "/my-requests?request=time_correction%3Aperiod-overlap",
			},
			{ id: "warning:pending-edit:period-unlisted", href: undefined },
		]);
		// The warning is the correction's single signal: no item of its own.
		expect(result.data.items.map((item) => item.type)).toEqual(["work-period", "work-period"]);
	});

	it("renders the day with unlinked warnings when the pending correction read fails", async () => {
		const error = new Error("pending corrections unavailable");
		mocks.workPeriodFindMany.mockResolvedValue([
			createWorkPeriod({
				id: "period-pending",
				pendingChanges: '{"reason":"corrected clock out"}',
			}),
		]);
		mocks.workPeriodsWithPendingCorrection.add("period-pending");
		mocks.findOwnPendingTimeCorrections.mockRejectedValue(error);

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.dayWarnings.map(({ id, link }) => ({ id, link }))).toEqual([
			{ id: "warning:pending-edit:period-pending", link: undefined },
		]);
		expect(result.data.items.map((item) => item.type)).toEqual(["work-period"]);
		expect(mocks.loggerWarn).toHaveBeenCalledWith(
			{ error, organizationId: "org-1" },
			"Workday timeline pending time corrections could not be loaded",
		);
		expect(mocks.loggerError).not.toHaveBeenCalled();
	});

	it("logs and continues when pending request sources partially fail", async () => {
		const sourceErrors = [
			{
				sourceType: "absence" as const,
				message: "Absence requests could not be loaded.",
			},
		];
		mocks.getSelfServiceRequests.mockResolvedValue({
			items: [],
			counts: { pending: 0, requiredFixes: 0, recentDecisions: 0, total: 0 },
			sourceErrors,
		});

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		expect(mocks.loggerWarn).toHaveBeenCalledWith(
			{ sourceErrors },
			"Workday timeline request sources partially failed",
		);
		expect(mocks.loggerError).not.toHaveBeenCalled();
	});

	it("returns an unavailable result if a source throws", async () => {
		const error = new Error("database unavailable");
		mocks.shiftFindMany.mockRejectedValue(error);

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			dateParam: "2026-05-03",
		});

		expect(result).toMatchObject({ success: false, error: "Timeline unavailable" });
		if (!result.success) {
			expect(result.selectedDate.dateKey).toBe("2026-05-03");
		}
		expect(mocks.loggerError).toHaveBeenCalledWith(
			{ error },
			"Workday timeline data could not be loaded",
		);
	});
});

describe("isRequestRelevantToSelectedDate", () => {
	it("accepts requests submitted on the selected local date", () => {
		expect(
			isRequestRelevantToSelectedDate(
				createRequest({ submittedAt: new Date("2026-05-02T22:30:00.000Z") }),
				"2026-05-03",
				"Europe/Berlin",
			),
		).toBe(true);
	});

	it("accepts requests whose subtitle contains the selected date key", () => {
		expect(
			isRequestRelevantToSelectedDate(
				createRequest({
					subtitle: "Time correction for 2026-05-03",
					submittedAt: new Date("2026-05-01T08:00:00.000Z"),
				}),
				"2026-05-03",
				"UTC",
			),
		).toBe(true);
	});

	it("accepts requests whose subtitle date range contains the selected date", () => {
		expect(
			isRequestRelevantToSelectedDate(
				createRequest({
					subtitle: "Absence 2026-05-01 to 2026-05-05",
					submittedAt: new Date("2026-04-30T08:00:00.000Z"),
				}),
				"2026-05-03",
				"UTC",
			),
		).toBe(true);
	});

	it("rejects requests unrelated to the selected date", () => {
		expect(
			isRequestRelevantToSelectedDate(
				createRequest({
					subtitle: "Time correction for 2026-05-04",
					submittedAt: new Date("2026-05-04T08:00:00.000Z"),
				}),
				"2026-05-03",
				"UTC",
			),
		).toBe(false);
	});
});

describe("isWorkPeriodRelevantToSelectedDate", () => {
	const selectedDate = {
		startUtc: parseInstant("2026-05-03T00:00:00.000Z"),
		endUtc: parseInstant("2026-05-03T23:59:59.999Z"),
	};

	it("accepts periods that started before the selected day and ended during it", () => {
		expect(
			isWorkPeriodRelevantToSelectedDate(
				{
					startTime: new Date("2026-05-02T22:00:00.000Z"),
					endTime: new Date("2026-05-03T06:00:00.000Z"),
				},
				selectedDate,
			),
		).toBe(true);
	});

	it("accepts active periods that started before the selected day ends", () => {
		expect(
			isWorkPeriodRelevantToSelectedDate(
				{
					startTime: new Date("2026-05-02T22:00:00.000Z"),
					endTime: null,
				},
				selectedDate,
			),
		).toBe(true);
	});

	it("rejects periods that do not overlap the selected day", () => {
		expect(
			isWorkPeriodRelevantToSelectedDate(
				{
					startTime: new Date("2026-05-04T00:00:00.000Z"),
					endTime: new Date("2026-05-04T06:00:00.000Z"),
				},
				selectedDate,
			),
		).toBe(false);
	});
});

function createRequest(
	overrides: Partial<Parameters<typeof isRequestRelevantToSelectedDate>[0]> = {},
) {
	return {
		id: "absence:absence-1",
		sourceType: "absence" as const,
		sourceId: "absence-1",
		organizationId: "org-1",
		employeeId: "employee-1",
		status: "pending" as const,
		submittedAt: new Date("2026-05-03T08:00:00.000Z"),
		resolvedAt: null,
		title: "absence",
		subtitle: "2026-05-03 to 2026-05-03",
		decisionReason: null,
		availableActions: ["view" as const],
		sourceHref: "/absences",
		...overrides,
	};
}

/** A pending time correction on a work period, as Approvals' targeted read returns it. */
function createPendingCorrection(workPeriodId: string): TimeCorrectionOwnRequest {
	return {
		sourceType: "time_correction",
		// The request's own identity, unlike the work period it is about.
		id: `request-on-${workPeriodId}`,
		status: "pending",
		submittedAt: "2026-05-02T08:00:00.000Z",
		resolvedAt: null,
		decisionReason: null,
		actions: ["view", "cancel"],
		href: "/time-tracking",
		facts: { workPeriodId },
	};
}

/** Approved recorded work on the selected day, as the work period read returns it. */
function createWorkPeriod(
	overrides: Partial<{
		id: string;
		startTime: Date;
		endTime: Date | null;
		pendingChanges: string | null;
	}> = {},
) {
	return {
		id: "period-1",
		startTime: new Date("2026-05-03T07:00:00.000Z"),
		endTime: new Date("2026-05-03T11:00:00.000Z"),
		durationMinutes: 240,
		approvalStatus: "approved" as const,
		pendingChanges: null,
		wasAutoAdjusted: false,
		autoAdjustmentReason: null,
		...overrides,
	};
}
