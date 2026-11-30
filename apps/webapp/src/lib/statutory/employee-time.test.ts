import { describe, expect, it } from "vitest";
import type { EmploymentPeriodSnapshot } from "@/lib/contracts/resolve-contract";
import { instantFromDate, parseInstant } from "@/lib/datetime/temporal-core";
import { type EmployeeTime, employeeTime } from "@/lib/engagement/engagement-stints";
import { clipRecordToEmployeeTime } from "@/lib/engagement/payroll-scope";
import { employeeWorkRows } from "./employee-time";

const ZONE = "Europe/Berlin";

const stint = (
	engagementKind: "employee" | "contractor",
	startedAt: string | null,
	endedAt: string | null,
): EmploymentPeriodSnapshot => ({
	id: `${engagementKind}-${startedAt}`,
	employeeId: "e1",
	status: endedAt ? "closed" : "open",
	startedAt: startedAt ? parseInstant(startedAt) : null,
	startProvenance: startedAt ? "recorded" : "unknown",
	endedAt: endedAt ? parseInstant(endedAt) : null,
	createdAt: parseInstant("2026-01-01T00:00:00Z"),
	engagementKind,
});

const timeOf = (
	periods: readonly EmploymentPeriodSnapshot[],
	employeeEngagementKind: "employee" | "contractor" = "employee",
) => employeeTime(new Map([["e1", { periods, employeeEngagementKind }]]), new Map(), ZONE);

const row = (start: string, end: string | null, extra: { isActive?: boolean } = {}) => ({
	employeeId: "e1",
	startTime: new Date(start),
	endTime: end ? new Date(end) : null,
	durationMinutes: end ? (Date.parse(end) - Date.parse(start)) / 60_000 : null,
	...extra,
});

// Contractor from noon on the 10th until noon on the 20th of March 2026, an employee around it.
const CONVERTED = [
	stint("employee", "2026-01-01T00:00:00Z", "2026-03-10T12:00:00Z"),
	stint("contractor", "2026-03-10T12:00:00Z", "2026-03-20T12:00:00Z"),
	stint("employee", "2026-03-20T12:00:00Z", null),
];

describe("employeeWorkRows", () => {
	it("keeps the work of employee stints, drops a contractor's and cuts what runs across", () => {
		const before = row("2026-03-09T08:00:00Z", "2026-03-09T16:00:00Z");
		const untilNoon = row("2026-03-10T08:00:00Z", "2026-03-10T12:00:00Z");
		const contractor = row("2026-03-15T08:00:00Z", "2026-03-15T16:00:00Z");
		const after = row("2026-03-21T08:00:00Z", "2026-03-21T16:00:00Z");
		const across = row("2026-03-10T08:00:00Z", "2026-03-10T16:00:00Z");
		const rows = employeeWorkRows(timeOf(CONVERTED), [
			before,
			untilNoon,
			across,
			contractor,
			after,
		]);
		expect(rows.slice(0, 2)).toEqual([before, untilNoon]);
		expect(rows[2]).toMatchObject({
			startTime: across.startTime,
			endTime: new Date("2026-03-10T12:00:00Z"),
			durationMinutes: 240,
		});
		expect(rows.slice(3)).toEqual([after]);
	});

	it("gives a running clock-in to the stint it started in", () => {
		const running = (start: string) => row(start, null, { isActive: true });
		expect(
			employeeWorkRows(timeOf(CONVERTED), [
				running("2026-03-10T11:59:00Z"),
				running("2026-03-10T12:00:00Z"),
				running("2026-03-20T12:00:00Z"),
			]).map(({ startTime }) => startTime.toISOString()),
		).toEqual(["2026-03-10T11:59:00.000Z", "2026-03-20T12:00:00.000Z"]);
	});

	it("takes the employee's own kind without stints", () => {
		const work = row("2026-03-15T08:00:00Z", "2026-03-15T16:00:00Z");
		expect(employeeWorkRows(timeOf([]), [work])).toEqual([work]);
		expect(employeeWorkRows(timeOf([], "contractor"), [work])).toEqual([]);
	});

	it("reads every row as it is clipped one by one, around every start and end of a stint", () => {
		const open = [stint("contractor", null, "2026-03-10T12:00:00Z"), ...CONVERTED.slice(2)];
		const instants = [...CONVERTED, ...open]
			.flatMap(({ startedAt, endedAt }) => [startedAt, endedAt])
			.flatMap((at) => (at ? [at.epochMilliseconds] : []))
			.flatMap((at) => [-3_600_000, -60_000, -1, 0, 1, 60_000, 3_600_000].map((by) => at + by));
		for (const periods of [CONVERTED, open]) {
			const time = timeOf(periods);
			for (const start of instants) {
				for (const end of [...instants.filter((at) => at >= start), null]) {
					const work = {
						employeeId: "e1",
						startTime: new Date(start),
						endTime: end === null ? null : new Date(end),
						durationMinutes: end === null ? null : Math.floor((end - start) / 60_000),
						isActive: end === null,
					};
					const clipped = clipRecordToEmployeeTime(time, "e1", {
						startAt: instantFromDate(work.startTime),
						endAt: work.endTime && instantFromDate(work.endTime),
						durationMinutes: work.durationMinutes,
					});
					expect(
						employeeWorkRows(time, [work]).map(({ startTime, endTime }) => [
							startTime.getTime(),
							endTime?.getTime() ?? null,
						]),
					).toEqual(
						clipped
							? [[clipped.startAt.epochMilliseconds, clipped.endAt?.epochMilliseconds ?? null]]
							: [],
					);
				}
			}
		}
	});

	it("asks whose time it is once for all work between two changes", () => {
		const time = timeOf(CONVERTED);
		let asked = 0;
		const counting: EmployeeTime = {
			...time,
			within: (employeeId, window) => {
				asked += 1;
				return time.within(employeeId, window);
			},
		};
		const rows = Array.from({ length: 300 }, (_, index) => {
			const start = Date.parse("2026-01-02T08:00:00Z") + index * 86_400_000;
			return row(new Date(start).toISOString(), new Date(start + 7_200_000).toISOString());
		});
		expect(employeeWorkRows(counting, rows)).toHaveLength(290);
		// Before, during and after the contractor stint.
		expect(asked).toBe(3);
	});
});
