import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type {
	AbsenceOwnRequest,
	TimeCorrectionOwnRequest,
} from "@/lib/self-service-requests/own-request";

const source = readFileSync(
	fileURLToPath(new URL("./workday-timeline-data.ts", import.meta.url)),
	"utf8",
);

const mocks = vi.hoisted(() => ({
	workPeriodFindMany: vi.fn(),
	shiftFindMany: vi.fn(),
	absenceFindMany: vi.fn(),
	listAbsenceOwnRequests: vi.fn(),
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

// Approvals' targeted read of the employee's own pending time corrections (#2238).
vi.mock("@/lib/approvals/server/own-time-corrections", () => ({
	findOwnPendingTimeCorrections: mocks.findOwnPendingTimeCorrections,
}));

vi.mock("@/lib/absences/own-request-source", () => ({
	listAbsenceOwnRequests: mocks.listAbsenceOwnRequests,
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
		mocks.listAbsenceOwnRequests.mockReset();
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
		mocks.listAbsenceOwnRequests.mockResolvedValue([]);
	});

	it("loads all timeline sources for the selected employee and organization", async () => {
		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "America/New_York",
			locale: "en",
			dateParam: "2026-05-03",
			now: new Date("2026-05-03T12:00:00.000Z"),
		});

		expect(result.success).toBe(true);
		expect(mocks.workPeriodFindMany).toHaveBeenCalledTimes(1);
		expect(mocks.shiftFindMany).toHaveBeenCalledTimes(1);
		expect(mocks.absenceFindMany).toHaveBeenCalledTimes(1);
		// Absence requests are the only requests tied to a working day: expense reports and compliance
		// exceptions are not (#1979), nor earlier expense claims; a pending time correction is its work
		// period's warning (#2234).
		expect(mocks.listAbsenceOwnRequests).toHaveBeenCalledWith({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: parseInstant("2026-05-03T12:00:00Z"),
		});
	});

	it("scopes DB source queries to the selected employee and organization", async () => {
		await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			locale: "en",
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

	it("filters pending absence requests to the selected workday before normalization", async () => {
		mocks.listAbsenceOwnRequests.mockResolvedValue([
			createRequest({
				id: "current-day-submitted",
				submittedAt: "2026-05-03T08:00:00Z",
				facts: { categoryName: "Vacation", startDate: "2026-06-01", endDate: "2026-06-02" },
			}),
			createRequest({
				id: "current-day-in-range",
				submittedAt: "2026-05-01T08:00:00Z",
				facts: { categoryName: "Vacation", startDate: "2026-05-02", endDate: "2026-05-04" },
			}),
			createRequest({
				id: "other-day",
				submittedAt: "2026-05-04T08:00:00Z",
				facts: { categoryName: "Vacation", startDate: "2026-05-04", endDate: "2026-05-04" },
			}),
		]);

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			locale: "en",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.items.map((item) => item.id).sort()).toEqual([
				"pending-request:absence:current-day-in-range",
				"pending-request:absence:current-day-submitted",
			]);
		}
	});

	it("shows only pending absence requests, never decided or cancelled ones", async () => {
		mocks.listAbsenceOwnRequests.mockResolvedValue([
			createRequest({ id: "absence-pending" }),
			createRequest({ id: "absence-approved", status: "approved" }),
			createRequest({ id: "absence-rejected", status: "rejected" }),
			createRequest({ id: "absence-cancelled", status: "cancelled" }),
		]);

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			locale: "en",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.items.map((item) => item.id)).toEqual([
				"pending-request:absence:absence-pending",
			]);
		}
		const [{ pendingRequests }] = mocks.normalizeWorkdayTimeline.mock.lastCall ?? [{}];
		expect(pendingRequests).toEqual([
			{
				id: "absence:absence-pending",
				sourceType: "absence",
				status: "pending",
				categoryName: "Vacation",
				startDate: "2026-05-03",
				endDate: "2026-05-03",
				submittedAt: new Date("2026-05-03T08:00:00.000Z"),
				sourceHref: "/absences",
			},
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
			locale: "en",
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
			locale: "en",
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

	it("logs and renders the day without pending absences when the absence read fails", async () => {
		const error = new Error("absence requests unavailable");
		mocks.listAbsenceOwnRequests.mockRejectedValue(error);
		mocks.workPeriodFindMany.mockResolvedValue([createWorkPeriod()]);

		const result = await getWorkdayTimelineData({
			employeeId: "employee-1",
			organizationId: "org-1",
			timezone: "UTC",
			locale: "en",
			dateParam: "2026-05-03",
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.items.map((item) => item.type)).toEqual(["work-period"]);
		expect(mocks.loggerWarn).toHaveBeenCalledWith(
			{ error, organizationId: "org-1" },
			"Workday timeline pending absence requests could not be loaded",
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
			locale: "en",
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
	const elsewhere = { categoryName: "Vacation", startDate: "2026-06-01", endDate: "2026-06-02" };

	it("accepts requests submitted on the selected local date", () => {
		expect(
			isRequestRelevantToSelectedDate(
				createRequest({ submittedAt: "2026-05-02T22:30:00Z", facts: elsewhere }),
				"2026-05-03",
				"Europe/Berlin",
			),
		).toBe(true);
	});

	it("accepts requests whose inclusive range contains the selected date", () => {
		for (const selected of ["2026-05-01", "2026-05-03", "2026-05-05"]) {
			expect(
				isRequestRelevantToSelectedDate(
					createRequest({
						submittedAt: "2026-04-30T08:00:00Z",
						facts: { categoryName: "Vacation", startDate: "2026-05-01", endDate: "2026-05-05" },
					}),
					selected,
					"UTC",
				),
			).toBe(true);
		}
	});

	it("rejects requests unrelated to the selected date", () => {
		expect(
			isRequestRelevantToSelectedDate(
				createRequest({ submittedAt: "2026-05-02T22:30:00Z", facts: elsewhere }),
				// The UTC day of the submission, which is not the viewer's.
				"2026-05-02",
				"Europe/Berlin",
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

/** A pending absence request on the selected day, as the Absences source lists it. */
function createRequest(overrides: Partial<AbsenceOwnRequest> = {}): AbsenceOwnRequest {
	return {
		sourceType: "absence",
		id: "absence-1",
		status: "pending",
		submittedAt: "2026-05-03T08:00:00Z",
		resolvedAt: null,
		decisionReason: null,
		actions: ["cancel", "view"],
		href: "/absences",
		facts: { categoryName: "Vacation", startDate: "2026-05-03", endDate: "2026-05-03" },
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
