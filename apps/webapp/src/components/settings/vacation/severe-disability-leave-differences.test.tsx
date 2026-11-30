/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	getSevereDisabilityLeaveDifferences,
	reviewSevereDisabilityLeaveDifference,
} from "@/app/[locale]/(app)/settings/vacation/severe-disability-actions";
import type { SevereDisabilityLeaveDifferenceView } from "@/lib/absences/severe-disability/types";
import { SevereDisabilityLeaveDifferences } from "./severe-disability-leave-differences";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string | number>) =>
			fallback.replace(/\{(\w+)[^}]*\}/g, (_match, name: string) =>
				String(params?.[name] ?? `{${name}}`),
			),
	}),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/components/ui/action-panel", () => {
	const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
	return {
		ActionPanel: ({ children, open }: { children?: ReactNode; open: boolean }) =>
			open ? <div>{children}</div> : null,
		ActionPanelBody: Pass,
		ActionPanelContent: Pass,
		ActionPanelDescription: Pass,
		ActionPanelFooter: Pass,
		ActionPanelHeader: Pass,
		ActionPanelTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
	};
});

vi.mock("@/app/[locale]/(app)/settings/vacation/severe-disability-actions", () => ({
	getSevereDisabilityLeaveDifferences: vi.fn(),
	reviewSevereDisabilityLeaveDifference: vi.fn(),
}));

const EMPLOYEE_ID = "00000000-0000-4000-8000-000000000001";

const pending: SevereDisabilityLeaveDifferenceView = {
	employeeId: EMPLOYEE_ID,
	earningYear: 2026,
	committedDays: 0,
	derivedDays: 3,
	differenceDays: 3,
	review: null,
};

function renderDifferences() {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<SevereDisabilityLeaveDifferences employeeId={EMPLOYEE_ID} />
		</QueryClientProvider>,
	);
}

describe("SevereDisabilityLeaveDifferences", () => {
	beforeEach(() => {
		vi.mocked(getSevereDisabilityLeaveDifferences).mockReset();
		vi.mocked(reviewSevereDisabilityLeaveDifference).mockReset();
	});

	it("renders nothing without differences (or without the permission)", async () => {
		vi.mocked(getSevereDisabilityLeaveDifferences).mockResolvedValue({
			success: true,
			data: null,
		} as never);
		const { container } = renderDifferences();
		await waitFor(() => expect(getSevereDisabilityLeaveDifferences).toHaveBeenCalled());
		expect(container.innerHTML).toBe("");
	});

	it("requires one of the fixed reasons before recording that no restoration is made", async () => {
		vi.mocked(getSevereDisabilityLeaveDifferences).mockResolvedValue({
			success: true,
			data: [pending],
		} as never);
		vi.mocked(reviewSevereDisabilityLeaveDifference).mockResolvedValue({
			success: true,
			data: { id: "r1", restoredDays: 0, restoredIntoYear: null },
		} as never);
		renderDifferences();

		expect(await screen.findByText("Pending review")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Review" }));
		fireEvent.click(screen.getByLabelText("Do not restore"));
		fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
		expect(await screen.findByText("Choose why no restoration is made.")).toBeTruthy();
		expect(reviewSevereDisabilityLeaveDifference).not.toHaveBeenCalled();
		// No free text anywhere: only the fixed reasons.
		expect(screen.queryByRole("textbox")).toBeNull();

		fireEvent.click(screen.getByLabelText("Already granted or compensated outside Z8"));
		fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
		await waitFor(() =>
			expect(reviewSevereDisabilityLeaveDifference).toHaveBeenCalledWith({
				employeeId: EMPLOYEE_ID,
				earningYear: 2026,
				baselineDays: 0,
				derivedDays: 3,
				decision: "not_restored",
				reasonCode: "granted_outside_z8",
			}),
		);
	});

	it("closes the panel and reloads when the difference changed meanwhile", async () => {
		vi.mocked(getSevereDisabilityLeaveDifferences).mockResolvedValue({
			success: true,
			data: [pending],
		} as never);
		vi.mocked(reviewSevereDisabilityLeaveDifference).mockResolvedValue({
			success: false,
			error: "The difference changed since you opened it.",
			refusal: "difference_changed",
		} as never);
		renderDifferences();

		fireEvent.click(await screen.findByRole("button", { name: "Review" }));
		expect(screen.getByRole("heading", { level: 2 })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
		await waitFor(() => expect(screen.queryByRole("heading", { level: 2 })).toBeNull());
		expect(getSevereDisabilityLeaveDifferences).toHaveBeenCalledTimes(2);
	});

	it("sends a restoration with the shown baseline and no note", async () => {
		vi.mocked(getSevereDisabilityLeaveDifferences).mockResolvedValue({
			success: true,
			data: [pending],
		} as never);
		vi.mocked(reviewSevereDisabilityLeaveDifference).mockResolvedValue({
			success: true,
			data: { id: "r1", restoredDays: 3, restoredIntoYear: 2027 },
		} as never);
		renderDifferences();

		fireEvent.click(await screen.findByRole("button", { name: "Review" }));
		expect(screen.queryByRole("textbox")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
		await waitFor(() =>
			expect(reviewSevereDisabilityLeaveDifference).toHaveBeenCalledWith({
				employeeId: EMPLOYEE_ID,
				earningYear: 2026,
				baselineDays: 0,
				derivedDays: 3,
				decision: "restored",
				reasonCode: null,
			}),
		);
	});
});
