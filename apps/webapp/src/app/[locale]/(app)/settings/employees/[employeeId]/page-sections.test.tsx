/* @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FieldApi, FormApi } from "@tanstack/react-form";
import { cleanup, render, screen } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmployeeDetail } from "@/lib/query/use-employee";
import {
	EmployeeDetailHeader,
	EmployeeEditFormCard,
	EmployeeOverviewCard,
} from "./page-sections";
import {
	defaultFormValues,
	focusFirstInvalidEmployeeDetailField,
	showEmployeeSaveRefusal,
} from "./page-utils";

const userAvatarMock = vi.hoisted(() =>
	vi.fn(({ name }: { name?: string | null }) => (
		<div data-testid="user-avatar" data-name={name ?? ""} />
	)),
);

vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));

vi.mock("@/components/user-avatar", () => ({
	UserAvatar: userAvatarMock,
}));

vi.mock("@/lib/query", () => ({
	useEmployeeClockStatuses: () => ({ getStatus: () => "unknown" }),
}));

// The former badge translates on its own (#1439).
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string>) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => params?.[name] ?? ""),
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

global.ResizeObserver = class ResizeObserver {
	observe() {}
	unobserve() {}
	disconnect() {}
};

const translations = new Map([
	[
		"settings.employees.detailView.employeeInformation",
		"Mitarbeiterinformationen",
	],
	["settings.employees.detailView.team", "Team"],
	["settings.employees.detailView.status", "Status"],
	["settings.employees.detailView.statusActive", "Aktiv"],
	["settings.employees.detailView.workSchedule", "Arbeitszeitmodell"],
	["settings.employees.detailView.assignedVia", "Zugewiesen über: {source}"],
	["settings.employees.detailView.editTitle", "Mitarbeiter bearbeiten"],
	[
		"settings.employees.detailView.editDescription",
		"Freigegebene Mitarbeiterdaten aktualisieren",
	],
	["settings.employees.detailView.gender", "Geschlecht"],
	["settings.employees.detailView.genderMale", "Männlich"],
	["settings.employees.detailView.pronouns", "Pronomen"],
	["settings.employees.detailView.pronounsPlaceholder", "Pronomen auswählen"],
	["settings.employees.detailView.pronounsCustom", "Eigene Pronomen"],
	[
		"settings.employees.detailView.pronounsCustomPlaceholder",
		"Pronomen eingeben",
	],
	["settings.employees.detailView.position", "Position"],
	["settings.employees.detailView.positionPlaceholder", "Position eingeben"],
	[
		"settings.employees.detailView.positionDescription",
		"Stellenbezeichnung oder Rolle",
	],
	["settings.employees.detailView.personnelNumber", "Personalnummer"],
	["settings.employees.detailView.employeeNumberPlaceholder", "z. B. EMP-001"],
	[
		"settings.employees.detailView.personnelNumberDescription",
		"Die eigene Nummer Ihrer Organisation für diesen Mitarbeiter",
	],
	["settings.employees.detailView.startDate", "Startdatum"],
	[
		"settings.employees.detailView.startDateDescription",
		"Arbeitszeitsaldo wird ab diesem Datum verfolgt",
	],
	["settings.employees.detailView.systemRole", "Systemrolle"],
	[
		"settings.employees.detailView.systemRoleDescription",
		"Legt die Zugriffsebene im System fest",
	],
	["settings.employees.detailView.roleAdmin", "Admin"],
	[
		"settings.employees.detailView.roleAdminDescription",
		"Voller Systemzugriff",
	],
	["settings.employees.detailView.roleManager", "Manager"],
	["settings.employees.detailView.roleManagerDescription", "Teamübersicht"],
	["settings.employees.detailView.roleEmployee", "Mitarbeiter"],
	["settings.employees.detailView.roleEmployeeDescription", "Standardzugriff"],
	["settings.employees.detailView.contractType", "Vertragsart"],
	[
		"settings.employees.detailView.contractTypeDescription",
		"Legt fest, wie die Vergütung berechnet wird",
	],
	["settings.employees.detailView.contractFixed", "Festgehalt"],
	[
		"settings.employees.detailView.contractFixedDescription",
		"Vergütung auf Gehaltsbasis",
	],
	["settings.employees.detailView.contractHourly", "Stundenlohn"],
	[
		"settings.employees.detailView.contractHourlyDescription",
		"Bezahlung nach geleisteten Stunden",
	],
	[
		"settings.employees.detailView.contractTypeFromTerms",
		"Vertragsart und Lohn kommen aus den heute gültigen bestätigten Vertragsbedingungen.",
	],
	[
		"settings.employees.detailView.contractTypeChangeLink",
		"Unter Vertrag & Arbeitsmodell ändern",
	],
	["settings.employees.detailView.cancel", "Abbrechen"],
	["settings.employees.detailView.saveChanges", "Änderungen speichern"],
]);

const t = (
	key: string,
	defaultValue: string,
	values?: Record<string, string | number>,
) => {
	let value = translations.get(key) ?? defaultValue;
	for (const [name, replacement] of Object.entries(values ?? {})) {
		value = value.replace(`{${name}}`, String(replacement));
	}
	return value;
};

const employee = {
	id: "employee-1",
	organizationId: "org-1",
	employeeNumber: "EMP-001",
	pronouns: "he/him",
	isActive: true,
	team: { id: "team-1", name: "Umami" },
	managers: [],
	user: {
		id: "user-1",
		firstName: "Johannes",
		lastName: "Glier",
		name: "Johannes Glier",
		email: "johannes@umami-creative.de",
		image: null,
	},
} as EmployeeDetail;

const formValues = {
	gender: "male",
	pronouns: "he/him",
	position: "",
	employeeNumber: "EMP-001",
	startDate: "2024-05-01",
	birthday: "1990-05-01",
	role: "employee",
	contractType: "fixed",
	hourlyRate: "",
	teamId: "team-1",
};

function createForm(overrides: Partial<typeof formValues> = {}) {
	const values = { ...formValues, ...overrides };

	return {
		handleSubmit: vi.fn(),
		Field: ({
			name,
			children,
			validators,
		}: {
			name: keyof typeof values;
			children: (field: unknown) => React.ReactNode;
			validators?: {
				onSubmit?: (props: { value: string }) => string | undefined;
			};
		}) => {
			const error = validators?.onSubmit?.({
				value: String(values[name] ?? ""),
			});

			return children({
				name,
				state: { value: values[name], meta: { errors: error ? [error] : [] } },
				handleChange: vi.fn(),
				handleBlur: vi.fn(),
			});
		},
		Subscribe: ({
			selector,
			children,
		}: {
			selector: (state: {
				values: typeof values;
				isDirty: boolean;
				isSubmitting: boolean;
			}) => unknown;
			children: (value: unknown) => React.ReactNode;
		}) => children(selector({ values, isDirty: false, isSubmitting: false })),
	};
}

describe("employee detail page sections", () => {
	beforeEach(() => {
		userAvatarMock.mockClear();
	});

	it("shows a former employee as former since the day they left (#1439)", () => {
		render(
			<EmployeeOverviewCard
				employee={{ ...employee, isActive: false, isFormer: true, formerSince: "2026-10-12" }}
				schedule={null}
			/>,
		);

		expect(screen.getByText("Former since Oct 12, 2026")).toBeTruthy();
		expect(screen.queryByText("Active")).toBeNull();
		expect(screen.queryByText("Inactive")).toBeNull();
	});

	it("renders the detail view strings in German", () => {
		render(
			<EmployeeOverviewCard
				employee={employee}
				schedule={{
					policyName: "Vollzeit",
					hoursPerCycle: 40,
					scheduleCycle: "weekly",
					homeOfficeDaysPerCycle: 1,
					assignedVia: "Organisationsstandard",
				}}
				t={t}
			/>,
		);

		expect(screen.getByText("Mitarbeiterinformationen")).toBeTruthy();
		const displayName = screen.getByText("Johannes Glier (he/him)");
		expect(displayName).toBeTruthy();
		expect(displayName.className).toContain("break-words");
		expect(displayName.parentElement?.className).toContain("min-w-0");
		expect(screen.getByText("Aktiv")).toBeTruthy();
		expect(screen.getByText("Arbeitszeitmodell")).toBeTruthy();
		expect(screen.queryByText("Employee Information")).toBeNull();
		expect(screen.queryByText("Work Schedule")).toBeNull();
	});

	it("renders the overview name and avatar name from auth structured user fields", () => {
		const employeeWithStaleRootName = {
			...employee,
			firstName: "Stale",
			lastName: "Employee",
			user: {
				...employee.user,
				firstName: "Auth",
				lastName: "Source",
				name: "Fallback Person",
			},
		} as EmployeeDetail;

		render(
			<EmployeeOverviewCard
				employee={employeeWithStaleRootName}
				schedule={null}
				t={t}
			/>,
		);

		expect(screen.getByText("Auth Source (he/him)")).toBeTruthy();
		expect(screen.queryByText("Stale Employee")).toBeNull();
		expect(screen.queryByText("Fallback Person")).toBeNull();
		expect(userAvatarMock).toHaveBeenCalledWith(
			expect.objectContaining({ name: "Auth Source (he/him)" }),
			undefined,
		);
		expect(screen.getByTestId("user-avatar").getAttribute("data-name")).toBe(
			"Auth Source (he/him)",
		);
	});

	it("renders manager names from auth structured user fields", () => {
		const employeeWithManager = {
			...employee,
			managers: [
				{
					id: "manager-relation-1",
					isPrimary: true,
					manager: {
						id: "manager-1",
						userId: "manager-user-1",
						firstName: "Stale",
						lastName: "Manager",
						user: {
							id: "manager-user-1",
							firstName: "Auth",
							lastName: "Manager",
							name: "Fallback Manager",
							email: "manager@umami-creative.de",
							image: null,
						},
					},
				},
			],
		} as EmployeeDetail;

		render(
			<EmployeeOverviewCard
				employee={employeeWithManager}
				schedule={null}
				t={t}
			/>,
		);

		expect(screen.getByText("Auth Manager")).toBeTruthy();
		expect(screen.queryByText("Stale Manager")).toBeNull();
		expect(screen.queryByText("Fallback Manager")).toBeNull();
	});

	it("preserves the user display name when pronouns are absent", () => {
		render(
			<EmployeeOverviewCard
				employee={{
					...employee,
					firstName: "Stale",
					lastName: "Employee",
					pronouns: null,
					user: {
						...employee.user,
						firstName: "Auth",
						lastName: "Source",
						name: "Jo Glier",
					},
				}}
				schedule={null}
				t={t}
			/>,
		);

		expect(screen.getByText("Auth Source")).toBeTruthy();
		expect(screen.queryByText("Stale Employee")).toBeNull();
	});

	it("labels draft overview records and shows invitation status", () => {
		render(
			<EmployeeOverviewCard
				employee={
					{
						kind: "invitationDraft",
						id: "draft-1",
						user: {
							id: "draft-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							firstName: "Ada",
							lastName: "Lovelace",
						},
						team: null,
						role: "manager",
						pronouns: null,
						isActive: false,
						invitationStatus: "pending",
						realEmployeeId: null,
					} as EmployeeDetail
				}
				schedule={null}
			/>,
		);
		expect(screen.getByText("Draft")).toBeTruthy();
		expect(screen.getByText("pending")).toBeTruthy();
	});

	it("links accepted drafts to the active employee record", () => {
		render(
			<EmployeeOverviewCard
				employee={
					{
						kind: "invitationDraft",
						id: "draft-1",
						user: {
							id: "draft-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							firstName: "Ada",
							lastName: "Lovelace",
						},
						team: null,
						role: "manager",
						pronouns: null,
						isActive: false,
						invitationStatus: "accepted",
						realEmployeeId: "employee-1",
					} as EmployeeDetail
				}
				schedule={null}
			/>,
		);
		expect(
			screen
				.getByRole("link", { name: "Edit active employee" })
				.getAttribute("href"),
		).toBe("/settings/employees/employee-1");
	});

	it("guards real-employee-only sections behind the draft check", () => {
		const source = readFileSync(
			join(
				process.cwd(),
				"src/app/[locale]/(app)/settings/employees/[employeeId]/employee-detail-page-client.tsx",
			),
			"utf8",
		);
		expect(source).toContain("canShowRealEmployeeSections");
		expect(source).toContain("!isDraft");
		expect(source).toContain("canEditDraftDetails");
		expect(source).toContain("!employee.realEmployeeId");
	});

	it("renders invitation actions only for an invitation draft detail record", () => {
		const source = readFileSync(
			join(
				process.cwd(),
				"src/app/[locale]/(app)/settings/employees/[employeeId]/employee-detail-page-client.tsx",
			),
			"utf8",
		);

		expect(source).toContain(
			'import { EmployeeDraftActions } from "./employee-draft-actions"',
		);
		expect(source).toContain("canManageDraftActions");
		expect(source).toContain("<EmployeeDraftActions");
		expect(source).toContain("organizationId={employee.organizationId}");
		expect(source).toContain("encodedDraftEmployeeId={employee.encodedId}");
		expect(source).toContain("invitationId={employee.invitation.id}");
		expect(source).toContain("invitationStatus={employee.invitationStatus}");
		expect(source).not.toContain("email={employee.invitation.email}");
		expect(source).not.toContain("displayName={");
	});

	it("titles the page with the employee's name under the Employee Details scope", () => {
		render(<EmployeeDetailHeader t={t} employeeName="Alex Morgan" />);

		expect(
			screen.getByRole("heading", { level: 1, name: "Alex Morgan" }),
		).toBeTruthy();
		expect(screen.getByText("Employee Details")).toBeTruthy();
		expect(
			screen.getByRole("link", { name: "Back to employee list" }),
		).toBeTruthy();
	});

	it.each([undefined, null, "  "])(
		"falls back to the Employee Details title when the name is %j",
		(employeeName) => {
			render(<EmployeeDetailHeader t={t} employeeName={employeeName} />);

			expect(
				screen.getByRole("heading", { level: 1, name: "Employee Details" }),
			).toBeTruthy();
		},
	);

	it("uses the shared page header with a back link and wrapping actions", () => {
		render(
			<EmployeeDetailHeader
				t={t}
				actions={<button type="button">Employee actions</button>}
			/>,
		);

		const heading = screen.getByRole("heading", {
			level: 1,
			name: "Employee Details",
		});
		const back = screen.getByRole("link", { name: "Back to employee list" });
		const actions = screen.getByRole("button", {
			name: "Employee actions",
		}).parentElement;

		expect(heading).toBeTruthy();
		expect(back.getAttribute("href")).toBe("/settings/employees");
		// Actions wrap below the title on narrow widths instead of overflowing.
		expect(actions?.className).toContain("flex-wrap");
		expect(actions?.parentElement?.className).toContain("flex-wrap");
	});

	it("renders the edit form strings in German", () => {
		render(
			<EmployeeEditFormCard
				form={createForm() as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "terms", contractTypeToday: "fixed" }}
				isUpdating={false}
				onCancel={vi.fn()}
				t={t}
			/>,
		);

		expect(screen.getByText("Mitarbeiter bearbeiten")).toBeTruthy();
		expect(
			screen.getByText("Freigegebene Mitarbeiterdaten aktualisieren"),
		).toBeTruthy();
		expect(screen.queryByText("Vorname")).toBeNull();
		expect(screen.queryByText("Nachname")).toBeNull();
		expect(screen.getByText("Pronomen")).toBeTruthy();
		expect(screen.getByDisplayValue("he/him")).toBeTruthy();
		expect(screen.getByText("Systemrolle")).toBeTruthy();
		expect(screen.getByText("Standardzugriff")).toBeTruthy();
		expect(screen.getByText("Vertragsart")).toBeTruthy();
		expect(screen.getByText("Festgehalt")).toBeTruthy();
		expect(screen.getByText("Änderungen speichern")).toBeTruthy();
		expect(screen.queryByText("Change in Contract & Work Model")).toBeNull();
		expect(screen.queryByText("Edit Employee")).toBeNull();
		expect(screen.queryByText("System Role")).toBeNull();
		expect(screen.queryByText("Contract Type")).toBeNull();
	});

	it("shows today's contract type read-only for an employee, with no wage field", () => {
		render(
			<EmployeeEditFormCard
				form={createForm({ contractType: "hourly", hourlyRate: "42.50" }) as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "terms", contractTypeToday: "hourly" }}
				isUpdating={false}
				onCancel={vi.fn()}
			/>,
		);

		expect(screen.getByText("Contract Type")).toBeTruthy();
		expect(screen.getByText("Hourly")).toBeTruthy();
		expect(screen.queryByText("Fixed")).toBeNull();
		expect(screen.queryByText("Hourly Rate")).toBeNull();
		expect(screen.queryByDisplayValue("42.50")).toBeNull();
		expect(
			screen
				.getByRole("link", { name: "Change in Contract & Work Model" })
				.getAttribute("href"),
		).toBe("#employment-history");
	});

	describe("Team field (#1575)", () => {
		const interpolate = (_key: string, fallback: string, values?: Record<string, string | number>) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => String(values?.[name] ?? ""));
		const team = {
			currentTeam: { id: "team-1", name: "Umami" },
			options: [
				{ id: "team-1", name: "Umami" },
				{ id: "team-2", name: "Vertrieb" },
			],
		};
		const renderWithTeam = (teamId: string) =>
			render(
				<EmployeeEditFormCard
					form={createForm({ teamId }) as never}
					canEditManagerFields={true}
					canEditOrgAdminFields={true}
					contract={{ kind: "terms", contractTypeToday: "fixed" }}
					isUpdating={false}
					onCancel={vi.fn()}
					t={interpolate}
					team={team}
				/>,
			);

		it("says before saving that a move ends the old team membership", () => {
			renderWithTeam("team-2");
			expect(
				screen.getByText(
					"Saving moves this employee to Vertrieb. Their Umami team membership ends; their other team memberships stay.",
				),
			).toBeTruthy();
		});

		it("says before saving that clearing the team ends its membership", () => {
			renderWithTeam("");
			expect(
				screen.getByText(
					"Saving ends this employee's Umami team membership. Their next team membership, if any, becomes their primary team.",
				),
			).toBeTruthy();
		});

		it("says nothing while the team is unchanged, and has no Team field without team options", () => {
			renderWithTeam("team-1");
			expect(screen.getByText("Team")).toBeTruthy();
			expect(screen.queryByText(/team membership ends/)).toBeNull();
			cleanup();

			render(
				<EmployeeEditFormCard
					form={createForm() as never}
					canEditManagerFields={true}
					canEditOrgAdminFields={true}
					contract={{ kind: "terms", contractTypeToday: "fixed" }}
					isUpdating={false}
					onCancel={vi.fn()}
				/>,
			);
			expect(screen.queryByText("Team")).toBeNull();
		});
	});

	it("says when no confirmed terms are in force today", () => {
		render(
			<EmployeeEditFormCard
				form={createForm() as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "terms", contractTypeToday: null }}
				isUpdating={false}
				onCancel={vi.fn()}
			/>,
		);

		expect(screen.getByText("No confirmed terms today")).toBeTruthy();
	});

	it("keeps contract type and wage editable on an invitation draft", () => {
		render(
			<EmployeeEditFormCard
				form={createForm({ contractType: "hourly", hourlyRate: "42.50" }) as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "draft" }}
				isUpdating={false}
				onCancel={vi.fn()}
			/>,
		);

		expect(screen.getByText("Fixed")).toBeTruthy();
		expect(screen.getByText("Hourly Rate")).toBeTruthy();
		expect(screen.getByDisplayValue("42.50")).toBeTruthy();
		expect(screen.queryByRole("link", { name: "Change in Contract & Work Model" })).toBeNull();
	});

	it("shows actual employment start as read-only with the reviewed correction explanation", () => {
		render(
			<EmployeeEditFormCard
				form={createForm() as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "terms", contractTypeToday: "fixed" }}
				isUpdating={false}
				onCancel={vi.fn()}
				t={t}
			/>,
		);

		const startDateInput = screen.getByLabelText("Actual employment start");

		expect(startDateInput.hasAttribute("disabled")).toBe(true);
		expect(startDateInput.getAttribute("type")).toBe("date");
		expect(startDateInput.getAttribute("name")).toBe("startDate");
		expect(startDateInput.getAttribute("autocomplete")).toBe("off");
		expect((startDateInput as HTMLInputElement).value).toBe("2024-05-01");
		expect(
			screen.getByText("The actual joining date determines employment-based vacation allowance. Correct it in the reviewed employment correction below; time tracking has its own start date."),
		).toBeTruthy();
	});

	it("lets an org admin enter a birthday from 1900 up to today (#1579)", () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-06T12:00:00.000Z"));
		try {
			render(
				<EmployeeEditFormCard
					form={createForm() as never}
					canEditManagerFields={true}
					canEditOrgAdminFields={true}
					contract={{ kind: "terms", contractTypeToday: "fixed" }}
					isUpdating={false}
					onCancel={vi.fn()}
				/>,
			);

			const birthdayInput = screen.getByLabelText("Birthday") as HTMLInputElement;

			expect(birthdayInput.disabled).toBe(false);
			expect(birthdayInput.type).toBe("date");
			expect(birthdayInput.name).toBe("birthday");
			expect(birthdayInput.min).toBe("1900-01-01");
			expect(birthdayInput.max).toBe("2026-11-06");
			expect(birthdayInput.value).toBe("1990-05-01");
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not show a manager the birthday (#1579)", () => {
		render(
			<EmployeeEditFormCard
				form={createForm() as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={false}
				contract={{ kind: "terms", contractTypeToday: "fixed" }}
				isUpdating={false}
				onCancel={vi.fn()}
			/>,
		);

		expect(screen.queryByLabelText("Birthday")).toBeNull();
		expect(screen.queryByDisplayValue("1990-05-01")).toBeNull();
	});

	it("shows an inline error when employee pronouns are longer than 50 characters", () => {
		render(
			<EmployeeEditFormCard
				form={createForm({ pronouns: "x".repeat(51) }) as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "terms", contractTypeToday: "fixed" }}
				isUpdating={false}
				onCancel={vi.fn()}
				t={t}
			/>,
		);

		expect(
			screen.getByText("Pronouns must be 50 characters or less"),
		).toBeTruthy();
	});

	it("uses an example-style custom pronouns placeholder by default", () => {
		render(
			<EmployeeEditFormCard
				form={createForm({ pronouns: "xe/xem" }) as never}
				canEditManagerFields={true}
				canEditOrgAdminFields={true}
				contract={{ kind: "terms", contractTypeToday: "fixed" }}
				isUpdating={false}
				onCancel={vi.fn()}
			/>,
		);

		expect(
			screen.getByLabelText("Custom pronouns").getAttribute("placeholder"),
		).toBe("e.g., xe/xem…");
		expect(screen.getByLabelText("Custom pronouns").getAttribute("name")).toBe(
			"pronouns",
		);
	});

	it("focuses custom pronouns when it is the first invalid employee detail field", () => {
		render(<input aria-label="Custom pronouns" name="pronouns" />);
		const pronounsInput = screen.getByLabelText("Custom pronouns");

		focusFirstInvalidEmployeeDetailField({
			getFieldMeta: (fieldName: string) => ({
				errors:
					fieldName === "pronouns"
						? ["Pronouns must be 50 characters or less"]
						: [],
			}),
		} as never);

		expect(document.activeElement).toBe(pronounsInput);
	});

	it("focuses the personnel number when the save refused it as taken", () => {
		render(<input aria-label="Personnel number" name="employeeNumber" />);
		const form = new FormApi({ defaultValues: defaultFormValues });
		form.mount();
		new FieldApi({ form, name: "employeeNumber" }).mount();

		showEmployeeSaveRefusal(form as never, {
			error: "This personnel number belongs to Ada Holder.",
			refusal: "personnel_number_taken",
		});
		focusFirstInvalidEmployeeDetailField(form);

		expect(document.activeElement).toBe(screen.getByLabelText("Personnel number"));
	});
});
