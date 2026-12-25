// @vitest-environment jsdom

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PayrollAccessForm } from "./payroll-access-form";

const { revokePayrollAccessGrantActionMock, savePayrollAccessActionMock } = vi.hoisted(() => ({
	revokePayrollAccessGrantActionMock: vi.fn(),
	savePayrollAccessActionMock: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, unknown>) => {
			let translated = fallback;
			for (const [key, value] of Object.entries(params ?? {})) {
				translated = translated.replace(`{${key}}`, String(value));
			}
			return translated;
		},
	}),
}));
vi.mock("@/app/[locale]/(app)/settings/payroll-access/actions", () => ({
	revokePayrollAccessGrantAction: revokePayrollAccessGrantActionMock,
	savePayrollAccessAction: savePayrollAccessActionMock,
}));
vi.mock("@/components/employee-select", () => ({
	EmployeeSingleSelect: ({
		label,
		value,
		onChange,
		excludeIds = [],
		employees = [],
	}: {
		label?: string;
		value: string | null;
		onChange: (value: string | null) => void;
		excludeIds?: string[];
		employees?: Array<{
			id: string;
			user: { name: string | null; email: string };
		}>;
	}) => (
		<label>
			{label}
			<select
				aria-label={label}
				value={value ?? ""}
				onChange={(event) => onChange(event.target.value || null)}
			>
				<option value="">Select employee</option>
				{employees
					.filter((employee) => !excludeIds.includes(employee.id))
					.map((employee) => (
						<option key={employee.id} value={employee.id}>
							{employee.user.name ?? employee.user.email}
						</option>
					))}
			</select>
		</label>
	),
	EmployeeMultiSelect: ({
		label,
		value,
		onChange,
		employees = [],
	}: {
		label?: string;
		value: string[];
		onChange: (value: string[]) => void;
		employees?: Array<{
			id: string;
			user: { name: string | null; email: string };
		}>;
	}) => (
		<fieldset>
			<legend>{label}</legend>
			{employees.map((employee) => (
				<label key={employee.id}>
					<input
						type="checkbox"
						checked={value.includes(employee.id)}
						onChange={(event) =>
							onChange(
								event.target.checked
									? [...value, employee.id]
									: value.filter((id) => id !== employee.id),
							)
						}
					/>
					{employee.user.name ?? employee.user.email}
				</label>
			))}
		</fieldset>
	),
}));

beforeAll(() => {
	global.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});

describe("PayrollAccessForm", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		savePayrollAccessActionMock.mockResolvedValue({
			success: true,
			data: { grantId: "grant-id" },
		});
		revokePayrollAccessGrantActionMock.mockResolvedValue({
			success: true,
			data: { grantId: "grant-a" },
		});
	});

	it("revokes a payroll officer after confirmation", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" }]}
				departedEmployees={[]}
				teams={[]}
				initialGrants={[
					{
						id: "grant-a",
						payrollEmployeeId: "employee-a",
						scope: "all",
						teamIds: [],
						employeeIds: [],
					},
				]}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Revoke" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(dialog.textContent).toContain("Ada Lovelace");
		expect(revokePayrollAccessGrantActionMock).not.toHaveBeenCalled();

		await user.click(screen.getByRole("button", { name: "Revoke access" }));

		await waitFor(() =>
			expect(revokePayrollAccessGrantActionMock).toHaveBeenCalledWith({
				grantId: "grant-a",
			}),
		);
	});

	it("keeps a departed named employee visible and on the grant when it is re-saved", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" }]}
				departedEmployees={[
					{
						id: "employee-gone",
						name: "Former Colleague",
						email: "former@example.com",
						formerSince: null,
					},
				]}
				teams={[]}
				initialGrants={[
					{
						id: "grant-a",
						payrollEmployeeId: "employee-a",
						scope: "specific",
						teamIds: [],
						employeeIds: ["employee-gone"],
					},
				]}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Edit" }));

		expect(screen.getByRole("dialog", { name: "Edit payroll officer" })).toBeTruthy();

		expect(
			screen.getByRole<HTMLInputElement>("checkbox", {
				name: "Former Colleague",
			}).checked,
		).toBe(true);
		expect(
			screen.getByText(
				"Former Colleague left the organization. They stay on this grant until you remove them.",
			),
		).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Save payroll officer" }));

		await waitFor(() =>
			expect(savePayrollAccessActionMock).toHaveBeenCalledWith({
				payrollEmployeeId: "employee-a",
				scope: "specific",
				teamIds: [],
				employeeIds: ["employee-gone"],
			}),
		);
	});

	it("does not offer departed employees who are not on the grant", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" }]}
				departedEmployees={[
					{
						id: "employee-gone",
						name: "Former Colleague",
						email: "former@example.com",
						formerSince: null,
					},
				]}
				teams={[]}
				initialGrants={[]}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Add payroll officer" }));

		expect(screen.queryByRole("checkbox", { name: "Former Colleague" })).toBeNull();
		expect(screen.getByLabelText("Payroll officer").textContent).not.toContain("Former Colleague");
	});

	it("renders the payroll officer list empty state", () => {
		render(
			<PayrollAccessForm
				employees={[{ id: "employee-1", name: "Ada Lovelace", email: "ada@example.com" }]}
				departedEmployees={[]}
				teams={[{ id: "team-1", name: "Ops" }]}
				initialGrants={[]}
			/>,
		);

		expect(screen.queryByText("Payroll Officers")).toBeNull();
		expect(
			screen.queryByText(
				"Activate payroll officers and assign the teams or employees they can include in payroll workflows.",
			),
		).toBeNull();
		expect(screen.getByText("No payroll officers have been added yet.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Add payroll officer" })).toBeTruthy();
	});

	it("disables adding when no employees are available", () => {
		render(
			<PayrollAccessForm employees={[]} departedEmployees={[]} teams={[]} initialGrants={[]} />,
		);

		expect(
			screen.getByRole<HTMLButtonElement>("button", {
				name: "Add payroll officer",
			}).disabled,
		).toBe(true);
	});

	it("opens an editor for an existing payroll officer", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[
					{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" },
					{
						id: "employee-b",
						name: "Grace Hopper",
						email: "grace@example.com",
					},
				]}
				departedEmployees={[]}
				teams={[{ id: "team-ops", name: "Ops" }]}
				initialGrants={[
					{
						id: "grant-a",
						payrollEmployeeId: "employee-a",
						scope: "specific",
						teamIds: ["team-ops"],
						employeeIds: ["employee-a"],
					},
				]}
			/>,
		);

		expect(screen.getByText("Ada Lovelace")).toBeTruthy();
		expect(screen.getByText("1 teams, 1 employees")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Edit" }));

		expect(
			screen
				.getByRole("radio", { name: "Specific teams or employees" })
				.getAttribute("aria-checked"),
		).toBe("true");
		expect(screen.getByRole("switch", { name: "Ops" }).getAttribute("aria-checked")).toBe("true");
		expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Ada Lovelace" }).checked).toBe(
			true,
		);
	});

	it("hides specific team and employee controls for all access scope", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" }]}
				departedEmployees={[]}
				teams={[{ id: "team-ops", name: "Ops" }]}
				initialGrants={[]}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Add payroll officer" }));
		await user.click(screen.getByRole("radio", { name: "All teams and employees" }));

		expect(
			screen.getByRole("radio", { name: "All teams and employees" }).getAttribute("aria-checked"),
		).toBe("true");
		expect(screen.queryByRole("switch", { name: "Ops" })).toBeNull();
		expect(screen.queryByText("Employees")).toBeNull();
	});

	it("submits a specific payroll officer scope", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[
					{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" },
					{
						id: "employee-b",
						name: "Grace Hopper",
						email: "grace@example.com",
					},
				]}
				departedEmployees={[]}
				teams={[{ id: "team-ops", name: "Ops" }]}
				initialGrants={[]}
			/>,
		);

		expect(screen.queryByRole("dialog")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Add payroll officer" }));
		const panel = screen.getByRole("dialog", { name: "Add payroll officer" });
		expect(within(panel).getByLabelText("Payroll officer")).toBeTruthy();
		await user.selectOptions(screen.getByLabelText("Payroll officer"), "employee-a");
		await user.click(screen.getByRole("switch", { name: "Ops" }));
		await user.click(screen.getByRole("checkbox", { name: "Grace Hopper" }));
		const submitButton = screen.getByRole("button", {
			name: "Save payroll officer",
		});
		let submitEvent: Event | undefined;
		submitButton.closest("form")!.addEventListener(
			"submit",
			(event) => {
				submitEvent = event;
			},
			{ once: true },
		);
		await user.click(submitButton);
		expect(submitEvent?.defaultPrevented).toBe(true);

		await waitFor(() => expect(savePayrollAccessActionMock).toHaveBeenCalledTimes(1));
		expect(savePayrollAccessActionMock).toHaveBeenCalledWith({
			payrollEmployeeId: "employee-a",
			scope: "specific",
			teamIds: ["team-ops"],
			employeeIds: ["employee-b"],
		});
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("selects a team when its row is clicked and lays teams out in two columns", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" }]}
				departedEmployees={[]}
				teams={[
					{ id: "team-ops", name: "Ops" },
					{ id: "team-support", name: "Support" },
				]}
				initialGrants={[]}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Add payroll officer" }));

		expect(screen.getByTestId("payroll-access-team-grid").className).toContain("@sm:grid-cols-2");

		await user.click(screen.getByTestId("payroll-access-team-team-ops"));

		expect(screen.getByRole("switch", { name: "Ops" }).getAttribute("aria-checked")).toBe("true");
	});

	it("lists existing payroll officers and excludes them when adding another officer", async () => {
		const user = userEvent.setup();

		render(
			<PayrollAccessForm
				employees={[
					{ id: "employee-a", name: "Ada Lovelace", email: "ada@example.com" },
					{
						id: "employee-b",
						name: "Grace Hopper",
						email: "grace@example.com",
					},
				]}
				departedEmployees={[]}
				teams={[{ id: "team-ops", name: "Ops" }]}
				initialGrants={[
					{
						id: "grant-a",
						payrollEmployeeId: "employee-a",
						scope: "all",
						teamIds: [],
						employeeIds: [],
					},
				]}
			/>,
		);

		expect(screen.getByText("Ada Lovelace")).toBeTruthy();
		expect(screen.getByText("All teams and employees")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Add payroll officer" }));

		const officerSelect = screen.getByLabelText("Payroll officer");
		expect(officerSelect.textContent).not.toContain("Ada Lovelace");
		expect(officerSelect.textContent).toContain("Grace Hopper");
	});
});
