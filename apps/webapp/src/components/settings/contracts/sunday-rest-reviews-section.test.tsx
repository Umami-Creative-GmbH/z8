/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SundayRestReview } from "@/lib/statutory/sunday-rest/views";
import { createTestTolgee } from "@/test/render-with-translations";

// #2123: adult ArbZG § 11 annual free-Sunday findings in Reviews & Conflicts.

const mocks = vi.hoisted(() => ({
	listSundayRestReviewsAction: vi.fn(),
	acknowledgeSundayRestFindingAction: vi.fn(),
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/sunday-rest-review-actions", () => ({
	listSundayRestReviewsAction: mocks.listSundayRestReviewsAction,
	acknowledgeSundayRestFindingAction: mocks.acknowledgeSundayRestFindingAction,
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: mocks.listStatutoryAcknowledgementHistoryAction,
}));

const { SundayRestReviewsSection } = await import("./sunday-rest-reviews-section");

const review: SundayRestReview = {
	findingId: "arbzg_free_sundays_annual:e1:2026",
	employeeId: "11111111-1111-4111-8111-111111111111",
	employeeName: "Mia Klein",
	kind: "arbzg_free_sundays_annual",
	subjectKey: "2026",
	severity: "warning",
	legalReference: "§ 11 Abs. 1 ArbZG",
	workedSundays: 30,
	workableSundays: 37,
	requiredFreeSundays: 15,
	coveredSundays: 52,
	unknownSundays: 4,
	provisional: true,
	evidence: { start: "2026-01-01", endExclusive: "2026-12-06" },
	window: null,
	arrangements: [],
	acknowledgementStatus: "none",
	inputFingerprint: "v1:shown",
};

// #2124: a worked Sunday without its own replacement rest day.
const replacement: SundayRestReview = {
	...review,
	findingId: "arbzg_sunday_replacement_missing:e1:2026-11-15",
	kind: "arbzg_sunday_replacement_missing",
	subjectKey: "2026-11-15",
	severity: "critical",
	legalReference: "§ 11 Abs. 3 Satz 1 ArbZG",
	workedSundays: 0,
	workableSundays: 0,
	requiredFreeSundays: null,
	coveredSundays: null,
	unknownSundays: null,
	provisional: false,
	evidence: { start: "2026-11-02", endExclusive: "2026-11-29" },
	window: { start: "2026-11-02", endExclusive: "2026-11-29" },
};

function show(shown: SundayRestReview[] = [review]) {
	mocks.listSundayRestReviewsAction.mockResolvedValue({ success: true, data: shown });
	mocks.listStatutoryAcknowledgementHistoryAction.mockResolvedValue({
		success: true,
		data: { timezone: "Europe/Berlin", entries: [] },
	});
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<TolgeeProvider tolgee={createTestTolgee("en", {})}>
			<QueryClientProvider client={client}>
				<SundayRestReviewsSection organizationId="org" />
			</QueryClientProvider>
		</TolgeeProvider>,
	);
}

describe("SundayRestReviewsSection (#2123)", () => {
	afterEach(cleanup);
	beforeEach(() => vi.clearAllMocks());

	it("shows the worked Sundays against the annual minimum and marks a provisional finding", async () => {
		show();

		expect(await screen.findByText("Mia Klein")).toBeTruthy();
		expect(screen.getByText("Annual minimum of free Sundays at risk")).toBeTruthy();
		expect(
			screen.getByText(
				"2026: 30 of 37 Sundays that can be worked are worked or published. 15 Sundays must stay free.",
			),
		).toBeTruthy();
		expect(
			screen.getByText(
				"Provisional: no published roster from Dec 6, 2026. Sundays from then on are unknown, not free.",
			),
		).toBeTruthy();
	});

	it("names the collective arrangements a finding rests on (#2125)", async () => {
		show([{ ...review, arrangements: ["TV Hospital 2025", "TV Kino"] }]);

		expect(
			await screen.findByText("Collective arrangement (§ 12 ArbZG): TV Hospital 2025; TV Kino"),
		).toBeTruthy();
	});

	it("names an unreachable minimum", async () => {
		show([{ ...review, severity: "critical", workedSundays: 38, provisional: false }]);

		expect(await screen.findByText("Annual minimum of free Sundays unreachable")).toBeTruthy();
		expect(screen.queryByText(/^Provisional:/)).toBeNull();
	});

	it("documents the review with a reason against the fingerprint shown", async () => {
		mocks.acknowledgeSundayRestFindingAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show();

		fireEvent.click(await screen.findByRole("button", { name: "Document review…" }));
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		expect(await screen.findByText("Explain what you reviewed and why.")).toBeTruthy();
		expect(mocks.acknowledgeSundayRestFindingAction).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText("What you reviewed and why"), {
			target: { value: "Trade fair season" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		await waitFor(() =>
			expect(mocks.acknowledgeSundayRestFindingAction).toHaveBeenCalledWith({
				employeeId: review.employeeId,
				findingKind: "arbzg_free_sundays_annual",
				subjectKey: "2026",
				expectedFingerprint: "v1:shown",
				reason: "Trade fair season",
				legalNote: null,
			}),
		);
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Review documented");
	});

	it("explains a refusal when the worked Sundays changed", async () => {
		mocks.acknowledgeSundayRestFindingAction.mockResolvedValue({
			success: false,
			error: "changed",
			code: "VALIDATION_ERROR",
			refusal: "sunday_rest_finding_changed",
		});
		show();

		fireEvent.click(await screen.findByRole("button", { name: "Document review…" }));
		fireEvent.change(screen.getByLabelText("What you reviewed and why"), {
			target: { value: "Reviewed" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		await waitFor(() =>
			expect(mocks.toastError).toHaveBeenCalledWith(
				"The worked Sundays changed since this list was loaded. Review them again.",
			),
		);
	});

	it("shows a worked Sunday without its own replacement rest day", async () => {
		show([replacement]);

		expect(await screen.findByText("Replacement rest day missing")).toBeTruthy();
		expect(
			screen.getByText(
				"Sunday Nov 15, 2026 worked: no free Monday–Saturday from Nov 2, 2026 to Nov 28, 2026 is left as its own replacement rest day.",
			),
		).toBeTruthy();
		expect(screen.queryByText(/Sundays that can be worked/)).toBeNull();
	});

	it("marks a worked holiday whose replacement day may still come from an unpublished roster", async () => {
		show([
			{
				...replacement,
				kind: "arbzg_holiday_replacement_missing",
				subjectKey: "2026-10-03",
				severity: "warning",
				legalReference: "§ 11 Abs. 3 Satz 2 ArbZG",
				provisional: true,
				evidence: { start: "2026-08-09", endExclusive: "2026-11-18" },
				window: { start: "2026-08-09", endExclusive: "2026-11-28" },
			},
		]);

		expect(await screen.findByText("No replacement rest day planned yet")).toBeTruthy();
		expect(
			screen.getByText(
				"Public holiday Oct 3, 2026 worked: no replacement rest day planned yet from Aug 9, 2026 to Nov 27, 2026.",
			),
		).toBeTruthy();
		expect(
			screen.getByText(
				"Provisional: rests on days without a published roster, the first on Nov 18, 2026. They are unknown, not free.",
			),
		).toBeTruthy();
		expect(screen.queryByText(/is left as its own replacement rest day/)).toBeNull();
	});

	it("says a worked Sunday has no replacement day planned yet while its roster is unpublished", async () => {
		show([
			{
				...replacement,
				severity: "warning",
				provisional: true,
				evidence: { start: "2026-11-02", endExclusive: "2026-11-18" },
			},
		]);

		expect(
			await screen.findByText(
				"Sunday Nov 15, 2026 worked: no replacement rest day planned yet from Nov 2, 2026 to Nov 28, 2026.",
			),
		).toBeTruthy();
	});
});
