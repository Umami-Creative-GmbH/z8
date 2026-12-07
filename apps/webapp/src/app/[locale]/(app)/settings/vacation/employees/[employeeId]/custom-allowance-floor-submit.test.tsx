/* @vitest-environment jsdom */

/**
 * #2137: the custom allowance field warns against the loaded balance's statutory floor while the
 * policy is unchanged and the editor sees the whole balance. After a policy change, or for an
 * editor with a totals-only view (#2139), it only says the floor is checked on saving. The save
 * is never blocked by it, and the toast warns from the save's own `belowStatutoryMinimum`, never a
 * floor.
 *
 * #2202: the editor sends its filled-in sections as one save.
 */

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { describe, expect, it, vi } from "vitest";
import type { StatutoryFloor } from "@/lib/absences/prorated-allowance";

const mocks = vi.hoisted(() => ({
	getEmployeeVacationBalance: vi.fn(),
	getEmployeeAllowance: vi.fn(),
	getEmployeeAdjustmentSummary: vi.fn(),
	saveEmployeeAllowanceAction: vi.fn(),
	getVacationPolicies: vi.fn(),
	getEmployeePolicyAssignment: vi.fn(),
	toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
	push: vi.fn(),
	refreshView: undefined as (() => Promise<unknown>) | undefined,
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
}));
vi.mock("../../assignment-actions", () => ({
	getVacationPolicies: mocks.getVacationPolicies,
	getEmployeePolicyAssignment: mocks.getEmployeePolicyAssignment,
}));
vi.mock("../../employee-allowance-actions", () => ({
	saveEmployeeAllowanceAction: mocks.saveEmployeeAllowanceAction,
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/hooks/use-display-context", () => ({
	useDisplayContext: () => ({ locale: "en", timezone: "UTC" }),
}));
vi.mock("@/components/providers/view-refresh-provider", () => ({
	useViewRefresh: (handler: () => Promise<unknown>) => {
		mocks.refreshView = handler;
	},
}));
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
	// The server says only whether the saved allowance is below the floor, never the floor.
	mocks.saveEmployeeAllowanceAction.mockResolvedValue({
		success: true,
		data: { belowStatutoryMinimum: true },
	});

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

type User = ReturnType<typeof userEvent.setup>;

const save = (user: User) => user.click(screen.getByRole("button", { name: "Save Changes" }));

async function choosePolicy(user: User, name: string) {
	await user.click(await screen.findByRole("combobox", { name: "Assigned Policy" }));
	await user.click(await screen.findByRole("option", { name }));
}

async function enterAdjustment(user: User, days: string, reason: string) {
	await user.type(await screen.findByLabelText("Adjustment Days"), days);
	await user.type(screen.getByLabelText("Reason for Adjustment"), reason);
}

function fieldValues() {
	const valueOf = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
	return {
		annual: valueOf("Custom Annual Days (Optional)"),
		days: valueOf("Adjustment Days"),
		reason: valueOf("Reason for Adjustment"),
	};
}

const storedAllowance = (customAnnualDays: string) => ({
	success: true,
	data: {
		user: { name: "Mia Young", email: "mia@example.test", image: null },
		team: null,
		position: null,
		role: "employee",
		vacationAllowances: [{ customAnnualDays, customCarryoverDays: null }],
	},
});

const adjustmentHistory = (reason: string) => ({
	success: true,
	data: {
		manual: 2,
		accrual: 0,
		manualAdjustments: [
			{
				id: reason,
				days: 2,
				reason,
				adjustedByName: "Ada",
				createdAt: "2026-12-06T10:00:00Z",
			},
		],
	},
});

/** Someone else's save: other stored values for every read from now on. */
function storeElsewhere() {
	const { data } = totalsOnlyBalance;
	mocks.getEmployeeVacationBalance.mockResolvedValue({
		success: true,
		data: { ...data, balance: { ...data.balance, remainingDays: 12 } },
	});
	mocks.getEmployeeAllowance.mockResolvedValue(storedAllowance("30"));
	mocks.getEmployeePolicyAssignment.mockResolvedValue({
		success: true,
		data: { policyId: "german", policy: { name: "German" } },
	});
	mocks.getEmployeeAdjustmentSummary.mockResolvedValue(adjustmentHistory("Elsewhere"));
}

const refreshView = () => act(async () => mocks.refreshView?.());
/** The payloads sent so far, oldest first. */
const sentSaves = () => mocks.saveEmployeeAllowanceAction.mock.calls.map(([payload]) => payload);

const uuid = expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);

async function saveAndExpectSuccess(user: User, sections: Record<string, unknown>) {
	await save(user);
	await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
	expect(sentSaves()).toEqual([{ employeeId: "employee-1", year: 2026, ...sections }]);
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

		await saveAndExpectSuccess(user, { customAllowance: { annualDays: "18" } });
	});

	it("says the floor is checked on saving after a policy change, then warns from the save", async () => {
		const user = arrange(
			balanceView({ fullAllowance: 20, days: 20, reason: { kind: "none", cause: "full_year" } }),
		);

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		expect(screen.queryByRole("status")).toBeNull();
		await choosePolicy(user, "German (20 days)");
		expect(screen.getByRole("status").textContent).toBe(checkedOnSave);

		await saveAndExpectSuccess(user, {
			policy: { policyId: "german" },
			customAllowance: { annualDays: "18" },
		});
	});

	it("gives an editor with a totals-only view the hint and the save's warning, never a floor", async () => {
		const user = arrange(totalsOnlyBalance);

		const customDays = await screen.findByLabelText("Custom Annual Days (Optional)");
		// Shown before anything is entered, too.
		expect(screen.getByRole("status").textContent).toBe(checkedOnSave);
		await user.type(customDays, "18");
		expect(screen.getByRole("status").textContent).toBe(checkedOnSave);

		await saveAndExpectSuccess(user, { customAllowance: { annualDays: "18" } });
	});

	it.each([null, false])("gives no warning when the save answers %s", async (answer) => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockResolvedValue({
			success: true,
			data: { belowStatutoryMinimum: answer },
		});

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		await save(user);

		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
		expect(mocks.toast.success).toHaveBeenCalled();
		expect(mocks.toast.warning).not.toHaveBeenCalled();
	});
});

describe("saving the allowance as one operation (#2202)", () => {
	it("sends every filled-in section in one call, without a further balance read", async () => {
		const user = arrange(totalsOnlyBalance);

		await user.type(await screen.findByLabelText("Carryover Days (Optional)"), "3");
		await choosePolicy(user, "Use default");
		await enterAdjustment(user, "2", "Bonus");

		await saveAndExpectSuccess(user, {
			policy: { policyId: null },
			customAllowance: { carryoverDays: "3" },
			adjustment: { id: uuid, days: "2", reason: "Bonus" },
		});
		expect(mocks.getEmployeeVacationBalance).toHaveBeenCalledTimes(1);
	});

	// The router keeps a visited page's state, so the editor can be used again after a save.
	it("ends the adjustment draft on success, so the next one gets its own id", async () => {
		const user = arrange(totalsOnlyBalance);

		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(1));
		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(2));

		const [first, second] = sentSaves();
		expect(second.adjustment).toEqual({ id: uuid, days: "2", reason: "Bonus" });
		expect(second.adjustment.id).not.toBe(first.adjustment.id);
	});

	it("keeps the entered values on a refusal and names the refused section", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockResolvedValueOnce({
			success: false,
			code: "ValidationError",
			refusal: "policy_configuration",
			details: { section: "policy" },
			error: "raw server text",
		});

		await choosePolicy(user, "German (20 days)");
		await enterAdjustment(user, "2", "Bonus");
		// Submitted with Enter, the focus still in a number field.
		await user.type(screen.getByLabelText("Custom Annual Days (Optional)"), "18{Enter}");

		const alert = await screen.findByRole("alert");
		expect(within(alert).getByText("The policy assignment was refused")).toBeTruthy();
		expect(
			within(alert).getByText(
				"This policy can't apply from today. Choose another one or check its configuration.",
			),
		).toBeTruthy();
		expect(alert.textContent).not.toContain("raw server text");
		expect(fieldValues()).toEqual({ annual: "18", days: "2", reason: "Bonus" });
		expect(screen.getByRole("combobox", { name: "Assigned Policy" }).textContent).toContain(
			"German",
		);
		expect(mocks.push).not.toHaveBeenCalled();

		// The same draft, corrected: still its one id.
		await choosePolicy(user, "Own terms (20 days)");
		await save(user);
		await waitFor(() => expect(mocks.push).toHaveBeenCalled());
		expect(screen.queryByRole("alert")).toBeNull();
		const [refused, corrected] = sentSaves();
		expect(corrected).toEqual({ ...refused, policy: undefined });
	});

	it("names a refused adjustment", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockResolvedValueOnce({
			success: false,
			code: "ValidationError",
			refusal: "adjustment_needs_employee_profile",
			details: { section: "adjustment" },
			error: "raw",
		});

		await enterAdjustment(user, "2", "Bonus");
		await save(user);

		const alert = await screen.findByRole("alert");
		expect(within(alert).getByText("The manual adjustment was refused")).toBeTruthy();
		expect(
			within(alert).getByText(
				"Only someone with an employee profile in this organization can record an adjustment.",
			),
		).toBeTruthy();
	});

	it("keeps refused values through a view refresh, also in an untouched form", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.getEmployeeAllowance.mockResolvedValueOnce(storedAllowance("18"));
		mocks.saveEmployeeAllowanceAction.mockResolvedValueOnce({
			success: false,
			code: "AuthorizationError",
			error: "raw",
		});

		await screen.findByDisplayValue("18");
		await save(user);
		await screen.findByText("The save was refused");
		storeElsewhere();
		await refreshView();

		await screen.findByText("Elsewhere");
		expect(fieldValues().annual).toBe("18");
		expect(screen.getByText("The save was refused")).toBeTruthy();
	});

	it.each([
		["ValidationError", "Check your input and try again."],
		["AuthenticationError", "Sign in to continue."],
		["AuthorizationError", "You do not have access to this setting."],
		["NotFoundError", "This employee was not found in your organization."],
	])("takes a %s of the first attempt as a definite refusal", async (code, message) => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockResolvedValueOnce({ success: false, code, error: "raw" });

		await enterAdjustment(user, "2", "Bonus");
		await save(user);

		const alert = await screen.findByRole("alert");
		expect(within(alert).getByText("The save was refused")).toBeTruthy();
		expect(within(alert).getByText(message)).toBeTruthy();
		expect(fieldValues()).toEqual({ annual: "", days: "2", reason: "Bonus" });
		expect(screen.getByLabelText("Adjustment Days").matches(":disabled")).toBe(false);
	});
});

describe("a save without a definite answer (#2202)", () => {
	const lostResponse = () => Promise.reject(new TypeError("Failed to fetch"));

	function expectReadOnly(readOnly: boolean) {
		const controls = [
			screen.getByRole("combobox", { name: "Assigned Policy" }),
			screen.getByLabelText("Custom Annual Days (Optional)"),
			screen.getByLabelText("Carryover Days (Optional)"),
			screen.getByLabelText("Adjustment Days"),
			screen.getByLabelText("Reason for Adjustment"),
			screen.getByRole("button", { name: "Cancel" }),
			screen.getByRole("button", { name: "Save Changes" }),
		];
		expect(controls.map((control) => control.matches(":disabled"))).toEqual(
			controls.map(() => readOnly),
		);
	}

	const unconfirmed = () => screen.findByText("Save not confirmed");
	const retry = (user: User) => user.click(screen.getByRole("button", { name: "Retry" }));
	const discard = (user: User) =>
		user.click(screen.getByRole("button", { name: "Discard and reload" }));

	it.each([
		["a lost response", lostResponse],
		[
			"a database error",
			async () => ({ success: false, code: "DatabaseError", error: "raw server text" }),
		],
		[
			"an unknown error",
			async () => ({ success: false, code: "UNKNOWN_ERROR", error: "raw server text" }),
		],
	])("after %s keeps the payload, locks the form and resends it on Retry", async (_, answer) => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(answer).mockImplementationOnce(answer);

		await choosePolicy(user, "German (20 days)");
		await user.type(screen.getByLabelText("Custom Annual Days (Optional)"), "18");
		await enterAdjustment(user, "2", "Bonus");
		await save(user);

		await unconfirmed();
		expect(screen.getByRole("alert").textContent).not.toContain("raw server text");
		expectReadOnly(true);
		await user.type(screen.getByLabelText("Adjustment Days"), "5");
		expect(fieldValues()).toEqual({ annual: "18", days: "2", reason: "Bonus" });

		// Still no answer: still locked.
		await retry(user);
		await waitFor(() => expect(sentSaves()).toHaveLength(2));
		await unconfirmed();
		expectReadOnly(true);
		expect(mocks.push).not.toHaveBeenCalled();

		await retry(user);
		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/vacation/employees"));
		const [first, second, third] = sentSaves();
		expect(first).toEqual({
			employeeId: "employee-1",
			year: 2026,
			policy: { policyId: "german" },
			customAllowance: { annualDays: "18" },
			adjustment: { id: uuid, days: "2", reason: "Bonus" },
		});
		expect(second).toEqual(first);
		expect(third).toEqual(first);
		expect(screen.queryByText("Save not confirmed")).toBeNull();
	});

	it("locks the form while a save is on its way", async () => {
		const user = arrange(totalsOnlyBalance);
		const answer = Promise.withResolvers<unknown>();
		mocks.saveEmployeeAllowanceAction.mockReturnValueOnce(answer.promise);

		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await waitFor(() => expect(sentSaves()).toHaveLength(1));
		expectReadOnly(true);

		await act(async () => answer.resolve({ success: false, code: "ValidationError", error: "" }));
		expectReadOnly(false);
	});

	function expectFirstView() {
		expect(fieldValues().annual).toBe("18");
		expect(screen.getByText("Current balance: 20 days available")).toBeTruthy();
		expect(screen.getByText("Currently assigned: Own terms")).toBeTruthy();
		expect(screen.getByText("No manual adjustments in 2026.")).toBeTruthy();
	}

	it("freezes the view: a refresh reads nothing until the outcome is known", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.getEmployeeAllowance.mockResolvedValueOnce(storedAllowance("18"));
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(lostResponse);

		await screen.findByDisplayValue("18");
		await save(user);
		await unconfirmed();
		storeElsewhere();
		await refreshView();

		expectFirstView();
		expect(mocks.getEmployeeVacationBalance).toHaveBeenCalledTimes(1);

		// Discard and reload is the way to the stored values.
		await discard(user);
		await screen.findByText("Elsewhere");
		expect(fieldValues().annual).toBe("30");
	});

	it("drops a read that started before the save", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.getEmployeeAllowance.mockResolvedValueOnce(storedAllowance("18"));
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(lostResponse);

		await screen.findByDisplayValue("18");
		storeElsewhere();
		const history = Promise.withResolvers<unknown>();
		mocks.getEmployeeAdjustmentSummary.mockReturnValue(history.promise);
		// Not awaited: it waits for the history.
		await act(async () => void mocks.refreshView?.());
		expect(mocks.getEmployeeAdjustmentSummary).toHaveBeenCalledTimes(2);
		await save(user);
		await unconfirmed();
		await act(async () => history.resolve(adjustmentHistory("Elsewhere")));

		expectFirstView();
	});
	// A refused Retry saved nothing itself; whether the original save did is still unknown. An edit
	// sent with the recorded adjustment's id would be dropped as a replay, so none is possible.
	it.each([
		[{ code: "AuthenticationError" }, "The save was refused", "Sign in to continue."],
		[
			{ code: "AuthorizationError" },
			"The save was refused",
			"You do not have access to this setting.",
		],
		[
			{
				code: "ValidationError",
				refusal: "adjustment_replay_mismatch",
				details: { section: "adjustment" },
			},
			"The manual adjustment was refused",
			"This adjustment was already recorded with different details. Reload the page and check the adjustment history.",
		],
	])("stays unconfirmed when Retry is refused with %o", async (refusal, title, message) => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction
			.mockImplementationOnce(lostResponse)
			.mockResolvedValueOnce({ success: false, error: "raw server text", ...refusal });

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await unconfirmed();
		await retry(user);

		await screen.findByText(message);
		const alert = screen.getByRole("alert");
		expect(within(alert).getByText("Save not confirmed")).toBeTruthy();
		expect(within(alert).getByText(title)).toBeTruthy();
		expect(
			within(alert).getByText(
				"The retry saved nothing, but the original save may have gone through.",
			),
		).toBeTruthy();
		expect(alert.textContent).not.toContain("raw server text");
		expectReadOnly(true);
		await user.type(screen.getByLabelText("Custom Annual Days (Optional)"), "5");
		expect(fieldValues()).toEqual({ annual: "18", days: "2", reason: "Bonus" });
		expect(mocks.getEmployeeVacationBalance).toHaveBeenCalledTimes(1);

		await retry(user);
		await waitFor(() => expect(mocks.push).toHaveBeenCalled());
		const [first, second, third] = sentSaves();
		expect(first.adjustment.id).toEqual(uuid);
		expect(second).toEqual(first);
		expect(third).toEqual(first);
	});

	it("sends one Retry for two clicks at once", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(lostResponse);

		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await unconfirmed();
		const button = screen.getByRole("button", { name: "Retry" });
		await act(async () => {
			button.click();
			button.click();
		});

		await waitFor(() => expect(mocks.push).toHaveBeenCalled());
		expect(sentSaves()).toHaveLength(2);
	});
	it("discards the draft and its id, and loads the stored values", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(lostResponse);

		await user.type(await screen.findByLabelText("Custom Annual Days (Optional)"), "18");
		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await unconfirmed();
		expect(screen.getByRole("alert").textContent).toContain(
			"Discard and reload drops your entries here and loads the stored values. It does not undo the original save, which may have succeeded.",
		);

		mocks.getEmployeeVacationBalance.mockResolvedValueOnce(totalsOnlyBalance);
		mocks.getEmployeeAllowance.mockResolvedValueOnce(storedAllowance("21"));
		await discard(user);

		await screen.findByDisplayValue("21");
		expect(screen.queryByText("Save not confirmed")).toBeNull();
		expectReadOnly(false);
		expect(fieldValues()).toEqual({ annual: "21", days: "", reason: "" });

		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await waitFor(() => expect(sentSaves()).toHaveLength(2));
		const [original, next] = sentSaves();
		expect(next.adjustment.id).not.toBe(original.adjustment.id);
	});

	it("never offers the discarded draft again when the stored values cannot be loaded", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(lostResponse);

		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await unconfirmed();
		await discard(user);

		await screen.findByText("The employee's vacation allowance could not be loaded.");
		expect(screen.queryByLabelText("Adjustment Days")).toBeNull();
	});

	it("takes no new adjustment after a discard until the adjustment history has loaded", async () => {
		const user = arrange(totalsOnlyBalance);
		mocks.saveEmployeeAllowanceAction.mockImplementationOnce(lostResponse);

		await enterAdjustment(user, "2", "Bonus");
		await save(user);
		await unconfirmed();
		mocks.getEmployeeVacationBalance.mockResolvedValueOnce(totalsOnlyBalance);
		mocks.getEmployeeAdjustmentSummary.mockResolvedValueOnce({ success: false, error: "raw" });
		await discard(user);

		await screen.findByText(
			"The adjustment history could not be loaded. You can add an adjustment once it has.",
		);
		expect(screen.queryByText("No manual adjustments in 2026.")).toBeNull();
		expect(screen.getByLabelText("Adjustment Days").matches(":disabled")).toBe(true);
		expect(screen.getByLabelText("Reason for Adjustment").matches(":disabled")).toBe(true);
		// The rest stays usable, and loading the history again keeps it.
		await user.type(screen.getByLabelText("Custom Annual Days (Optional)"), "21");

		mocks.getEmployeeVacationBalance.mockResolvedValueOnce(totalsOnlyBalance);
		mocks.getEmployeeAdjustmentSummary.mockResolvedValueOnce(adjustmentHistory("Recorded bonus"));
		await user.click(screen.getByRole("button", { name: "Reload history" }));

		await screen.findByText("Recorded bonus");
		expectReadOnly(false);
		expect(fieldValues()).toEqual({ annual: "21", days: "", reason: "" });
	});
});

describe("the adjustment history of another year (#2202)", () => {
	it("is not shown for the new year, and no adjustment is taken without its own", async () => {
		const firstYear = balanceView({
			fullAllowance: 20,
			days: 20,
			reason: { kind: "none", cause: "full_year" },
		});
		const user = arrange(firstYear);
		mocks.getEmployeeAdjustmentSummary.mockResolvedValueOnce(adjustmentHistory("Bonus of 2026"));
		await screen.findByText("Bonus of 2026");
		await enterAdjustment(user, "2", "Bonus");

		mocks.getEmployeeVacationBalance.mockResolvedValue({
			success: true,
			data: {
				...firstYear.data,
				year: 2027,
				balance: { ...firstYear.data.balance, year: 2027 },
			},
		});
		mocks.getEmployeeAdjustmentSummary.mockResolvedValue({ success: false, error: "raw" });
		await refreshView();

		const unavailable =
			"The adjustment history could not be loaded. You can add an adjustment once it has.";
		await screen.findByText("Vacation Allowance for 2027");
		expect(screen.getByText(unavailable)).toBeTruthy();
		expect(screen.queryByText("Bonus of 2026")).toBeNull();
		expect(screen.getByText("Adjustments").nextElementSibling?.textContent).toBe("—");
		expect(screen.getByLabelText("Adjustment Days").matches(":disabled")).toBe(true);

		// The draft entered before is neither sent nor silently left out.
		await save(user);
		await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(unavailable));
		expect(sentSaves()).toEqual([]);

		mocks.getEmployeeAdjustmentSummary.mockResolvedValue(adjustmentHistory("Bonus of 2027"));
		await user.click(screen.getByRole("button", { name: "Reload history" }));
		await screen.findByText("Bonus of 2027");
		await save(user);
		await waitFor(() => expect(mocks.push).toHaveBeenCalled());
		expect(sentSaves()).toEqual([
			{
				employeeId: "employee-1",
				year: 2027,
				adjustment: { id: uuid, days: "2", reason: "Bonus" },
			},
		]);
	});

	it("stays after a failed refresh within its year", async () => {
		arrange(totalsOnlyBalance);
		mocks.getEmployeeAdjustmentSummary.mockResolvedValueOnce(adjustmentHistory("Bonus of 2026"));
		await screen.findByText("Bonus of 2026");

		storeElsewhere();
		mocks.getEmployeeAdjustmentSummary.mockResolvedValue({ success: false, error: "raw" });
		await refreshView();

		await screen.findByText("Current balance: 12 days available");
		expect(screen.getByText("Bonus of 2026")).toBeTruthy();
		expect(screen.getByLabelText("Adjustment Days").matches(":disabled")).toBe(false);
	});
});
