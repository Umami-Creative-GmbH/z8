// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HourlyEarningsData, ReportData } from "@/lib/reports/types";
import { ReportSummaryCards } from "./report-summary-cards";

const page = vi.hoisted(() => ({ language: "en" }));
vi.mock("@tolgee/react", () => ({
	useTolgee: () => ({ getLanguage: () => page.language }),
	useTranslate: () => ({
		t: (_key: string, fallback: string, values: Record<string, unknown> = {}) =>
			fallback.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])),
	}),
}));

afterEach(() => {
	cleanup();
	page.language = "en";
});

function reportData(
	contractType: "fixed" | "hourly",
	hourlyEarnings?: HourlyEarningsData,
): ReportData {
	return {
		employee: { id: "employee-1", name: "Ada", contractType, customFields: [] },
		period: { startDate: "2026-03-01", endDate: "2026-03-31", label: "March 2026" },
		workHours: {
			totalHours: 8,
			totalMinutes: 480,
			workDays: 1,
			averagePerDay: 8,
			byMonth: new Map(),
		},
		absences: {
			totalDays: 0,
			byCategory: new Map(),
			vacation: { approved: 0, pending: 0 },
			sick: { approved: 0, pending: 0 },
			homeOffice: { days: 0, hoursWorked: 0, dateDetails: [] },
			other: { approved: 0, pending: 0 },
		},
		complianceMetrics: { attendancePercentage: 100, overtimeMinutes: 0, underTimeMinutes: 0 },
		hourlyEarnings,
	};
}

const earnings: HourlyEarningsData = {
	totalHours: 8,
	totalEarnings: 200,
	currency: "EUR",
	byRatePeriod: [
		{
			rate: 25,
			currency: "EUR",
			periodStart: "2026-03-01",
			periodEnd: "2026-03-14",
			hours: 8,
			earnings: 200,
		},
	],
};

describe("ReportSummaryCards", () => {
	it("shows earnings for an employee who is fixed now but worked under hourly terms", () => {
		render(<ReportSummaryCards reportData={reportData("fixed", earnings)} />);

		expect(screen.getByText("Total Earnings")).toBeTruthy();
	});

	// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
	it.each([
		{ language: "de", total: "1.234,50 €", rate: "154,31 €" },
		{ language: "en", total: "€1,234.50", rate: "€154.31" },
	])("shows earnings in the page language ($language)", ({ language, total, rate }) => {
		page.language = language;
		const { container } = render(
			<ReportSummaryCards
				reportData={reportData("hourly", { ...earnings, totalEarnings: 1234.5 })}
			/>,
		);

		const text = container.textContent?.replace(/\s/g, " ");
		expect(text).toContain(total);
		expect(text).toContain(`8h @ avg ${rate}/h`);
	});

	it("shows no earnings when no hourly terms were in force", () => {
		render(<ReportSummaryCards reportData={reportData("hourly")} />);

		expect(screen.queryByText("Total Earnings")).toBeNull();
	});
});
