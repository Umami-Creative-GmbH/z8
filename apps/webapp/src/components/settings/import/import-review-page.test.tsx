/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { startImportCommitAction } from "@/app/[locale]/(app)/settings/import/review-actions";
import { ImportReviewPage } from "@/components/settings/import/import-review-page";

vi.mock("sonner", () => ({
	toast: {
		error: vi.fn(),
		success: vi.fn(),
	},
}));

const page = vi.hoisted(() => ({ language: "en" }));

vi.mock("@tolgee/react", () => ({
	useTolgee: () => ({ getLanguage: () => page.language }),
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string | number>) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name] ?? "")),
	}),
}));

vi.mock("@/app/[locale]/(app)/settings/import/review-actions", () => ({
	applyImportDecisionAction: vi.fn(),
	startImportCommitAction: vi.fn(),
}));

vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
	Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}));

const baseSummary = {
	totalRows: 4,
	acceptedRows: 2,
	rejectedRows: 1,
	blockedRows: 0,
	committedRows: 0,
	issueCount: 3,
	blockingIssueRows: 0,
	warningIssueRows: 0,
};

const acceptedRow = {
	id: "row_1",
	entityType: "work_period",
	providerSourceId: "clockin_1",
	rowStatus: "accepted",
	issueSeverity: "none",
};

describe("ImportReviewPage", () => {
	beforeEach(() => {
		page.language = "en";
		vi.clearAllMocks();
		vi.mocked(startImportCommitAction).mockResolvedValue({
			success: true,
			data: { queuedCount: 2 },
		});
	});

	// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
	it.each([
		{ language: "de", total: "12.345" },
		{ language: "en", total: "12,345" },
	])("shows the row counts in the page language ($language)", ({ language, total }) => {
		page.language = language;
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, totalRows: 12345 }}
				rows={[acceptedRow]}
			/>,
		);

		expect(screen.getByText(total)).toBeTruthy();
	});

	it("disables commit when blocked rows remain", () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, blockedRows: 1 }}
				rows={[
					{ ...acceptedRow, id: "row_blocked", rowStatus: "blocked", issueSeverity: "blocking" },
				]}
			/>,
		);

		expect(screen.getByRole("button", { name: /commit accepted rows/i })).toHaveProperty(
			"disabled",
			true,
		);
	});

	it("enables commit when accepted rows exist and no rows are blocked", () => {
		render(<ImportReviewPage batchId="batch_1" summary={baseSummary} rows={[acceptedRow]} />);

		expect(screen.getByRole("button", { name: /commit accepted rows/i })).toHaveProperty(
			"disabled",
			false,
		);
	});

	it("confirms before starting the commit for the current organization and batch", async () => {
		render(<ImportReviewPage batchId="batch_1" summary={baseSummary} rows={[acceptedRow]} />);

		fireEvent.click(screen.getByRole("button", { name: /commit accepted rows/i }));

		const dialog = await screen.findByRole("alertdialog");
		expect(dialog.textContent).toContain("accepted row");
		expect(dialog.textContent).toContain("An import cannot be undone");
		expect(startImportCommitAction).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "Commit rows" }));

		await waitFor(() => {
			expect(startImportCommitAction).toHaveBeenCalledWith({
				batchId: "batch_1",
			});
		});
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(toast.success).toHaveBeenCalled();
	});

	it("keeps the confirmation open and shows a failed commit inline", async () => {
		vi.mocked(startImportCommitAction).mockResolvedValue({
			success: false,
			error: "Import is already committing",
		} as never);
		render(<ImportReviewPage batchId="batch_1" summary={baseSummary} rows={[acceptedRow]} />);

		fireEvent.click(screen.getByRole("button", { name: /commit accepted rows/i }));
		fireEvent.click(await screen.findByRole("button", { name: "Commit rows" }));

		const dialog = await screen.findByRole("alertdialog");
		await waitFor(() => expect(dialog.querySelector("[role=alert]")?.textContent).toBeTruthy());
		expect(toast.success).not.toHaveBeenCalled();
	});

	it("does not commit when the confirmation is cancelled", async () => {
		render(<ImportReviewPage batchId="batch_1" summary={baseSummary} rows={[acceptedRow]} />);

		fireEvent.click(screen.getByRole("button", { name: /commit accepted rows/i }));
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(startImportCommitAction).not.toHaveBeenCalled();
	});

	it("does not start commit when blocked rows keep the button disabled", async () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, blockedRows: 1 }}
				rows={[
					{ ...acceptedRow, id: "row_blocked", rowStatus: "blocked", issueSeverity: "blocking" },
				]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /commit accepted rows/i }));

		expect(startImportCommitAction).not.toHaveBeenCalled();
	});

	it("does not start commit when there are no accepted rows", async () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, acceptedRows: 0 }}
				rows={[]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /commit accepted rows/i }));

		expect(startImportCommitAction).not.toHaveBeenCalled();
	});

	it("renders the title and summary values", () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, committedRows: 5 }}
				rows={[acceptedRow]}
			/>,
		);

		expect(screen.getByRole("heading", { name: "Import Review" })).toBeTruthy();
		expect(screen.getByText("Total")).toBeTruthy();
		expect(screen.getAllByText("Accepted").length).toBeGreaterThan(0);
		expect(screen.getByText("Rejected")).toBeTruthy();
		expect(screen.getByText("Blocked")).toBeTruthy();
		expect(screen.getByText("Committed")).toBeTruthy();
		expect(screen.getByText("Issues")).toBeTruthy();
		expect(screen.getByText("4")).toBeTruthy();
		expect(screen.getByText("2")).toBeTruthy();
		expect(screen.getByText("1")).toBeTruthy();
		expect(screen.getByText("5")).toBeTruthy();
		expect(screen.getByText("3")).toBeTruthy();
	});

	it("explains why the work operation held a row for review", () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, blockedRows: 2 }}
				rows={[
					{
						...acceptedRow,
						id: "row_overlap",
						rowStatus: "blocked",
						issueSeverity: "blocking",
						commitHold: { reason: "occupancy_conflict", occupants: [] },
					},
					{
						...acceptedRow,
						id: "row_future_reason",
						rowStatus: "blocked",
						issueSeverity: "blocking",
						commitHold: { reason: "a_reason_from_a_later_release" },
					},
				]}
			/>,
		);

		expect(
			screen.getByText("The time overlaps work already recorded for this employee."),
		).toBeTruthy();
		expect(screen.getByText("Held for review")).toBeTruthy();
	});

	it("pages through a work import's rows instead of cutting them off (#937)", () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, totalRows: 250 }}
				rows={[{ ...acceptedRow, id: "row_101" }]}
				paging={{ page: 2, pageCount: 3 }}
			/>,
		);

		const pages = screen.getByRole("navigation", { name: "Row pages" });
		expect(pages.textContent).toContain("Page 2 of 3");
		expect(screen.getByRole("link", { name: "Previous page" }).getAttribute("href")).toBe(
			"/settings/import/batch_1?page=1",
		);
		expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
			"/settings/import/batch_1?page=3",
		);
	});

	it("counts issue markers across the whole import, not just the shown page (#937)", () => {
		render(
			<ImportReviewPage
				batchId="batch_1"
				summary={{ ...baseSummary, totalRows: 250, blockingIssueRows: 140, warningIssueRows: 30 }}
				rows={[{ ...acceptedRow, id: "row_101", rowStatus: "blocked", issueSeverity: "blocking" }]}
				paging={{ page: 2, pageCount: 3 }}
			/>,
		);

		expect(
			screen.getByText("The import's rows include 140 blocking and 30 warning issue markers."),
		).toBeTruthy();
	});
});
