/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewInboxNotice } from "@/lib/statutory/review-inbox";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

const mocks = vi.hoisted(() => ({
	listStatutoryReviewsAction: vi.fn(),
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
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/arbzg-working-time-actions", () => ({
	acknowledgeArbzgWorkingTimeFindingAction: mocks.acknowledgeArbzgWorkingTimeFindingAction,
}));

const { ArbzgWorkingTimeReviewsSection } = await import("./arbzg-working-time-reviews-section");

type ArbzgWorkingTimeItem = StatutoryReviewItemWith<"arbzg_working_time_average">;

function exceededWeek(averageDailyMinutes: number): ArbzgWorkingTimeItem {
	return {
		id: "arbzg_working_time_average:alice:2026-W48",
		reviewDomain: "arbzg_working_time",
		domain: "arbzg_working_time",
		employeeId: "alice",
		employeeName: "Alice",
		kind: "arbzg_working_time_average",
		severity: "critical",
		subjectKey: "2026-W48",
		periodStart: "2026-06-15",
		periodEnd: "2026-11-30",
		legalReference: "§ 3 Satz 2 ArbZG",
		acknowledgementKind: "arbzg_working_time_average_review",
		acknowledgementStatus: "none",
		acknowledgeable: true,
		listed: "review",
		inputFingerprint: "v1:a",
		detail: {
			type: "arbzg_working_time_average",
			target: { employeeId: "alice", weekStart: "2026-11-23" },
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
			acknowledgementReason: null,
		},
	};
}

const unjudged = (
	employeeId: string,
	employeeName: string,
	subjectKeys: string[],
): StatutoryReviewInboxNotice => ({
	reviewDomain: "arbzg_working_time",
	kind: "arbzg_working_time_unjudged",
	employeeId,
	employeeName,
	subjectKeys,
});

function renderSection(
	items: ArbzgWorkingTimeItem[],
	{
		notices = [],
		includeResolved = false,
	}: { notices?: StatutoryReviewInboxNotice[]; includeResolved?: boolean } = {},
) {
	mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage(items, { notices }));
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<ArbzgWorkingTimeReviewsSection organizationId="org" includeResolved={includeResolved} />
		</QueryClientProvider>,
	);
}
describe("ArbzgWorkingTimeReviewsSection (#2128)", () => {
	afterEach(cleanup);
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("names the employees and weeks that could not be judged, also without any finding", async () => {
		renderSection([], {
			notices: [
				unjudged("bob", "Bob", ["2026-W48", "2026-W49"]),
				unjudged("carol", "Carol", ["2026-W47"]),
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
		renderSection([exceededWeek(480)]);

		expect(await screen.findByText("Alice")).toBeTruthy();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("acknowledges the judged week with a reason against the fingerprint shown", async () => {
		mocks.acknowledgeArbzgWorkingTimeFindingAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1" },
		});
		renderSection([exceededWeek(480)]);

		fireEvent.change(await screen.findByRole("textbox", { name: "Reason" }), {
			target: { value: "Seasonal peak" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));

		await waitFor(() =>
			expect(mocks.acknowledgeArbzgWorkingTimeFindingAction).toHaveBeenCalledWith({
				employeeId: "alice",
				weekStart: "2026-11-23",
				expectedInputFingerprint: "v1:a",
				reason: "Seasonal peak",
				legalNote: null,
			}),
		);
		// The refresh asks for this domain alone.
		await waitFor(() =>
			expect(mocks.listStatutoryReviewsAction.mock.calls).toEqual([
				[{ domains: ["arbzg_working_time"], includeResolved: false }],
				[{ domains: ["arbzg_working_time"], includeResolved: false }],
			]),
		);
	});

	it("offers the form exactly while the week is acknowledgeable and undocumented", async () => {
		const week = exceededWeek(480);
		renderSection(
			[
				week,
				{ ...week, id: "f2", employeeName: "Ben", acknowledgeable: false },
				{
					...week,
					id: "f3",
					employeeName: "Lea",
					acknowledgementStatus: "current",
					detail: { ...week.detail, acknowledgementReason: "Agreed with the works council" },
				},
			],
			{ includeResolved: true },
		);

		expect(await screen.findByText("Lea")).toBeTruthy();
		expect(screen.getByText("Agreed with the works council")).toBeTruthy();
		expect(screen.getAllByRole("button", { name: "Acknowledge" })).toHaveLength(1);
	});

	it("takes 2000 characters of reason and legal note once trimmed, refusing more inline (#2219)", async () => {
		mocks.acknowledgeArbzgWorkingTimeFindingAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1" },
		});
		renderSection([exceededWeek(480)]);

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
			renderSection([exceededWeek(minutes)]);

			expect(await screen.findByText(new RegExp(`days? above ${limit}`))).toBeTruthy();
		},
	);
});
