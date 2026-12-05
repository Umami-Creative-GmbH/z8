/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";

const mocks = vi.hoisted(() => ({
	listArbzgWorkingTimeReviewsAction: vi.fn(),
	acknowledgeArbzgWorkingTimeFindingAction: vi.fn(),
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, unknown>) =>
			Object.entries(params ?? {}).reduce(
				(text, [k, v]) => text.replaceAll(`{${k}}`, String(v)),
				fallback,
			),
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: mocks.listStatutoryAcknowledgementHistoryAction,
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/arbzg-working-time-actions", () => ({
	listArbzgWorkingTimeReviewsAction: mocks.listArbzgWorkingTimeReviewsAction,
	acknowledgeArbzgWorkingTimeFindingAction: mocks.acknowledgeArbzgWorkingTimeFindingAction,
}));

const { ArbzgWorkingTimeReviewsSection } = await import("./arbzg-working-time-reviews-section");

function exceededWeek(averageDailyMinutes: number) {
	return {
		employeeName: "Alice",
		finding: {
			id: "arbzg_working_time_average:alice:2026-W48",
			organizationId: "org",
			employeeId: "alice",
			domain: "arbzg_working_time",
			kind: "arbzg_working_time_average",
			severity: "critical",
			subjectKey: "2026-W48",
			periodStart: "2026-06-15",
			periodEnd: "2026-11-30",
			legalReference: "§ 3 Satz 2 ArbZG",
			summary: { tier: "exceeded" },
			inputFingerprint: "v1:a",
			acknowledgementKind: "arbzg_working_time_average_review",
			acknowledgement: { status: "none" },
			average: {
				rule: "standard",
				windowWeeks: 24,
				windowStart: "2026-06-15",
				windowEnd: "2026-11-29",
				workedMinutes: 72_000,
				eligibleDays: 144,
				limitMinutes: 144 * averageDailyMinutes,
				averageDailyMinutes,
				daysAboveAverage: [{ date: "2026-11-27", workedMinutes: 600, excessMinutes: 120 }],
				deviation: null,
			},
		},
	};
}

function renderSection(data: { items: unknown[]; unjudged: unknown[] }) {
	mocks.listArbzgWorkingTimeReviewsAction.mockResolvedValue({ success: true, data });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<ArbzgWorkingTimeReviewsSection organizationId="org" includeResolved={false} />
		</QueryClientProvider>,
	);
}

describe("ArbzgWorkingTimeReviewsSection (#2128)", () => {
	afterEach(cleanup);
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("names the employees and weeks that could not be judged, also without any finding", async () => {
		renderSection({
			items: [],
			unjudged: [
				{ employeeId: "bob", employeeName: "Bob", weeks: ["2026-W48", "2026-W49"] },
				{ employeeId: "carol", employeeName: "Carol", weeks: ["2026-W47"] },
			],
		});

		const notice = await screen.findByRole("status");
		expect(within(notice).getByRole("link", { name: "Bob" }).getAttribute("href")).toBe(
			"/settings/employees/bob",
		);
		const [bob, carol] = within(notice).getAllByRole("listitem");
		expect(bob?.textContent).toBe("Bob: 2026-W48, 2026-W49");
		expect(carol?.textContent).toBe("Carol: 2026-W47");
		// Nothing claims that no week is above the average while some were not judged.
		expect(screen.queryByText("No week above the working-time average to review.")).toBeNull();
	});

	it("shows no notice when every week was judged", async () => {
		renderSection({ items: [exceededWeek(480)], unjudged: [] });

		expect(await screen.findByText("Alice")).toBeTruthy();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("takes 2000 characters of reason and legal note once trimmed, refusing more inline (#2219)", async () => {
		mocks.acknowledgeArbzgWorkingTimeFindingAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1" },
		});
		renderSection({ items: [exceededWeek(480)], unjudged: [] });

		await expectStatutoryFreeTextLimits({
			reason: await screen.findByRole("textbox", { name: "Reason" }),
			legalNote: screen.getByRole("textbox", { name: "Legal note (optional)" }),
			submit: () => fireEvent.click(screen.getByRole("button", { name: "Acknowledge" })),
			action: mocks.acknowledgeArbzgWorkingTimeFindingAction,
		});
	});

	it.each([
		[480, "8 hr"],
		[450, "7 hr, 30 min"],
	])(
		"heads the long days with the average that selected them (%i minutes)",
		async (minutes, limit) => {
			renderSection({ items: [exceededWeek(minutes)], unjudged: [] });

			expect(await screen.findByText(new RegExp(`days? above ${limit}`))).toBeTruthy();
		},
	);
});
