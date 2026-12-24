import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findManyOrganizationsMock = vi.fn();
const getVacationAllowanceMock = vi.fn();
const calculateAnnualCarryoverMock = vi.fn();
const accrueVacationPeriodsMock = vi.fn();
const accrueDueVacationPeriodsMock = vi.fn();
const expireCarryoverDaysMock = vi.fn();
const { logInfo, logError, carryoverRuns } = vi.hoisted(() => ({
	logInfo: vi.fn(),
	logError: vi.fn(),
	/** The completed `vacation_carryover_run` rows, as `<organization>:<source year>`. */
	carryoverRuns: new Set<string>(),
}));

vi.mock("@/db", () => ({
	db: {
		query: {
			organization: {
				findMany: findManyOrganizationsMock,
			},
		},
	},
}));

vi.mock("@/lib/query/vacation.queries", () => ({
	getVacationAllowance: getVacationAllowanceMock,
}));

vi.mock("@/lib/absences/vacation-accrual", () => ({
	accrueVacationPeriods: accrueVacationPeriodsMock,
	accrueDueVacationPeriods: accrueDueVacationPeriodsMock,
}));

vi.mock("@/lib/absences/vacation.service", () => ({
	calculateAnnualCarryover: calculateAnnualCarryoverMock,
	expireCarryoverDays: expireCarryoverDaysMock,
}));

vi.mock("@/lib/absences/vacation-carryover-run", () => ({
	claimVacationCarryoverRun: async (organizationId: string, fromYear: number) =>
		carryoverRuns.has(`${organizationId}:${fromYear}`)
			? null
			: { organizationId, fromYear, claimId: "claim" },
	releaseVacationCarryoverRun: async () => {},
	hasCompletedVacationCarryoverRun: async (organizationId: string, fromYear: number) =>
		carryoverRuns.has(`${organizationId}:${fromYear}`),
	completeVacationCarryoverRun: async (claim: { organizationId: string; fromYear: number }) => {
		carryoverRuns.add(`${claim.organizationId}:${claim.fromYear}`);
	},
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => ({
		info: logInfo,
		error: logError,
	}),
}));

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-01-02T10:00:00.000Z"));
	findManyOrganizationsMock.mockReset();
	getVacationAllowanceMock.mockReset();
	calculateAnnualCarryoverMock.mockReset();
	accrueVacationPeriodsMock.mockReset();
	accrueDueVacationPeriodsMock.mockReset();
	expireCarryoverDaysMock.mockReset();
	logInfo.mockReset();
	logError.mockReset();
	carryoverRuns.clear();
	getVacationAllowanceMock.mockResolvedValue({
		allowCarryover: true,
		accrualType: "monthly",
	});
	calculateAnnualCarryoverMock.mockResolvedValue({
		organizationId: "org-1",
		fromYear: 2025,
		toYear: 2026,
		processedAt: new Date("2026-01-01T00:00:00.000Z"),
		employeesProcessed: 0,
		totalDaysCarriedOver: 0,
		results: [],
		errors: [],
	});
	accrueVacationPeriodsMock.mockResolvedValue({
		employeesProcessed: 1,
		totalDaysAccrued: 2.5,
		rowsWritten: 1,
		skippedEmployees: [],
	});
	accrueDueVacationPeriodsMock.mockResolvedValue({
		employeesProcessed: 1,
		totalDaysAccrued: 2.5,
		rowsWritten: 1,
		skippedEmployees: [],
		year: 2026,
		throughMonth: 1,
	});
	expireCarryoverDaysMock.mockResolvedValue({
		employeesAffected: 0,
		daysExpired: 0,
		details: [],
	});
});

afterEach(() => vi.useRealTimers());

describe("runAnnualCarryover calendar-year scheduling", () => {
	const EXISTING = new Date("2024-05-01T00:00:00.000Z");
	async function runAt(instant: string) {
		vi.setSystemTime(new Date(instant));
		const { runAnnualCarryover } = await import("./carryover-automation");
		return runAnnualCarryover();
	}
	const carriedOver = () =>
		calculateAnnualCarryoverMock.mock.calls.map(([organizationId, fromYear]) => [
			organizationId,
			fromYear,
		]);

	it("catches up on January 2 when January 1 was missed, and only once (#2412)", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org", timezone: "UTC", createdAt: EXISTING },
		]);

		await runAt("2026-01-02T00:00:00.000Z");
		expect(carriedOver()).toEqual([["org-1", 2025]]);

		await runAt("2026-01-03T00:00:00.000Z");
		expect(carriedOver()).toEqual([["org-1", 2025]]);
	});

	it("does not run again on the days after a normal January 1 run (#2412)", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org", timezone: "UTC", createdAt: EXISTING },
		]);

		await runAt("2026-01-01T00:00:00.000Z");
		await runAt("2026-01-02T00:00:00.000Z");
		await runAt("2026-01-31T00:00:00.000Z");
		expect(carriedOver()).toEqual([["org-1", 2025]]);

		await runAt("2027-01-01T00:00:00.000Z");
		expect(carriedOver()).toEqual([
			["org-1", 2025],
			["org-1", 2026],
		]);
	});

	it("retries only the organization that failed on January 1 (#2412)", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-failed", name: "Failed Org", timezone: "UTC", createdAt: EXISTING },
			{ id: "org-healthy", name: "Healthy Org", timezone: "UTC", createdAt: EXISTING },
		]);
		calculateAnnualCarryoverMock.mockRejectedValueOnce(new Error("Transfer unavailable"));

		const first = await runAt("2026-01-01T00:00:00.000Z");
		expect(first).toMatchObject({
			success: false,
			errors: ["Failed Org: Transfer unavailable"],
		});
		calculateAnnualCarryoverMock.mockClear();

		expect(await runAt("2026-01-02T00:00:00.000Z")).toMatchObject({ success: true });
		expect(carriedOver()).toEqual([["org-failed", 2025]]);
	});

	it("records the year although single employees have problems (#2412)", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org", timezone: "UTC", createdAt: EXISTING },
		]);
		calculateAnnualCarryoverMock.mockResolvedValue({
			employeesProcessed: 0,
			results: [],
			errors: [{ employeeId: "employee-1", error: "Vacation policy missing" }],
		});

		await runAt("2026-01-01T00:00:00.000Z");
		await runAt("2026-01-02T00:00:00.000Z");
		expect(carriedOver()).toEqual([["org-1", 2025]]);
	});

	it.each([
		// The last instant of January 31 and the first of February 1, on both sides of UTC.
		["Pacific/Auckland", "2026-01-31T10:59:59.000Z", "2026-01-31T11:00:00.000Z"],
		["America/Los_Angeles", "2026-02-01T07:59:59.000Z", "2026-02-01T08:00:00.000Z"],
	])("catches up until the end of January in %s (#2412)", async (timezone, last, after) => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Zoned Org", timezone, createdAt: EXISTING },
		]);

		await runAt(after);
		expect(carriedOver()).toEqual([]);
		await runAt(last);
		expect(carriedOver()).toEqual([["org-1", 2025]]);
	});

	it.each([
		["Pacific/Auckland", "2025-12-31T10:59:59.000Z", "2025-12-31T11:00:00.000Z"],
		["America/Los_Angeles", "2026-01-01T07:59:59.000Z", "2026-01-01T08:00:00.000Z"],
	])("starts with January 1 in %s (#2412)", async (timezone, before, first) => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Zoned Org", timezone, createdAt: EXISTING },
		]);
		carryoverRuns.add("org-1:2024");

		await runAt(before);
		expect(carriedOver()).toEqual([]);
		await runAt(first);
		expect(carriedOver()).toEqual([["org-1", 2025]]);
	});

	it("calculates nothing after January and logs the missing record as an error (#2412)", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-missed", name: "Missed Org", timezone: "UTC", createdAt: EXISTING },
			{ id: "org-done", name: "Done Org", timezone: "UTC", createdAt: EXISTING },
			{
				id: "org-new",
				name: "New Org",
				timezone: "UTC",
				createdAt: new Date("2026-01-20T00:00:00.000Z"),
			},
		]);
		carryoverRuns.add("org-done:2025");

		await runAt("2026-02-01T00:00:00.000Z");

		expect(carriedOver()).toEqual([]);
		expect(logError.mock.calls).toEqual([
			[{ organizationId: "org-missed", fromYear: 2025 }, expect.stringContaining("missed")],
		]);
	});

	it("leaves an organization created during the year alone in January (#2412)", async () => {
		// Local January 1 starts at 2025-12-31T23:00Z in Berlin.
		findManyOrganizationsMock.mockResolvedValue([
			{
				id: "org-old",
				name: "Old Org",
				timezone: "Europe/Berlin",
				createdAt: new Date("2025-12-31T22:59:59.000Z"),
			},
			{
				id: "org-new",
				name: "New Org",
				timezone: "Europe/Berlin",
				createdAt: new Date("2025-12-31T23:00:00.000Z"),
			},
		]);

		await runAt("2026-01-10T00:00:00.000Z");

		expect(carriedOver()).toEqual([["org-old", 2025]]);
		expect(logError).not.toHaveBeenCalled();
	});

	it("neither reads nor writes the record for an explicit target year (#2412)", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org", timezone: "UTC", createdAt: EXISTING },
		]);
		carryoverRuns.add("org-1:2024");

		const { runAnnualCarryover } = await import("./carryover-automation");
		await runAnnualCarryover(2024);
		await runAnnualCarryover(2025);

		expect(carriedOver()).toEqual([
			["org-1", 2024],
			["org-1", 2025],
		]);
		expect([...carryoverRuns]).toEqual(["org-1:2024"]);
	});

	it("processes the previous calendar year on January 1", async () => {
		vi.setSystemTime(new Date("2026-01-01T10:00:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org", timezone: "UTC", createdAt: EXISTING },
		]);

		const { runAnnualCarryover } = await import("./carryover-automation");
		await runAnnualCarryover();

		expect(calculateAnnualCarryoverMock).toHaveBeenCalledWith(
			"org-1",
			2025,
			"system-automation",
			"UTC",
			{ organizationId: "org-1", fromYear: 2025, claimId: "claim" },
		);
	});

	it("reports the finished run as job telemetry, without names (#2211)", async () => {
		findManyOrganizationsMock.mockResolvedValue([{ id: "org-1", name: "Calendar Org" }]);

		const { runAnnualCarryover } = await import("./carryover-automation");
		await runAnnualCarryover(2024);

		expect(logInfo).toHaveBeenLastCalledWith(
			{
				jobType: "annual_carryover",
				fromYear: 2024,
				organizationsProcessed: 1,
				successCount: 1,
				errorCount: 0,
				duration: 0,
			},
			"Annual carryover job completed",
		);
	});

	it("uses the organization timezone for January 1 due checks", async () => {
		vi.setSystemTime(new Date("2025-12-31T23:30:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Berlin Org", timezone: "Europe/Berlin", createdAt: EXISTING },
		]);

		const { runAnnualCarryover } = await import("./carryover-automation");
		await runAnnualCarryover();

		expect(calculateAnnualCarryoverMock).toHaveBeenCalledWith(
			"org-1",
			2025,
			"system-automation",
			"Europe/Berlin",
			{ organizationId: "org-1", fromYear: 2025, claimId: "claim" },
		);
	});

	it("treats targetYear as an explicit calendar year override", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org" },
		]);

		const { runAnnualCarryover } = await import("./carryover-automation");
		await runAnnualCarryover(2024);

		expect(calculateAnnualCarryoverMock).toHaveBeenCalledWith(
			"org-1",
			2024,
			"system-automation",
			"UTC",
			undefined,
		);
	});
});

describe("runCarryoverExpiry calendar-year timezone", () => {
	it("passes each organization's timezone to expiry processing", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2025-12-31T23:30:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Berlin Org", timezone: "Europe/Berlin" },
			{ id: "org-2", name: "UTC Org" },
		]);

		const { runCarryoverExpiry } = await import("./carryover-automation");
		await runCarryoverExpiry();

		expect(expireCarryoverDaysMock).toHaveBeenCalledWith(
			"org-1",
			"system-automation",
			expect.any(Date),
			"Europe/Berlin",
		);
		expect(expireCarryoverDaysMock).toHaveBeenCalledWith(
			"org-2",
			"system-automation",
			expect.any(Date),
			"UTC",
		);
	});
});

describe("runVacationAutomation calendar-year scheduling", () => {
	it("runs the annual carryover that is due", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T10:00:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org", createdAt: new Date("2024-05-01T00:00:00.000Z") },
		]);
		getVacationAllowanceMock.mockResolvedValue({
			allowCarryover: true,
			accrualType: "annual",
		});

		const { runVacationAutomation } = await import("./carryover-automation");
		await runVacationAutomation();

		expect(calculateAnnualCarryoverMock).toHaveBeenCalledWith(
			"org-1",
			2025,
			"system-automation",
			"UTC",
			{ organizationId: "org-1", fromYear: 2025, claimId: "claim" },
		);
	});

	it("runs the accrual catch-up for every organization on every day, in its timezone", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-10-13T10:00:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Berlin Org", timezone: "Europe/Berlin", createdAt: new Date() },
			{ id: "org-2", name: "New York Org", timezone: "America/New_York", createdAt: new Date() },
		]);

		const { runVacationAutomation } = await import("./carryover-automation");
		await runVacationAutomation();

		const calls = accrueDueVacationPeriodsMock.mock.calls.map(
			([organizationId, input]) => [
				organizationId,
				input.timezone,
				input.now.toString(),
			],
		);
		expect(calls).toEqual([
			["org-1", "Europe/Berlin", "2026-10-13T10:00:00Z"],
			["org-2", "America/New_York", "2026-10-13T10:00:00Z"],
		]);
		expect(accrueVacationPeriodsMock).not.toHaveBeenCalled();
	});
});

describe("runMonthlyAccrual calendar-year labels", () => {
	it("uses the requested calendar year for accrual", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Calendar Org" },
		]);

		const { runMonthlyAccrual } = await import("./carryover-automation");
		await runMonthlyAccrual(3, 2026);

		expect(accrueVacationPeriodsMock).toHaveBeenCalledWith("org-1", {
			year: 2026,
			months: [3],
		});
		expect(accrueDueVacationPeriodsMock).not.toHaveBeenCalled();
	});

	it("derives implicit month and year from each organization's timezone", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2025-12-31T23:30:00.000Z"));
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-1", name: "Berlin Org", timezone: "Europe/Berlin" },
			{ id: "org-2", name: "New York Org", timezone: "America/New_York" },
		]);

		const { runMonthlyAccrual } = await import("./carryover-automation");
		const result = await runMonthlyAccrual();

		expect(
			accrueDueVacationPeriodsMock.mock.calls.map(
				([organizationId]) => organizationId,
			),
		).toEqual(["org-1", "org-2"]);
		expect(result.month).toBe(1);
		expect(result.year).toBe(2026);
	});
});
describe("employee-effective vacation posting eligibility", () => {
	it.each([null, { accrualType: "annual" }])(
		"accrues assigned employees independently of company default %j",
		async (policy) => {
			findManyOrganizationsMock.mockResolvedValue([
				{ id: "org-assigned", name: "Assigned Org" },
			]);
			getVacationAllowanceMock.mockResolvedValue(policy);

			const { runMonthlyAccrual } = await import("./carryover-automation");
			const result = await runMonthlyAccrual(3, 2026);

			expect(result).toMatchObject({
				success: true,
				organizationsProcessed: 1,
				totalEmployeesProcessed: 1,
				totalDaysAccrued: 2.5,
			});
		},
	);
});
describe("employee-effective carryover eligibility", () => {
	it.each([null, { allowCarryover: false }])(
		"carries assigned employees independently of company default %j",
		async (policy) => {
			findManyOrganizationsMock.mockResolvedValue([
				{ id: "org-assigned", name: "Assigned Org" },
			]);
			getVacationAllowanceMock.mockResolvedValue(policy);
			calculateAnnualCarryoverMock.mockResolvedValue({
				organizationId: "org-assigned",
				fromYear: 2026,
				toYear: 2027,
				employeesProcessed: 1,
				totalDaysCarriedOver: 4,
				results: [],
				errors: [],
			});

			const { runAnnualCarryover } = await import("./carryover-automation");
			const result = await runAnnualCarryover(2026);

			expect(result.results).toEqual([
				{
					organizationId: "org-assigned",
					organizationName: "Assigned Org",
					carryover: expect.objectContaining({
						employeesProcessed: 1,
						totalDaysCarriedOver: 4,
					}),
				},
			]);
		},
	);
});
describe("accrual configuration diagnostics", () => {
	it.each(["missing", "conflict"] as const)(
		"reports %s employees with organization scope while healthy organizations continue",
		async (status) => {
			findManyOrganizationsMock.mockResolvedValue([
				{ id: "org-missing", name: "Missing Org" },
				{ id: "org-healthy", name: "Healthy Org" },
			]);
			const configuration = {
				status,
				periods: [{ startDate: "2026-03-01", endDate: "2026-03-31" }],
			};
			accrueVacationPeriodsMock.mockResolvedValueOnce({
				employeesProcessed: 0,
				totalDaysAccrued: 0,
				rowsWritten: 0,
				skippedEmployees: [{ employeeId: "employee-missing", configuration }],
			});

			const { runMonthlyAccrual } = await import("./carryover-automation");
			const result = await runMonthlyAccrual(3, 2026);

			expect(result).toMatchObject({
				success: true,
				organizationsProcessed: 2,
				totalEmployeesProcessed: 1,
				totalDaysAccrued: 2.5,
				skippedEmployees: [
					{
						organizationId: "org-missing",
						employeeId: "employee-missing",
						configuration,
					},
				],
			});
		},
	);
});

describe("vacation posting failure isolation", () => {
	it("continues accrual after one organization fails", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-failed", name: "Failed Org" },
			{ id: "org-healthy", name: "Healthy Org" },
		]);
		accrueVacationPeriodsMock.mockRejectedValueOnce(
			new Error("Posting unavailable"),
		);
		const { runMonthlyAccrual } = await import("./carryover-automation");
		const result = await runMonthlyAccrual(3, 2026);
		expect(result).toMatchObject({
			success: false,
			organizationsProcessed: 1,
			totalEmployeesProcessed: 1,
			totalDaysAccrued: 2.5,
			skippedEmployees: [],
			errors: ["Failed Org: Posting unavailable"],
		});
	});

	it("continues carryover after one organization fails", async () => {
		findManyOrganizationsMock.mockResolvedValue([
			{ id: "org-failed", name: "Failed Org" },
			{ id: "org-healthy", name: "Healthy Org" },
		]);
		calculateAnnualCarryoverMock.mockRejectedValueOnce(
			new Error("Transfer unavailable"),
		);
		const { runAnnualCarryover } = await import("./carryover-automation");
		const result = await runAnnualCarryover(2026);
		expect(result).toMatchObject({
			success: false,
			organizationsProcessed: 2,
			errors: ["Failed Org: Transfer unavailable"],
			results: [
				{ organizationId: "org-failed", error: "Transfer unavailable" },
				{
					organizationId: "org-healthy",
					carryover: expect.objectContaining({ employeesProcessed: 0 }),
				},
			],
		});
	});
});
