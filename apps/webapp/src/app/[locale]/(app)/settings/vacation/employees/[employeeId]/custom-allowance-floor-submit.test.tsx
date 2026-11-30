/* @vitest-environment jsdom */

/**
 * #2137: HR switches the employee to a German-designated policy and saves an 18-day custom
 * allowance in one submission. The field warns against the selected policy before the save, the
 * save succeeds, and the toast warns with the floor as it stands after the write.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { describe, expect, it, vi } from "vitest";
import type { StatutoryFloor } from "@/lib/absences/prorated-allowance";

const mocks = vi.hoisted(() => ({
	getEmployeeVacationBalance: vi.fn(),
	getEmployeeAllowance: vi.fn(),
	getEmployeeAdjustmentSummary: vi.fn(),
	getStatutoryFloorPreview: vi.fn(),
	updateEmployeeAllowance: vi.fn(),
	createVacationAdjustmentAction: vi.fn(),
	getVacationPolicies: vi.fn(),
	getEmployeePolicyAssignment: vi.fn(),
	setEmployeePolicyAssignment: vi.fn(),
	toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
	push: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback?: string, values?: Record<string, string | number>) => {
			let output = fallback ?? _key;
			for (const [key, value] of Object.entries(values ?? {})) {
				output = output.replaceAll(`{${key}}`, String(value));
			}
			return output;
		},
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/app/[locale]/(app)/approvals/actions", () => ({}));
vi.mock("../../actions", () => ({
	getEmployeeVacationBalance: mocks.getEmployeeVacationBalance,
	getEmployeeAllowance: mocks.getEmployeeAllowance,
	getEmployeeAdjustmentSummary: mocks.getEmployeeAdjustmentSummary,
	getStatutoryFloorPreview: mocks.getStatutoryFloorPreview,
	updateEmployeeAllowance: mocks.updateEmployeeAllowance,
	createVacationAdjustmentAction: mocks.createVacationAdjustmentAction,
}));
vi.mock("../../assignment-actions", () => ({
	getVacationPolicies: mocks.getVacationPolicies,
	getEmployeePolicyAssignment: mocks.getEmployeePolicyAssignment,
	setEmployeePolicyAssignment: mocks.setEmployeePolicyAssignment,
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/hooks/use-display-context", () => ({
	useDisplayContext: () => ({ locale: "en", timezone: "UTC" }),
}));
vi.mock("@/components/providers/view-refresh-provider", () => ({ useViewRefresh: vi.fn() }));
vi.mock("@/components/user-avatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/absences/historical-vacation-usage-card", () => ({
	HistoricalVacationUsageCard: () => null,
}));
vi.mock("@/components/absences/vacation-leave-review-card", () => ({
	VacationLeaveReviewCard: () => null,
}));
vi.mock("@/components/settings/vacation/employee-leave-notices", () => ({
	EmployeeLeaveNoticesCard: () => null,
}));
vi.mock("@/components/settings/vacation/employee-incapacity-reviews", () => ({
	EmployeeIncapacityReviewsCard: () => null,
}));
vi.mock("@/components/settings/vacation/severe-disability-status", () => ({
	SevereDisabilityStatusCard: () => null,
}));

const { EmployeeAllowanceEditPageClient } = await import("./employee-allowance-edit-page-client");

const youthFloor: StatutoryFloor = {
	days: 25,
	annualDays: 25,
	basis: "youth_minimum",
	proration: null,
};

function balanceView(allowance: Record<string, unknown>) {
	return {
		success: true,
		data: {
			timezone: "UTC",
			year: 2026,
			balance: {
				year: 2026,
				totalDays: Number(allowance.days),
				allowanceDays: Number(allowance.days),
				usedDays: 0,
				pendingDays: 0,
				remainingDays: Number(allowance.days),
				overdrawnDays: 0,
				allowance,
			},
			configuration: { status: "resolved" },
			policy: { name: "Own terms", defaultAnnualDays: "20" },
			accrualPolicy: false,
		},
	};
}

describe("saving a policy switch and a custom allowance together (#2137)", () => {
	it("warns against the selected policy before the save and with the saved floor after it", async () => {
		// Before: a policy without the German designation, so no floor.
		mocks.getEmployeeVacationBalance.mockResolvedValueOnce(
			balanceView({ fullAllowance: 20, days: 20, reason: { kind: "none", cause: "full_year" } }),
		);
		// After the write: the German policy's youth floor raises the 18 days to 25.
		mocks.getEmployeeVacationBalance.mockResolvedValue(
			balanceView({
				fullAllowance: 25,
				days: 25,
				reason: { kind: "none", cause: "custom_allowance" },
				statutoryFloor: youthFloor,
				customAllowanceDays: 18,
			}),
		);
		mocks.getEmployeeAllowance.mockResolvedValue({
			success: true,
			data: {
				user: { name: "Mia Young", email: "mia@example.test", image: null },
				team: null,
				position: null,
				role: "employee",
				vacationAllowances: [],
			},
		});
		mocks.getVacationPolicies.mockResolvedValue({
			success: true,
			data: [
				{ id: "own-terms", name: "Own terms", defaultAnnualDays: "20", isActive: true },
				{ id: "german", name: "German", defaultAnnualDays: "20", isActive: true },
			],
		});
		mocks.getEmployeePolicyAssignment.mockResolvedValue({
			success: true,
			data: { policyId: "own-terms", policy: { name: "Own terms" } },
		});
		mocks.getEmployeeAdjustmentSummary.mockResolvedValue({
			success: true,
			data: { manual: 0, accrual: 0, manualAdjustments: [] },
		});
		mocks.getStatutoryFloorPreview.mockResolvedValue({
			success: true,
			data: { floor: youthFloor, accrualPolicy: false },
		});
		mocks.setEmployeePolicyAssignment.mockResolvedValue({ success: true });
		mocks.updateEmployeeAllowance.mockResolvedValue({ success: true });

		const user = userEvent.setup();
		// A fulfilled thenable: `use(params)` reads it without suspending.
		const params = Object.assign(Promise.resolve({ employeeId: "employee-1" }), {
			status: "fulfilled",
			value: { employeeId: "employee-1" },
		});
		render(
			<Suspense fallback={null}>
				<EmployeeAllowanceEditPageClient params={params} organizationId="org-1" />
			</Suspense>,
		);

		const customDays = await screen.findByLabelText("Custom Annual Days (Optional)");
		await user.type(customDays, "18");
		// The current policy has no floor: no warning yet.
		expect(screen.queryByRole("status")).toBeNull();

		await user.click(screen.getByRole("combobox", { name: "Assigned Policy" }));
		await user.click(await screen.findByRole("option", { name: "German (20 days)" }));

		expect(mocks.getStatutoryFloorPreview).toHaveBeenCalledWith({
			employeeId: "employee-1",
			year: 2026,
			policyId: "german",
		});
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toContain(
				"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days.",
			),
		);

		await user.click(screen.getByRole("button", { name: "Save Changes" }));

		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
		expect(mocks.setEmployeePolicyAssignment).toHaveBeenCalledWith({
			employeeId: "employee-1",
			policyId: "german",
		});
		expect(mocks.updateEmployeeAllowance).toHaveBeenCalledWith({
			employeeId: "employee-1",
			year: 2026,
			data: { customAnnualDays: "18", customCarryoverDays: undefined },
		});
		expect(mocks.toast.success).toHaveBeenCalled();
		expect(mocks.toast.warning).toHaveBeenCalledWith(
			"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the balance uses 25 days.",
		);
	});
});
