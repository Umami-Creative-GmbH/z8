/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	getSevereDisabilityStatus,
	recordSevereDisabilityPeriod,
	setSevereDisabilityAlreadyGrantedDays,
} from "@/app/[locale]/(app)/settings/vacation/severe-disability-actions";
import type { SevereDisabilityStatusView } from "@/lib/absences/severe-disability/types";
import { SevereDisabilityStatusCard } from "./severe-disability-status";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string>) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => params?.[name] ?? `{${name}}`),
	}),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/hooks/use-display-context", () => ({
	useDisplayContext: () => ({ locale: "en", timezone: "Europe/Berlin", timeFormat: "24h" }),
}));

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
	getSevereDisabilityStatus: vi.fn(),
	recordSevereDisabilityPeriod: vi.fn(),
	changeSevereDisabilityPeriod: vi.fn(),
	removeSevereDisabilityPeriod: vi.fn(),
	getSevereDisabilityLeaveDifferences: vi.fn(async () => ({ success: true, data: [] })),
	reviewSevereDisabilityLeaveDifference: vi.fn(),
	setSevereDisabilityAlreadyGrantedDays: vi.fn(),
}));

const EMPLOYEE_ID = "00000000-0000-4000-8000-000000000001";

const status: SevereDisabilityStatusView = {
	employeeId: EMPLOYEE_ID,
	employeeName: "Wanda Worker",
	today: "2026-11-29",
	periods: [
		{
			id: "00000000-0000-4000-8000-0000000000a1",
			validFrom: "2024-03-01",
			validUntil: null,
			createdAt: "2026-11-01T10:00:00.000Z",
			createdBy: "user-hr",
			createdByName: "Hanna HR",
			updatedAt: "2026-11-01T10:00:00.000Z",
			updatedBy: "user-hr",
			updatedByName: "Hanna HR",
		},
	],
	history: [],
	alreadyGranted: [],
	alreadyGrantedHistory: [],
};

function renderCard() {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<SevereDisabilityStatusCard employeeId={EMPLOYEE_ID} />
		</QueryClientProvider>,
	);
}

describe("SevereDisabilityStatusCard", () => {
	beforeEach(() => {
		vi.mocked(getSevereDisabilityStatus).mockReset();
		vi.mocked(recordSevereDisabilityPeriod).mockReset();
	});

	it("states that only recognised severe disability qualifies, not equal status", async () => {
		vi.mocked(getSevereDisabilityStatus).mockResolvedValue({ success: true, data: status });
		renderCard();

		expect(await screen.findByText(/Only a recognised severe disability qualifies/)).toBeTruthy();
		expect(
			screen.getByText(/Equal status \(Gleichstellung, § 151 Abs\. 3 SGB IX\) does not/),
		).toBeTruthy();
		expect(screen.getByText("From Mar 1, 2024, open-ended")).toBeTruthy();
		// A holder who arrives by link sees whose record it is.
		expect(screen.getByText("Employee: Wanda Worker")).toBeTruthy();
	});

	it("renders nothing for a viewer without the permission", async () => {
		vi.mocked(getSevereDisabilityStatus).mockResolvedValue({ success: true, data: null });
		const { container } = renderCard();

		await waitFor(() => expect(getSevereDisabilityStatus).toHaveBeenCalled());
		await waitFor(() => expect(container.textContent).toBe(""));
	});

	it("records a period from the dates entered, open-ended without a valid-until", async () => {
		vi.mocked(getSevereDisabilityStatus).mockResolvedValue({
			success: true,
			data: { ...status, periods: [] },
		});
		vi.mocked(recordSevereDisabilityPeriod).mockResolvedValue({
			success: true,
			data: { id: "00000000-0000-4000-8000-0000000000a2" },
		});
		renderCard();

		fireEvent.click(await screen.findByRole("button", { name: "Add period" }));
		// The form repeats the eligibility statement where HR decides.
		expect(screen.getAllByText(/Gleichstellung/)).toHaveLength(2);
		const validFrom = screen.getByLabelText("Valid from") as HTMLInputElement;
		expect(validFrom.value).toBe("2026-11-29");
		fireEvent.change(validFrom, { target: { value: "2025-07-01" } });
		fireEvent.click(screen.getByRole("button", { name: "Save period" }));

		await waitFor(() =>
			expect(recordSevereDisabilityPeriod).toHaveBeenCalledWith({
				employeeId: EMPLOYEE_ID,
				validFrom: "2025-07-01",
				validUntil: null,
			}),
		);
	});

	describe("already granted days (#2140)", () => {
		it("lists the days stated per leave year, with who last changed them", async () => {
			vi.mocked(getSevereDisabilityStatus).mockResolvedValue({
				success: true,
				data: {
					...status,
					alreadyGranted: [
						{
							leaveYear: 2026,
							days: 2.5,
							updatedAt: "2026-11-02T10:00:00.000Z",
							updatedByName: "Hanna HR",
						},
					],
				},
			});
			renderCard();

			expect(await screen.findByText("2026: 2.5 days already granted")).toBeTruthy();
			expect(screen.getAllByText("Last changed by Hanna HR").length).toBeGreaterThan(0);
		});

		it("states the days HR enters for a leave year, defaulting to the current year", async () => {
			vi.mocked(getSevereDisabilityStatus).mockResolvedValue({ success: true, data: status });
			vi.mocked(setSevereDisabilityAlreadyGrantedDays).mockResolvedValue({
				success: true,
				data: { saved: true },
			});
			renderCard();

			fireEvent.click(await screen.findByRole("button", { name: "State already granted days" }));
			// Only HR's stated amount counts, never a matching number elsewhere.
			expect(screen.getAllByText(/Only the days you state here count/).length).toBeGreaterThan(0);
			expect((screen.getByLabelText("Leave year") as HTMLInputElement).value).toBe("2026");
			fireEvent.change(screen.getByLabelText("Days already granted"), {
				target: { value: "2.5" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Save days" }));

			await waitFor(() =>
				expect(setSevereDisabilityAlreadyGrantedDays).toHaveBeenCalledWith({
					employeeId: EMPLOYEE_ID,
					leaveYear: 2026,
					days: 2.5,
				}),
			);
		});

		it("refuses more than two decimals before converting, so a tiny amount never clears a statement", async () => {
			vi.mocked(getSevereDisabilityStatus).mockResolvedValue({ success: true, data: status });
			vi.mocked(setSevereDisabilityAlreadyGrantedDays).mockReset();
			renderCard();

			fireEvent.click(await screen.findByRole("button", { name: "State already granted days" }));
			fireEvent.change(screen.getByLabelText("Days already granted"), {
				target: { value: "0.000000001" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Save days" }));

			expect(
				await screen.findByText(
					"Enter a number of days from 0 to 999.99, with at most two decimals.",
				),
			).toBeTruthy();
			expect(setSevereDisabilityAlreadyGrantedDays).not.toHaveBeenCalled();
		});

		it("refuses a leave year before 1900 in the form, like the database", async () => {
			vi.mocked(getSevereDisabilityStatus).mockResolvedValue({ success: true, data: status });
			vi.mocked(setSevereDisabilityAlreadyGrantedDays).mockReset();
			renderCard();

			fireEvent.click(await screen.findByRole("button", { name: "State already granted days" }));
			fireEvent.change(screen.getByLabelText("Leave year"), { target: { value: "1899" } });
			fireEvent.change(screen.getByLabelText("Days already granted"), { target: { value: "1" } });
			fireEvent.click(screen.getByRole("button", { name: "Save days" }));

			expect(await screen.findByText("Enter a leave year such as 2026.")).toBeTruthy();
			expect(setSevereDisabilityAlreadyGrantedDays).not.toHaveBeenCalled();
		});
	});
});
