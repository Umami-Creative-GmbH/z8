/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { createTestTolgee } from "@/test/render-with-translations";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

// #2123: adult ArbZG § 11 annual free-Sunday findings in Reviews & Conflicts.

const mocks = vi.hoisted(() => ({
	listStatutoryReviewsAction: vi.fn(),
	acknowledgeSundayRestFindingAction: vi.fn(),
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/sunday-rest-review-actions", () => ({
	acknowledgeSundayRestFindingAction: mocks.acknowledgeSundayRestFindingAction,
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: mocks.listStatutoryAcknowledgementHistoryAction,
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));

const { SundayRestReviewsSection } = await import("./sunday-rest-reviews-section");

type SundayRestReview = StatutoryReviewItemWith<
	"arbzg_free_sundays" | "arbzg_replacement_day" | "arbzg_replacement_rest"
>;

const EMPLOYEE_ID = "11111111-1111-4111-8111-111111111111";

const review: StatutoryReviewItemWith<"arbzg_free_sundays"> = {
	id: "arbzg_free_sundays_annual:e1:2026",
	reviewDomain: "sunday_holiday_rest",
	domain: "sunday_holiday_rest",
	employeeId: EMPLOYEE_ID,
	employeeName: "Mia Klein",
	kind: "arbzg_free_sundays_annual",
	severity: "warning",
	subjectKey: "2026",
	periodStart: "2026-01-01",
	periodEnd: "2027-01-01",
	legalReference: "§ 11 Abs. 1 ArbZG",
	acknowledgementKind: "arbzg_sunday_rest_review",
	acknowledgementStatus: "none",
	acknowledgeable: true,
	listed: "review",
	inputFingerprint: "v1:shown",
	provisional: true,
	evidence: { start: "2026-01-01", endExclusive: "2026-12-06" },
	detail: {
		type: "arbzg_free_sundays",
		target: {
			employeeId: EMPLOYEE_ID,
			findingKind: "arbzg_free_sundays_annual",
			subjectKey: "2026",
		},
		arrangements: [],
		workedSundays: 30,
		workableSundays: 37,
		requiredFreeSundays: 15,
	},
};

// #2124: a worked Sunday without its own replacement rest day.
const replacement: StatutoryReviewItemWith<"arbzg_replacement_day"> = {
	...review,
	id: "arbzg_sunday_replacement_missing:e1:2026-11-15",
	kind: "arbzg_sunday_replacement_missing",
	subjectKey: "2026-11-15",
	periodStart: "2026-11-15",
	periodEnd: "2026-11-16",
	severity: "critical",
	legalReference: "§ 11 Abs. 3 Satz 1 ArbZG",
	provisional: false,
	evidence: { start: "2026-11-02", endExclusive: "2026-11-29" },
	detail: {
		type: "arbzg_replacement_day",
		target: {
			employeeId: EMPLOYEE_ID,
			findingKind: "arbzg_sunday_replacement_missing",
			subjectKey: "2026-11-15",
		},
		arrangements: [],
		window: { start: "2026-11-02", endExclusive: "2026-11-29" },
	},
};

// #2126: a worked Sunday whose replacement rest days have no § 5 rest beside them.
const restless: StatutoryReviewItemWith<"arbzg_replacement_rest"> = {
	...replacement,
	id: "arbzg_replacement_rest_adjacency:e1:2026-11-15",
	kind: "arbzg_replacement_rest_adjacency",
	severity: "warning",
	legalReference: "§ 11 Abs. 4 ArbZG",
	detail: {
		...replacement.detail,
		type: "arbzg_replacement_rest",
		target: { ...replacement.detail.target, findingKind: "arbzg_replacement_rest_adjacency" },
		requiredRestMinutes: 660,
		replacementDays: [
			{ date: "2026-11-10", requiredMinutes: 660, before: 420, after: 495 },
			{ date: "2026-11-12", requiredMinutes: 660, before: "running", after: null },
			{ date: "2026-11-21", requiredMinutes: 660, before: 0, after: 660 },
		],
	},
};
function show(shown: SundayRestReview[] = [review]) {
	mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage(shown));
	return renderSection();
}

function renderSection({ showWhenEmpty = false, locale = "en" } = {}) {
	mocks.listStatutoryAcknowledgementHistoryAction.mockResolvedValue({
		success: true,
		data: { timezone: "Europe/Berlin", entries: [] },
	});
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const tolgee = createTestTolgee(locale, {});
	const section = (includeResolved: boolean) => (
		<TolgeeProvider tolgee={tolgee}>
			<QueryClientProvider client={client}>
				<SundayRestReviewsSection
					organizationId="org"
					includeResolved={includeResolved}
					showWhenEmpty={showWhenEmpty}
				/>
			</QueryClientProvider>
		</TolgeeProvider>
	);
	const { rerender } = render(section(false));
	return { showResolved: () => rerender(section(true)) };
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

	it("says it is loading before it says that nothing is at risk", async () => {
		let answer = () => {};
		const answered = new Promise<void>((resolve) => {
			answer = resolve;
		});
		const page = reviewInboxPage([]);
		mocks.listStatutoryReviewsAction.mockImplementation(async (request) => {
			await answered;
			return page(request);
		});
		renderSection({ showWhenEmpty: true });

		expect(screen.getByRole("status").textContent).toBe("Loading…");
		expect(screen.queryByText(/at risk\.$/)).toBeNull();

		answer();
		expect(
			await screen.findByText("No employee's free Sundays or replacement rest days are at risk."),
		).toBeTruthy();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("says it is loading while Show resolved reads the other list, not that nothing is at risk", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([]));
		const { showResolved } = renderSection({ showWhenEmpty: true });
		await screen.findByText(/at risk\.$/);

		mocks.listStatutoryReviewsAction.mockImplementation(
			reviewInboxPage([{ ...review, acknowledgementStatus: "current" }]),
		);
		showResolved();

		expect(screen.getByRole("status").textContent).toBe("Loading…");
		expect(screen.queryByText(/at risk\.$/)).toBeNull();
		expect(await screen.findByText("Review documented")).toBeTruthy();
	});

	it("offers to load again after a failure", async () => {
		mocks.listStatutoryReviewsAction.mockResolvedValueOnce({ success: false, error: "down" });
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([review]));
		renderSection();

		expect((await screen.findByRole("alert")).textContent).toBe(
			"Could not load the Sunday rest findings.",
		);
		expect(screen.queryByText(/at risk\.$/)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("Mia Klein")).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("names the collective arrangements a finding rests on (#2125)", async () => {
		show([
			{
				...review,
				detail: { ...review.detail, arrangements: ["TV Hospital 2025", "TV Kino"] },
			},
		]);

		expect(
			await screen.findByText("Collective arrangement (§ 12 ArbZG): TV Hospital 2025; TV Kino"),
		).toBeTruthy();
	});

	it("names an unreachable minimum", async () => {
		show([
			{
				...review,
				severity: "critical",
				provisional: false,
				detail: { ...review.detail, workedSundays: 38 },
			},
		]);

		expect(await screen.findByText("Annual minimum of free Sundays unreachable")).toBeTruthy();
		expect(screen.queryByText(/^Provisional:/)).toBeNull();
	});

	it("offers the form exactly while the finding is acknowledgeable and undocumented", async () => {
		show([
			review,
			{ ...review, id: "f2", employeeName: "Ben Roth", acknowledgeable: false },
			{ ...review, id: "f3", employeeName: "Lea Brandt", acknowledgementStatus: "current" },
		]);

		expect(await screen.findByText("Lea Brandt")).toBeTruthy();
		expect(screen.getAllByRole("button", { name: "Document review…" })).toHaveLength(1);
	});

	it("documents the review with a reason against the fingerprint shown", async () => {
		mocks.acknowledgeSundayRestFindingAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show();

		fireEvent.click(await screen.findByRole("button", { name: "Document review…" }));
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		const refused = await screen.findByRole("alert");
		expect(refused.textContent).toBe("Explain what you reviewed and why.");
		const reason = screen.getByLabelText("What you reviewed and why");
		expect(reason.getAttribute("aria-invalid")).toBe("true");
		expect(reason.getAttribute("aria-describedby")?.split(" ")).toContain(refused.id);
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

	it("takes 2000 characters of reason and legal note once trimmed, refusing more inline (#2219)", async () => {
		mocks.acknowledgeSundayRestFindingAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show();

		fireEvent.click(await screen.findByRole("button", { name: "Document review…" }));
		await expectStatutoryFreeTextLimits({
			reason: screen.getByLabelText("What you reviewed and why"),
			legalNote: screen.getByLabelText("Legal note (optional)"),
			submit: () => fireEvent.click(screen.getByRole("button", { name: "Document review" })),
			action: mocks.acknowledgeSundayRestFindingAction,
		});
	});

	it("explains a refusal when what the finding rests on changed", async () => {
		mocks.acknowledgeSundayRestFindingAction.mockResolvedValue({
			success: false,
			error: "changed",
			code: "VALIDATION_ERROR",
			refusal: "statutory_finding_changed",
		});
		show();

		fireEvent.click(await screen.findByRole("button", { name: "Document review…" }));
		fireEvent.change(screen.getByLabelText("What you reviewed and why"), {
			target: { value: "Reviewed" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		await waitFor(() =>
			expect(mocks.toastError).toHaveBeenCalledWith(
				"What this finding rests on changed since this list was loaded. Review it again.",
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
				detail: {
					...replacement.detail,
					target: {
						...replacement.detail.target,
						findingKind: "arbzg_holiday_replacement_missing",
						subjectKey: "2026-10-03",
					},
					window: { start: "2026-08-09", endExclusive: "2026-11-28" },
				},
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

	it("shows the rest beside each free day of a worked Sunday without adjacent rest", async () => {
		show([restless]);

		expect(await screen.findByText("No daily rest beside the replacement rest day")).toBeTruthy();
		expect(
			screen.getByText(
				"Sunday Nov 15, 2026 worked: no replacement rest day from Nov 2, 2026 to Nov 28, 2026 with 11 hours of uninterrupted rest directly before or after it is left.",
			),
		).toBeTruthy();
		expect(screen.getByText("Nov 10, 2026: 7 hr before; 8 hr, 15 min after")).toBeTruthy();
		expect(
			screen.getByText("Nov 12, 2026: clock-in still running before; no roster yet after"),
		).toBeTruthy();
		expect(
			screen.getByText(
				"Nov 21, 2026: 0 min before; 11 hr or more after (replaces another worked day)",
			),
		).toBeTruthy();
		expect(screen.queryByText("Replacement rest day missing")).toBeNull();
	});

	it("writes the rest beside a free day in the page language", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([restless]));
		renderSection({ locale: "de" });

		expect(await screen.findByText(/: 7 Std\. before; 8 Std\., 15 Min\. after$/)).toBeTruthy();
	});

	it("marks missing rest that days without a published roster may still bring", async () => {
		show([
			{
				...restless,
				subjectKey: "2026-10-03",
				provisional: true,
				evidence: { start: "2026-08-09", endExclusive: "2026-11-18" },
			},
		]);

		expect(
			await screen.findByText("No daily rest beside the replacement rest day planned yet"),
		).toBeTruthy();
		expect(screen.getByText(/^Public holiday Oct 3, 2026 worked: no replacement/)).toBeTruthy();
		expect(
			screen.getByText(
				"Provisional: rests on days without a published roster, the first on Nov 18, 2026. They are unknown, not free.",
			),
		).toBeTruthy();
	});

	it("names no hours while the rest needed is not certain", async () => {
		show([
			{
				...restless,
				provisional: true,
				detail: { ...restless.detail, requiredRestMinutes: null, replacementDays: [] },
			},
		]);

		expect(
			await screen.findByText(
				"Sunday Nov 15, 2026 worked: no replacement rest day from Nov 2, 2026 to Nov 28, 2026 with the daily rest directly before or after it is planned yet.",
			),
		).toBeTruthy();
	});

	it("asks for the technical or organizational reason of missing rest", async () => {
		mocks.acknowledgeSundayRestFindingAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show([restless]);

		fireEvent.click(await screen.findByRole("button", { name: "Document review…" }));
		expect(
			screen.getByText(
				"The reason covers only the missing rest. It neither supplies a replacement rest day nor clears a missing one.",
			),
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		expect(await screen.findByText("Give the technical or organizational reason.")).toBeTruthy();
		fireEvent.change(
			screen.getByLabelText("Technical or organizational reason (§ 11 Abs. 4 ArbZG)"),
			{
				target: { value: "Continuous furnace" },
			},
		);
		fireEvent.click(screen.getByRole("button", { name: "Document review" }));
		await waitFor(() =>
			expect(mocks.acknowledgeSundayRestFindingAction).toHaveBeenCalledWith(
				expect.objectContaining({
					findingKind: "arbzg_replacement_rest_adjacency",
					subjectKey: "2026-11-15",
					expectedFingerprint: "v1:shown",
					reason: "Continuous furnace",
				}),
			),
		);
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
