function required<T>(value: T | null | undefined): T {
	if (value === null || value === undefined)
		throw new Error("Missing fixture value");
	return value;
}

import { describe, expect, it } from "vitest";
import { evaluateAbsenceCoverage as evaluatePreviewCoverage } from "@/lib/absences/coverage-evidence";
import { toCoverageLeave } from "@/lib/absences/coworker-leave";
import {
	type AbsenceCoverageInput,
	evaluateAbsenceCoverage,
} from "./absence-coverage";

const input: AbsenceCoverageInput = {
	organizationId: "org",
	employeeId: "requester",
	timezone: "Europe/Berlin",
	coverage: {
		kind: "full_day",
		startDate: "2026-10-19",
		endDate: "2026-10-19",
	},
	shifts: [
		{
			id: "own",
			organizationId: "org",
			employeeId: "requester",
			subareaId: "desk",
			date: "2026-10-19",
			startTime: "09:00",
			endTime: "17:00",
		},
		{
			id: "peer",
			organizationId: "org",
			employeeId: "colleague",
			subareaId: "desk",
			date: "2026-10-19",
			startTime: "09:00",
			endTime: "17:00",
		},
	],
	rules: [
		{
			id: "rule",
			organizationId: "org",
			subareaId: "desk",
			dayOfWeek: "monday",
			startTime: "09:00",
			endTime: "17:00",
			minimumStaffCount: 1,
		},
	],
	absences: [],
};
describe("absence coverage evidence", () => {
	it("keeps an uncovered shift segment unknown while retaining a proven shortfall", () => {
		const result = evaluateAbsenceCoverage({
			...input,
			shifts: input.shifts.slice(0, 1),
			rules: [{ ...required(input.rules[0]), endTime: "12:00" }],
		});
		expect(result).toMatchObject({
			complete: false,
			shortfalls: [
				{
					date: "2026-10-19",
					subareaId: "desk",
					startTime: "09:00",
					endTime: "12:00",
					minimumStaffCount: 1,
					staffCount: 0,
				},
			],
		});
	});
});
it("subtracts approved colleague absences before proving a shortfall", () => {
	expect(
		evaluateAbsenceCoverage({
			...input,
			absences: [
				{
					id: "leave",
					organizationId: "org",
					employeeId: "colleague",
					status: "approved",
					startDate: "2026-10-19",
					endDate: "2026-10-19",
					startPeriod: "full_day",
					endPeriod: "full_day",
					requiresWorkTime: false,
				},
			],
		}),
	).toMatchObject({ complete: true, shortfalls: [{ staffCount: 0 }] });
});
it("does not read hours from a morning marker alone, and counts an incoming overnight shift", () => {
	const partial = {
		id: "leave",
		organizationId: "org",
		employeeId: "colleague",
		status: "approved",
		startDate: "2026-10-19",
		endDate: "2026-10-19",
		startPeriod: "am",
		endPeriod: "am",
		requiresWorkTime: false,
	};
	expect(
		evaluateAbsenceCoverage({ ...input, absences: [partial] }),
	).toMatchObject({ complete: false, shortfalls: [] });
	expect(
		evaluateAbsenceCoverage({
			...input,
			shifts: [
				...input.shifts,
				{
					...required(input.shifts[1]),
					id: "night",
					date: "2026-10-18",
					startTime: "22:00",
					endTime: "10:00",
				},
			],
		}),
	).toEqual({ complete: true, shortfalls: [], limitations: [] });
});
it("counts distinct staff, uses the strongest overlapping rule, and does not import foreign staffing", () => {
	expect(evaluateAbsenceCoverage(input)).toEqual({
		complete: true,
		shortfalls: [],
		limitations: [],
	});
	const result = evaluateAbsenceCoverage({
		...input,
		shifts: [
			...input.shifts,
			{ ...required(input.shifts[1]), id: "duplicate" },
			{
				...required(input.shifts[1]),
				id: "foreign",
				organizationId: "foreign",
				employeeId: "other",
			},
		],
		rules: [
			...input.rules,
			{
				...required(input.rules[0]),
				id: "stronger",
				startTime: "12:00",
				minimumStaffCount: 2,
			},
		],
	});
	expect(result).toMatchObject({
		complete: true,
		shortfalls: [
			{
				startTime: "12:00",
				endTime: "17:00",
				minimumStaffCount: 2,
				staffCount: 1,
			},
		],
	});
});
it.each([
	[
		"half_day_periods",
		{ kind: "half_day_periods", startPeriod: "am", endPeriod: "am" },
		{ startTime: "09:00", endTime: "12:00" },
	],
	[
		"explicit_partial",
		{
			kind: "explicit_partial",
			startTime: "10:00",
			endTime: "12:00",
			overnight: false,
			wallClockZone: "not_captured",
		},
		{ startTime: "10:00", endTime: "12:00" },
	],
] as const)("assesses only the submitted hours of %s", (_kind, submitted, interval) => {
	expect(
		evaluateAbsenceCoverage({
			...input,
			coverage: { ...submitted, startDate: "2026-10-19", endDate: "2026-10-19" },
			shifts: input.shifts.slice(0, 1),
		}),
	).toEqual({
		complete: true,
		limitations: [],
		shortfalls: [
			{
				date: "2026-10-19",
				shiftDate: "2026-10-19",
				subareaId: "desk",
				subareaName: "desk",
				minimumStaffCount: 1,
				staffCount: 0,
				...interval,
			},
		],
	});
});
it("is clear when the request misses the requester's published shift of that day", () => {
	expect(
		evaluateAbsenceCoverage({
			...input,
			coverage: {
				kind: "explicit_partial",
				startDate: "2026-10-19",
				endDate: "2026-10-19",
				startTime: "18:00",
				endTime: "20:00",
				overnight: false,
				wallClockZone: "not_captured",
			},
		}),
	).toEqual({ complete: true, shortfalls: [], limitations: [] });
});
it("names missing and partial rules, unreadable times and unverified leave apart", () => {
	const rule = required(input.rules[0]);
	expect(evaluateAbsenceCoverage({ ...input, rules: [] }).limitations).toEqual([
		"coverage_rule_missing",
	]);
	expect(
		evaluateAbsenceCoverage({ ...input, rules: [{ ...rule, endTime: "12:00" }] }).limitations,
	).toEqual(["coverage_rule_gap"]);
	expect(
		evaluateAbsenceCoverage({ ...input, rules: [rule, { ...rule, startTime: "late" }] })
			.limitations,
	).toEqual(["staffing_times_unsupported"]);
	expect(evaluateAbsenceCoverage({ ...input, shifts: [] }).limitations).toEqual([
		"published_shifts_not_verified",
	]);
});
it("keeps a shortfall the roster alone proves when leave could not be read", () => {
	const rule = { ...required(input.rules[0]), minimumStaffCount: 2 };
	expect(evaluateAbsenceCoverage({ ...input, rules: [rule], leaveUnread: true })).toMatchObject({
		complete: false,
		shortfalls: [{ staffCount: 1, minimumStaffCount: 2 }],
		limitations: ["colleague_absence_coverage_unverified"],
	});
});
it("finds the same shortfall as the requester's preview for the same evidence", () => {
	const friday = "2026-10-23";
	const staff = ["requester", "a", "b", "c"].map((employeeId) => ({
		...required(input.shifts[0]),
		id: employeeId,
		employeeId,
		date: friday,
	}));
	const rule = {
		...required(input.rules[0]),
		dayOfWeek: "friday" as const,
		subareaName: "Front desk",
		minimumStaffCount: 3,
	};
	const leave = {
		id: "leave",
		organizationId: "org",
		employeeId: "a",
		status: "approved",
		startDate: friday,
		endDate: friday,
		startPeriod: "am",
		endPeriod: "am",
		requiresWorkTime: false,
		recorded: { startAt: `${friday}T14:00:00Z`, endAt: `${friday}T16:00:00Z` },
	};
	const inbox = evaluateAbsenceCoverage({
		...input,
		coverage: { kind: "full_day", startDate: friday, endDate: friday },
		shifts: staff,
		rules: [rule],
		absences: [leave, { ...leave, id: "foreign", organizationId: "foreign", employeeId: "b" }],
	});
	const preview = evaluatePreviewCoverage({
		timezone: "Europe/Berlin",
		request: { startDate: friday, endDate: friday },
		requesterEmployeeId: "requester",
		requesterShifts: staff.slice(0, 1),
		publishedShifts: staff,
		rules: [rule],
		leave: toCoverageLeave([leave]),
	}).coverage;
	expect(inbox.shortfalls).toEqual([
		expect.objectContaining({
			date: friday,
			startTime: "14:00",
			endTime: "16:00",
			staffCount: 2,
			minimumStaffCount: 3,
		}),
	]);
	expect(inbox.complete).toBe(true);
	expect(
		preview.risks.map(({ staffCountAfterAbsence, ...risk }) => ({
			...risk,
			staffCount: staffCountAfterAbsence,
		})),
	).toEqual(inbox.shortfalls);
});it("does not assume no rules, missing shifts, pending leave or invalid clock values are clear", () => {
	expect(evaluateAbsenceCoverage({ ...input, rules: [] })).toMatchObject({
		complete: false,
	});
	expect(evaluateAbsenceCoverage({ ...input, shifts: [] })).toMatchObject({
		complete: false,
	});
	expect(
		evaluateAbsenceCoverage({
			...input,
			shifts: [{ ...required(input.shifts[0]), startTime: "invalid" }],
		}),
	).toMatchObject({ complete: false, shortfalls: [] });
	expect(
		evaluateAbsenceCoverage({
			...input,
			absences: [
				{
					id: "pending",
					organizationId: "org",
					employeeId: "colleague",
					status: "pending",
					startDate: "2026-10-19",
					endDate: "2026-10-19",
					startPeriod: "full_day",
					endPeriod: "full_day",
					requiresWorkTime: false,
				},
			],
		}),
	).toMatchObject({ complete: false, shortfalls: [] });
});
it("does not omit coverage rules that spill from the preceding day", () => {
	const previousNight = {
		id: "night-rule",
		organizationId: "org",
		subareaId: "desk",
		dayOfWeek: "sunday" as const,
		startTime: "22:00",
		endTime: "10:00",
		minimumStaffCount: 2,
	};
	expect(
		evaluateAbsenceCoverage({
			...input,
			rules: [...input.rules, previousNight],
		}),
	).toMatchObject({ complete: false, shortfalls: [] });
});
