/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

// #1994: the Berufsmäßigkeit checks in the unified Reviews & Conflicts inbox. Under "All" a domain
// with nothing to verify shows no card; under its own filter it says so.

const mocks = vi.hoisted(() => ({
	listStatutoryReviewsAction: vi.fn(),
	acknowledgeShortTermBerufsmaessigkeitAction: vi.fn(),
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
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/short-term-actions", () => ({
	acknowledgeShortTermBerufsmaessigkeitAction: mocks.acknowledgeShortTermBerufsmaessigkeitAction,
}));

const { ShortTermBerufsmaessigkeitReviews } =
	await import("./short-term-berufsmaessigkeit-reviews");

const title = "Short-term employment: Berufsmäßigkeit checks";
const empty = "No short-term earnings above the Minijob limit to verify.";

/** November's prompt, as the review inbox lists it. */
const prompt: StatutoryReviewItemWith<"short_term_berufsmaessigkeit"> = {
	id: "short_term_berufsmaessigkeit_check:employee-1:2026-11",
	reviewDomain: "short_term",
	domain: "short_term",
	employeeId: "employee-1",
	employeeName: "Sam Seasonal",
	kind: "short_term_berufsmaessigkeit_check",
	severity: "warning",
	subjectKey: "2026-11",
	periodStart: "2026-11-01",
	periodEnd: "2026-12-01",
	legalReference: "§ 8 Abs. 1 Nr. 2 SGB IV",
	acknowledgementKind: "short_term_berufsmaessigkeit_verified",
	acknowledgementStatus: "none",
	acknowledgeable: true,
	listed: "review",
	inputFingerprint: "v1:shown",
	detail: {
		type: "short_term_berufsmaessigkeit",
		currency: "EUR",
		totalCents: 70_000,
		earnedCents: 50_000,
		plannedCents: 20_000,
		capCents: 60_300,
		materialRiseCents: 375,
		documentedReason: null,
	},
};

function renderReviews(showWhenEmpty?: boolean) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<ShortTermBerufsmaessigkeitReviews
				organizationId="org-1"
				includeResolved={false}
				showWhenEmpty={showWhenEmpty}
			/>
		</QueryClientProvider>,
	);
}

describe("ShortTermBerufsmaessigkeitReviews (#1994)", () => {
	afterEach(cleanup);
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([]));
	});

	it("shows no card when nothing needs verifying under All", async () => {
		const { container } = renderReviews();

		await waitFor(() => expect(mocks.listStatutoryReviewsAction).toHaveBeenCalled());
		await waitFor(() => expect(container.innerHTML).toBe(""));
		expect(screen.queryByText(title)).toBeNull();
	});

	it("says there is nothing to verify under the Short-Term filter", async () => {
		renderReviews(true);

		expect(await screen.findByText(empty)).toBeTruthy();
		expect(screen.getByText(title)).toBeTruthy();
	});

	it("shows the figures the monitor judged and sends the total shown back as the precondition", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([prompt]));
		mocks.acknowledgeShortTermBerufsmaessigkeitAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1" },
		});
		renderReviews();

		expect(
			await screen.findByText(
				"Earnings €700.00 (worked €500.00, planned €200.00) against the Minijob limit of €603.00",
			),
		).toBeTruthy();
		fireEvent.change(screen.getByRole("textbox", { name: "How was it verified?" }), {
			target: { value: "Questionnaire on file" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Record verification" }));

		await waitFor(() =>
			expect(mocks.acknowledgeShortTermBerufsmaessigkeitAction).toHaveBeenCalledWith(
				expect.objectContaining({
					employeeId: "employee-1",
					month: "2026-11",
					expectedFingerprint: "v1:shown",
					expectedTotalCents: 70_000,
				}),
			),
		);
	});

	it("takes 2000 characters of reason and legal note once trimmed, refusing more inline (#2219)", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([prompt]));
		mocks.acknowledgeShortTermBerufsmaessigkeitAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1" },
		});
		renderReviews();

		await expectStatutoryFreeTextLimits({
			reason: await screen.findByRole("textbox", { name: "How was it verified?" }),
			legalNote: screen.getByRole("textbox", { name: "Legal note (optional)" }),
			submit: () => fireEvent.click(screen.getByRole("button", { name: "Record verification" })),
			action: mocks.acknowledgeShortTermBerufsmaessigkeitAction,
		});
	});
});
