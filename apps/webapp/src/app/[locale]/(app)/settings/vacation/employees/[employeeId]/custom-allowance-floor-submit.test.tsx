/* @vitest-environment jsdom */

/**
 * #2137: the custom allowance field warns against the loaded balance's statutory floor while the
 * policy is unchanged and the editor sees the whole balance. After a policy change, or for an
 * editor with a totals-only view (#2139), it only says the floor is checked on saving. The save
 * always succeeds, and the toast warns from the save's own `belowStatutoryMinimum`, never a floor.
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

/** What a viewer without the severe disability permission reads (#2139): totals only. */
const totalsOnlyBalance = {
	success: true,
	data: {
		timezone: "UTC",
		year: 2026,
		balance: {
			totalsOnly: true,
			year: 2026,
			totalDays: 20,
			usedDays: 0,
			pendingDays: 0,
			remainingDays: 20,
			overdrawnDays: 0,
		},
		configuration: { status: "resolved" },
		policy: { name: "Own terms", defaultAnnualDays: "20" },
		accrualPolicy: false,
	},
};

const youthWarning =
	"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the balance uses 25 days.";
const savedBelowMinimum =
	"The saved custom allowance is below the statutory minimum; the balance applies the minimum.";
const checkedOnSave = "The statutory floor will be checked when you save.";

function arrange(initialBalance: unknown) {
	vi.clearAllMocks();
	mocks.getEmployeeVacationBalance.mockResolvedValueOnce(initialBalance);
	// Any later balance read fails: a successful save must not depend on one.
	mocks.getEmployeeVacationBalance.mockRejectedValue(new Error("network"));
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
	mocks.setEmployeePolicyAssignment.mockResolvedValue({ success: true });
	// The server says only whether the saved allowance is below the floor, never the floor.
	mocks.updateEmployeeAllowance.mockResolvedValue({
		success: true,
		data: { belowStatutoryMinimum: true },
	});
	mocks.createVacationAdjustmentAction.mockResolvedValue({ success: true });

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
	return user;
}

async function saveAndExpectSuccess(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "Save Changes" }));
	await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
	expect(mocks.updateEmployeeAllowance).toHaveBeenCalledWith({
		employeeId: "employee-1",
		year: 2026,
		data: { customAnnualDays: "18", customCarryoverDays: undefined },
	});
	expect(mocks.toast.success).toHaveBeenCalled();
	expect(mocks.toast.warning).toHaveBeenCalledWith(savedBelowMinimum);
}

describe("the custom allowance save warning (#2137)", () => {
	it("warns in the field against the loaded floor while the policy is unchanged", async () => {
		const user = arrange(
			balanceView({
				fullAllowance: 25,
				days: 25,
				reason: { kind: "none", cause: "full_year" },
				statutoryFloor: youthFloor,
			}),
		);

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		expect(screen.getByRole("status").textContent).toBe(youthWarning);

		await saveAndExpectSuccess(user);
		expect(mocks.setEmployeePolicyAssignment).not.toHaveBeenCalled();
	});

	it("says the floor is checked on saving after a policy change, then warns from the save", async () => {
		const user = arrange(
			balanceView({ fullAllowance: 20, days: 20, reason: { kind: "none", cause: "full_year" } }),
		);

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		expect(screen.queryByRole("status")).toBeNull();
		await user.click(screen.getByRole("combobox", { name: "Assigned Policy" }));
		await user.click(await screen.findByRole("option", { name: "German (20 days)" }));
		expect(screen.getByRole("status").textContent).toBe(checkedOnSave);

		await saveAndExpectSuccess(user);
		expect(mocks.setEmployeePolicyAssignment).toHaveBeenCalledWith({
			employeeId: "employee-1",
			policyId: "german",
		});
	});

	it("gives an editor with a totals-only view the hint and the save's warning, never a floor", async () => {
		const user = arrange(totalsOnlyBalance);

		const customDays = await screen.findByLabelText("Custom Annual Days (Optional)");
		// Shown before anything is entered, too.
		expect(screen.getByRole("status").textContent).toBe(checkedOnSave);
		await user.type(customDays, "18");
		expect(screen.getByRole("status").textContent).toBe(checkedOnSave);

		await saveAndExpectSuccess(user);
	});

	it("finishes a successful save with an adjustment once, without a further balance read", async () => {
		const user = arrange(totalsOnlyBalance);

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		await user.type(screen.getByLabelText("Adjustment Days"), "2");
		await user.type(screen.getByLabelText("Reason for Adjustment"), "Bonus");

		await saveAndExpectSuccess(user);
		expect(mocks.createVacationAdjustmentAction).toHaveBeenCalledTimes(1);
		expect(mocks.getEmployeeVacationBalance).toHaveBeenCalledTimes(1);
	});

	it("saves the custom allowance again when the policy changes before a retry", async () => {
		const user = arrange(totalsOnlyBalance);
		// The adjustment fails once, after the custom allowance was saved.
		mocks.createVacationAdjustmentAction.mockResolvedValueOnce({
			success: false,
			error: "Adjustments are locked",
		});

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		await user.type(screen.getByLabelText("Adjustment Days"), "2");
		await user.type(screen.getByLabelText("Reason for Adjustment"), "Bonus");
		await user.click(screen.getByRole("button", { name: "Save Changes" }));
		await screen.findByText("Some changes were not saved");
		expect(mocks.updateEmployeeAllowance).toHaveBeenCalledTimes(1);

		// A different policy can change the floor: the retry saves and checks the allowance again.
		await user.click(screen.getByRole("combobox", { name: "Assigned Policy" }));
		await user.click(await screen.findByRole("option", { name: "German (20 days)" }));
		await user.click(screen.getByRole("button", { name: "Retry unsaved changes" }));

		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
		expect(mocks.updateEmployeeAllowance).toHaveBeenCalledTimes(2);
		expect(mocks.setEmployeePolicyAssignment).toHaveBeenCalledTimes(1);
		expect(mocks.createVacationAdjustmentAction).toHaveBeenCalledTimes(2);
	});

	it("gives no warning when the save could not tell whether the allowance is below the floor", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.updateEmployeeAllowance.mockResolvedValue({
			success: true,
			data: { belowStatutoryMinimum: null },
		});

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		await user.click(screen.getByRole("button", { name: "Save Changes" }));

		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
		expect(mocks.toast.success).toHaveBeenCalled();
		expect(mocks.toast.warning).not.toHaveBeenCalled();
	});
});
