import { createElement, type ReactElement, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import TimeTrackingPage from "./page";
import type { TimeTrackingPageSearchParams } from "./page-data";
import { TimeTrackingPageContent } from "./regions";

vi.mock("./regions", () => ({ TimeTrackingPageContent: () => null }));
vi.mock("./region-fallbacks", () => {
	const region = (name: string) => () => createElement("div", { "data-region": name });
	return {
		HeadingLoading: region("heading"),
		ClockLoading: region("clock"),
		SummaryLoading: region("summary"),
		TimelineLoading: region("timeline"),
		HistoryLoading: region("history"),
		AsideLoading: region("aside"),
	};
});

describe("time tracking page identity boundary", () => {
	it("keeps pending date parameters below the outer identity boundary", () => {
		const params = Promise.withResolvers<TimeTrackingPageSearchParams>();
		const page = TimeTrackingPage({ searchParams: params.promise });
		expect(page.type).toBe(Suspense);
		expect(page.props.children.type).toBe(TimeTrackingPageContent);
		expect(page.props.children.props.searchParams).toBe(params.promise);
		const fallback = page.props.fallback.type() as ReactElement<{ className: string }>;
		expect(fallback.props.className).toBe(
			"page-wide flex flex-1 flex-col gap-6",
		);
		const html = renderToStaticMarkup(fallback);
		const regions = ["heading", "clock", "summary", "timeline", "history", "aside"];
		// The order of the loaded page, with the calendar beside the timeline and entries.
		expect([...html.matchAll(/data-region="(\w+)"/g)].map((match) => match[1])).toEqual(regions);
	});
});
