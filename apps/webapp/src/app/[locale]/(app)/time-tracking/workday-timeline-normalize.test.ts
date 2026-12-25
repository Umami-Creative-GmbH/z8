import { describe, expect, it } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type { SelectedWorkdayDate } from "./workday-timeline.types";
import {
	type NormalizeWorkdayTimelineInput,
	normalizeWorkdayTimeline,
} from "./workday-timeline-normalize";

const selectedDate: SelectedWorkdayDate = {
	dateKey: "2026-05-03",
	todayDateKey: "2026-05-03",
	previousDateKey: "2026-05-02",
	nextDateKey: "2026-05-04",
	label: "May 3, 2026",
	startUtc: parseInstant("2026-05-02T22:00:00.000Z"),
	endUtc: parseInstant("2026-05-03T21:59:59.999Z"),
};

describe("normalizeWorkdayTimeline", () => {
	it("orders day warnings and all-day context before timed timeline items", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-1",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: new Date("2026-05-03T15:00:00.000Z"),
					durationMinutes: 480,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [
				{
					id: "shift-1",
					date: "2026-05-03",
					startTime: "08:00",
					endTime: "16:00",
					status: "published",
					notes: "Front desk",
				},
			],
			absences: [
				{
					id: "absence-1",
					startDate: "2026-05-03",
					endDate: "2026-05-03",
					startPeriod: "morning",
					endPeriod: "morning",
					status: "approved",
					categoryName: "Doctor appointment",
					categoryColor: "#2563eb",
				},
			],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items.map((item) => item.type)).toEqual(["absence", "shift", "work-period"]);
		expect(result.hasScheduledContext).toBe(true);
		expect(result.hasRecordedActivity).toBe(true);
	});

	it("does not flag today's live session as a missing clock-out", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-live",
					// 00:30 Berlin on the selected day, which is today.
					startTime: new Date("2026-05-02T22:30:00.000Z"),
					endTime: null,
					durationMinutes: null,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.dayWarnings).toEqual([]);
	});

	it("adds warning rows for pending edits, a period left open since an earlier day, and auto adjustments", () => {
		const result = normalizeWorkdayTimeline({
			// Viewed the day after: the period is still open, so a clock-out is missing.
			selectedDate: { ...selectedDate, todayDateKey: "2026-05-04" },
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-pending",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: null,
					durationMinutes: null,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: true,
					autoAdjustmentReason: {
						breakInsertedMinutes: 30,
						regulationName: "Default break policy",
						originalDurationMinutes: 510,
					},
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [],
			// A requested change on work that already counts: My Requests lists its correction.
			workPeriodsWithListedCorrection: new Set(["period-pending"]),
		});

		expect(result.dayWarnings.map((warning) => warning.id)).toEqual([
			"warning:pending-edit:period-pending",
			"warning:missing-clock-out:period-pending",
			"warning:auto-adjusted:period-pending",
		]);
		expect(result.dayWarnings[0].link).toEqual({
			label: "Review request",
			labelKey: "timeTracking.timeline.link.reviewRequest",
			href: "/my-requests?request=time_correction%3Aperiod-pending",
		});
	});

	it("does not link a pending change that My Requests does not list", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-unlisted",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: new Date("2026-05-03T11:00:00.000Z"),
					durationMinutes: 240,
					approvalStatus: "approved",
					pendingChanges: '{"reason":"corrected clock out"}',
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.dayWarnings.map(({ id, link }) => ({ id, link }))).toEqual([
			{ id: "warning:pending-edit:period-unlisted", link: undefined },
		]);
	});

	it("gives fixed copy translation keys and keeps user content unkeyed", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "done",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: new Date("2026-05-03T11:00:00.000Z"),
					durationMinutes: 240,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
				{
					id: "running",
					startTime: new Date("2026-05-03T12:00:00.000Z"),
					endTime: null,
					durationMinutes: null,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [
				{
					id: "absence-1",
					startDate: "2026-05-01",
					endDate: "2026-05-03",
					startPeriod: "full_day",
					endPeriod: "am",
					status: "pending",
					categoryName: "Urlaub",
					categoryColor: null,
				},
			],
			pendingRequests: [
				{
					id: "absence:req-1",
					sourceType: "absence",
					status: "pending",
					categoryName: "",
					startDate: "2026-05-01",
					endDate: "2026-05-03",
					submittedAt: new Date("2026-05-03T08:00:00.000Z"),
					sourceHref: "/absences",
				},
			],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items).toEqual([
			expect.objectContaining({
				id: "absence:absence-1",
				title: "Urlaub",
				subtitle: "Morning",
				subtitleKey: "timeTracking.timeline.absence.morning",
				badge: "Pending",
				badgeKey: "timeTracking.timeline.status.pending",
			}),
			expect.objectContaining({
				id: "work-period:done",
				title: "Recorded work",
				titleKey: "timeTracking.timeline.workPeriod.title",
				badge: "Approved",
				badgeKey: "timeTracking.timeline.status.approved",
			}),
			expect.objectContaining({
				id: "pending-request:absence:req-1",
				titleKey: "timeTracking.timeline.request.absence.title",
				subtitleKey: "timeTracking.timeline.request.absence.dateRange",
				subtitleParams: { startDate: "2026-05-01", endDate: "2026-05-03" },
			}),
			expect.objectContaining({
				id: "work-period:running",
				badge: "Active",
				badgeKey: "timeTracking.timeline.status.active",
			}),
		]);
		expect(result.items[0]).not.toHaveProperty("titleKey");
	});

	it("does not send pending manual work or a pending policy clock-out to My Requests, which has no request for them", () => {
		// The shapes the manual entry and policy clock-out writers store (as text).
		const manualEntry = JSON.stringify({
			ordinarySubmission: {
				submissionId: "10000000-0000-4000-8000-000000000001",
				kind: "manual_time_submission",
			},
			originalStartTime: "2026-05-03T07:00:00.000Z",
			originalEndTime: "2026-05-03T11:00:00.000Z",
			originalDurationMinutes: 240,
			requestedAt: "2026-05-03T11:05:00.000Z",
			requestedBy: "user-1",
			reason: "Forgot to clock in",
			isManualEntry: true,
		});
		const policyClockOut = JSON.stringify({
			originalStartTime: "2026-05-03T12:00:00.000Z",
			originalEndTime: "2026-05-03T15:00:00.000Z",
			originalDurationMinutes: 180,
			requestedAt: "2026-05-03T15:00:00.000Z",
			requestedBy: "user-1",
			isNewClockOut: true,
			ordinarySubmission: {
				submissionId: "10000000-0000-4000-8000-000000000002",
				kind: "policy_clock_out",
			},
		});
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-manual",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: new Date("2026-05-03T11:00:00.000Z"),
					durationMinutes: 240,
					approvalStatus: "pending",
					pendingChanges: manualEntry,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
				{
					id: "period-clock-out",
					startTime: new Date("2026-05-03T12:00:00.000Z"),
					endTime: new Date("2026-05-03T15:00:00.000Z"),
					durationMinutes: 180,
					approvalStatus: "pending",
					pendingChanges: policyClockOut,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.dayWarnings.map((warning) => warning.id)).toEqual([
			"warning:pending-edit:period-manual",
			"warning:pending-edit:period-clock-out",
		]);
		expect(result.dayWarnings.map((warning) => warning.link)).toEqual([undefined, undefined]);
	});

	it("carries each work entry's own work period id", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-1",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: new Date("2026-05-03T11:00:00.000Z"),
					durationMinutes: 240,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items).toMatchObject([{ type: "work-period", workPeriodId: "period-1" }]);
	});

	it("keeps day warning summaries out of timeline items", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate: { ...selectedDate, todayDateKey: "2026-05-04" },
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "period-pending",
					startTime: new Date("2026-05-03T07:00:00.000Z"),
					endTime: null,
					durationMinutes: null,
					approvalStatus: "pending",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.dayWarnings.map((warning) => warning.id)).toEqual([
			"warning:pending-edit:period-pending",
			"warning:missing-clock-out:period-pending",
		]);
		expect(result.items.map((item) => item.type)).toEqual(["work-period"]);
	});

	it("rolls overnight shift end times into the next day", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [],
			shifts: [
				{
					id: "night-shift",
					date: "2026-05-03",
					startTime: "22:00",
					endTime: "06:00",
					status: "published",
					notes: null,
				},
			],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items[0]).toMatchObject({
			startTime: new Date("2026-05-03T20:00:00.000Z"),
			endTime: new Date("2026-05-04T04:00:00.000Z"),
		});
	});

	it("resolves shift wall times in the organization's zone, not the viewer's", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "America/New_York",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [],
			shifts: [
				{
					id: "night-shift",
					date: "2026-05-03",
					startTime: "22:00",
					endTime: "06:00",
					status: "published",
					notes: null,
				},
			],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items[0]).toMatchObject({
			startTime: new Date("2026-05-03T20:00:00.000Z"),
			endTime: new Date("2026-05-04T04:00:00.000Z"),
			startLabel: "22:00",
			endLabel: "06:00",
		});
	});

	it("formats shift labels with the selected time format", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			timeFormat: "12h",
			workPeriods: [],
			shifts: [
				{
					id: "shift-1",
					date: "2026-05-03",
					startTime: "08:00",
					endTime: "16:00",
					status: "published",
					notes: null,
				},
			],
			absences: [],
			pendingRequests: [],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items[0]).toMatchObject({
			id: "shift:shift-1",
			startLabel: "8:00 AM",
			endLabel: "4:00 PM",
		});
	});

	it("orders same-start timed items by type priority then id", () => {
		const sameStart = new Date("2026-05-03T08:00:00.000Z");
		const input: NormalizeWorkdayTimelineInput = {
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [
				{
					id: "z-period",
					startTime: sameStart,
					endTime: new Date("2026-05-03T12:00:00.000Z"),
					durationMinutes: 240,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [
				{
					id: "b-shift",
					date: "2026-05-03",
					startTime: "10:00",
					endTime: "18:00",
					status: "published",
					notes: null,
				},
				{
					id: "a-shift",
					date: "2026-05-03",
					startTime: "10:00",
					endTime: "18:00",
					status: "published",
					notes: null,
				},
			],
			absences: [],
			pendingRequests: [
				{
					id: "absence:a-request",
					sourceType: "absence",
					status: "pending",
					categoryName: "",
					startDate: "2026-05-03",
					endDate: "2026-05-03",
					submittedAt: sameStart,
					sourceHref: "/absences",
				},
			],
			workPeriodsWithListedCorrection: new Set(),
		};

		const result = normalizeWorkdayTimeline(input);

		expect(result.items.map((item) => item.id)).toEqual([
			"shift:a-shift",
			"shift:b-shift",
			"work-period:z-period",
			"pending-request:absence:a-request",
		]);
	});

	it("keeps only pending requests for the workday timeline", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			workPeriods: [],
			shifts: [],
			absences: [],
			pendingRequests: [
				{
					id: "absence:req-1",
					sourceType: "absence",
					status: "pending",
					categoryName: "",
					startDate: "2026-05-03",
					endDate: "2026-05-03",
					submittedAt: new Date("2026-05-03T08:00:00.000Z"),
					sourceHref: "/absences",
				},
				{
					id: "absence:req-2",
					sourceType: "absence",
					status: "cancelled",
					categoryName: "",
					startDate: "2026-05-03",
					endDate: "2026-05-03",
					submittedAt: new Date("2026-05-03T08:00:00.000Z"),
					sourceHref: "/absences",
				},
			],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({
			id: "pending-request:absence:req-1",
			type: "pending-request",
			sourceType: "absence",
		});
	});

	it("formats work periods and pending requests with the selected time format", () => {
		const result = normalizeWorkdayTimeline({
			selectedDate,
			timezone: "Europe/Berlin",
			organizationTimezone: "Europe/Berlin",
			locale: "en",
			timeFormat: "12h",
			workPeriods: [
				{
					id: "period-1",
					startTime: new Date("2026-05-03T12:05:00.000Z"),
					endTime: new Date("2026-05-03T14:30:00.000Z"),
					durationMinutes: 145,
					approvalStatus: "approved",
					pendingChanges: null,
					wasAutoAdjusted: false,
					autoAdjustmentReason: null,
				},
			],
			shifts: [],
			absences: [],
			pendingRequests: [
				{
					id: "absence:req-1",
					sourceType: "absence",
					status: "pending",
					categoryName: "",
					startDate: "2026-05-03",
					endDate: "2026-05-03",
					submittedAt: new Date("2026-05-03T08:00:00.000Z"),
					sourceHref: "/absences",
				},
			],
			workPeriodsWithListedCorrection: new Set(),
		});

		expect(result.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "work-period:period-1",
					startLabel: "2:05 PM",
					endLabel: "4:30 PM",
				}),
				expect.objectContaining({
					id: "pending-request:absence:req-1",
					startLabel: "10:00 AM",
				}),
			]),
		);
	});
});
