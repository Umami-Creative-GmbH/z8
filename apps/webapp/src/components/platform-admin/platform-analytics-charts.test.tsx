/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlatformAnalyticsData } from "@/lib/platform-analytics/types";

const tMock = vi.fn((_key: string, fallback: string, params?: Record<string, string>) =>
	Object.entries(params ?? {}).reduce(
		(message, [key, value]) => message.replace(`{${key}}`, value),
		fallback,
	),
);

const page = vi.hoisted(() => ({ language: "en" }));

vi.mock("@tolgee/react", () => ({
	useTolgee: () => ({ getLanguage: () => page.language }),
	useTranslate: () => ({ t: tMock }),
}));

vi.mock("next/dynamic", () => ({
	default: () =>
		function DynamicChartMock({
			children,
			data,
		}: {
			children?: React.ReactNode;
			data?: { label: string }[];
		}) {
			return (
				<div data-testid="dynamic-chart" data-labels={data?.map((point) => point.label).join("|")}>
					{children}
				</div>
			);
		},
}));

vi.mock("@/components/ui/chart", () => ({
	ChartContainer: ({ children }: { children: React.ReactNode }) => (
		<div data-testid="chart-container">{children}</div>
	),
	ChartTooltip: () => null,
	ChartTooltipContent: () => null,
}));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

import {
	PlatformAnalyticsCharts,
	PlatformAnalyticsPreviewCharts,
} from "./platform-analytics-charts";

afterEach(() => {
	page.language = "en";
});

describe("PlatformAnalyticsCharts", () => {
	it("loads visible labels through Tolgee translations", () => {
		render(<PlatformAnalyticsCharts data={createAnalyticsData({ series: [] })} />);

		expect(tMock).toHaveBeenCalledWith(
			"admin:admin.analytics.kpis.activeUsers.title",
			"Active users",
		);
		expect(tMock).toHaveBeenCalledWith("admin:admin.analytics.charts.growth.title", "Growth");
		expect(tMock).toHaveBeenCalledWith(
			"admin:admin.analytics.emptyState.noData",
			"No data for this range",
		);
	});

	// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
	it.each([
		{ language: "de", days: "1. Mai|2. Mai", month: "Feb. 2026" },
		{ language: "en", days: "May 1|May 2", month: "Feb 2026" },
	])(
		"labels day and month buckets in the page language ($language)",
		({ language, days, month }) => {
			page.language = language;
			const data = createAnalyticsData();
			const labels = () => document.querySelector("[data-labels]")?.getAttribute("data-labels");

			const { rerender } = render(<PlatformAnalyticsCharts data={data} />);
			expect(labels()).toBe(days);

			rerender(
				<PlatformAnalyticsCharts
					data={{ ...data, series: [{ ...data.series[0], bucketKey: "2026-02" }] }}
				/>,
			);
			expect(labels()).toBe(month);
		},
	);

	it("renders KPI cards and chart sections from platform analytics data", () => {
		render(<PlatformAnalyticsCharts data={createAnalyticsData()} />);

		expect(screen.getAllByText("Active users").length).toBeGreaterThan(0);
		expect(screen.getByText("128")).toBeTruthy();
		expect(screen.getAllByText("Signups").length).toBeGreaterThan(0);
		expect(screen.getByText("42")).toBeTruthy();
		expect(screen.getAllByText("Organizations").length).toBeGreaterThan(0);
		expect(screen.getByText("11")).toBeTruthy();
		expect(screen.getAllByText("Sessions").length).toBeGreaterThan(0);
		expect(screen.getByText("918")).toBeTruthy();
		expect(screen.getAllByText("Time records").length).toBeGreaterThan(0);
		expect(screen.getByText("1,204")).toBeTruthy();
		expect(screen.getAllByText("Licensed seats").length).toBeGreaterThan(0);
		expect(screen.getByText("76")).toBeTruthy();
		expect(screen.getAllByText("Estimated MRR").length).toBeGreaterThan(0);
		expect(screen.getByText("€304")).toBeTruthy();

		expect(screen.getByRole("heading", { name: "Growth" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Engagement" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Operations" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Commercial" })).toBeTruthy();
		expect(screen.getByText("Growth summary: 42 signups and 11 organizations.")).toBeTruthy();
		expect(screen.getByText("Engagement summary: 128 active users and 918 sessions.")).toBeTruthy();
		expect(screen.getByText("Operations summary: 1,204 time records.")).toBeTruthy();
		expect(screen.getByText("Commercial summary: 76 seats and €304 estimated MRR.")).toBeTruthy();
	});

	it("colors the legend with theme tokens, which resolve outside the chart container", () => {
		render(<PlatformAnalyticsCharts data={createAnalyticsData()} />);

		const legendColors = screen
			.getAllByRole("listitem")
			.map((item) => [
				item.textContent,
				item.querySelector<HTMLElement>("[aria-hidden]")?.style.backgroundColor,
			]);

		expect(legendColors).toEqual([
			["Signups", "var(--chart-1)"],
			["Organizations", "var(--chart-2)"],
			["Active users", "var(--chart-1)"],
			["Sessions", "var(--chart-2)"],
			["Time records", "var(--chart-1)"],
			["Licensed seats", "var(--chart-1)"],
			["Estimated MRR", "var(--chart-2)"],
		]);
	});

	// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
	it.each([
		{ language: "de", records: "1.204", mrr: "304 €", cents: "16,50 €" },
		{ language: "en", records: "1,204", mrr: "€304", cents: "€16.50" },
	])(
		"shows numbers and euro amounts in the page language ($language)",
		({ language, records, mrr, cents }) => {
			page.language = language;
			const data = createAnalyticsData();
			const { container, rerender } = render(<PlatformAnalyticsCharts data={data} />);
			const text = () => container.textContent?.replace(/\s/g, " ");

			expect(text()).toContain(`Operations summary: ${records} time records.`);
			expect(text()).toContain(`Commercial summary: 76 seats and ${mrr} estimated MRR.`);
			expect(screen.getByText(records)).toBeTruthy();

			rerender(<PlatformAnalyticsCharts data={{ ...data, kpis: { ...data.kpis, mrr: 16.5 } }} />);
			expect(text()).toContain(`Commercial summary: 76 seats and ${cents} estimated MRR.`);
		},
	);

	it("shows cents of an MRR with yearly kiosk seats instead of rounding to whole euros", () => {
		const data = createAnalyticsData();
		render(<PlatformAnalyticsCharts data={{ ...data, kpis: { ...data.kpis, mrr: 16.5 } }} />);

		expect(screen.getByText("€16.50")).toBeTruthy();
		expect(screen.getByText("Commercial summary: 76 seats and €16.50 estimated MRR.")).toBeTruthy();
	});

	it("hides commercial KPI cards and chart when billing is disabled", () => {
		render(<PlatformAnalyticsCharts data={createAnalyticsData({ billingEnabled: false })} />);

		expect(screen.queryByText("Licensed seats")).toBeNull();
		expect(screen.queryByText("Estimated MRR")).toBeNull();
		expect(screen.queryByRole("heading", { name: "Commercial" })).toBeNull();
	});

	it("renders empty states when the series is empty", () => {
		render(<PlatformAnalyticsCharts data={createAnalyticsData({ series: [] })} />);

		expect(screen.getAllByText("No data for this range")).toHaveLength(4);
		expect(screen.queryAllByTestId("chart-container")).toHaveLength(0);
	});

	it("explains that historical commercial data is estimated when billing estimates are present", () => {
		render(<PlatformAnalyticsCharts data={createAnalyticsData()} />);

		expect(
			screen.getByText(
				"Historical seats and MRR are estimated. Exact reconstruction requires future snapshots or a billing ledger.",
			),
		).toBeTruthy();
	});
});

describe("PlatformAnalyticsPreviewCharts", () => {
	it("renders a compact trends card with a full analytics link", () => {
		render(<PlatformAnalyticsPreviewCharts data={createAnalyticsData()} />);

		expect(screen.getByRole("heading", { name: "Analytics trends" })).toBeTruthy();
		expect(screen.getByRole("link", { name: "View full analytics" }).getAttribute("href")).toBe(
			"/platform-admin/analytics",
		);
		expect(screen.getByRole("heading", { name: "Growth" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Engagement" })).toBeTruthy();
		expect(screen.queryByRole("heading", { name: "Operations" })).toBeNull();
		expect(screen.queryByRole("heading", { name: "Commercial" })).toBeNull();
		expect(screen.queryByText("No data for this range")).toBeNull();
	});
});

function createAnalyticsData(
	overrides: Partial<PlatformAnalyticsData> = {},
): PlatformAnalyticsData {
	const series = [
		{
			bucketKey: "2026-05-01",
			signups: 18,
			organizations: 4,
			activeUsers: 88,
			sessions: 410,
			timeRecords: 520,
			seats: 40,
			mrr: 160,
			estimatedBilling: true,
		},
		{
			bucketKey: "2026-05-02",
			signups: 24,
			organizations: 7,
			activeUsers: 40,
			sessions: 508,
			timeRecords: 684,
			seats: 36,
			mrr: 144,
			estimatedBilling: true,
		},
	];

	return {
		params: {
			range: "7d",
			bucket: "day",
			startIso: "2026-05-01T00:00:00.000Z",
			endIso: "2026-05-07T23:59:59.999Z",
		},
		billingEnabled: true,
		kpis: {
			activeUsers: 128,
			signups: 42,
			organizations: 11,
			seats: 76,
			sessions: 918,
			timeRecords: 1204,
			mrr: 304,
			estimatedBilling: true,
		},
		series,
		...overrides,
	};
}
