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

	it("requires a reason before recording that no restoration is made", async () => {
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
		expect(await screen.findByText("Document why no restoration is made.")).toBeTruthy();
		expect(reviewSevereDisabilityLeaveDifference).not.toHaveBeenCalled();

		fireEvent.change(screen.getByRole("textbox"), { target: { value: "Granted by contract" } });
		fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
		await waitFor(() =>
			expect(reviewSevereDisabilityLeaveDifference).toHaveBeenCalledWith({
				employeeId: EMPLOYEE_ID,
				earningYear: 2026,
				differenceDays: 3,
				decision: "not_restored",
				reason: "Granted by contract",
			}),
		);
	});
});
