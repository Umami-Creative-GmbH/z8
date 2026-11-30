// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildRecordAbsenceForEmployeeInput,
	getDefaultRecordAbsenceFormValues,
	validateRecordAbsenceFormDateRange,
} from "./record-absence-form-utils";
import { TeamAbsencesTable, TeamAbsencesTableLoading } from "./team-absences-table";

const routerPush = vi.fn();
const tolgeeTranslations = vi.hoisted(() => new Map<string, string>());
let mockedSearchParams = "search=old&page=2&pageSize=10&year=2026";

vi.mock("@tolgee/react", () => ({
	useTolgee: () => ({ getLanguage: () => "en" }),
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string | number>) =>
			Object.entries(params ?? {}).reduce(
				(message, [key, value]) => message.replaceAll(`{${key}}`, String(value)),
				tolgeeTranslations.get(_key) ?? fallback,
			),
	}),
}));

vi.mock("@/navigation", () => ({
	useRouter: () => ({ push: routerPush, refresh: vi.fn() }),
	Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}));

vi.mock("@/components/user-avatar", () => ({
	UserAvatar: ({
		image,
		name,
		seed,
	}: {
		image?: string | null;
		name?: string | null;
		seed: string;
	}) => (
		<span
			data-testid="user-avatar"
			data-image={image ?? ""}
			data-name={name ?? ""}
			data-seed={seed}
		/>
	),
}));

vi.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(mockedSearchParams),
}));

vi.mock("./actions", () => ({
	recordAbsenceForEmployee: vi.fn(),
}));

vi.mock("@/components/absences/deputy-picker", async (original) => ({
	...(await original<typeof import("@/components/absences/deputy-picker")>()),
	DeputyPicker: () => <div data-testid="deputy-picker" />,
}));

describe("TeamAbsencesTable", () => {
	beforeEach(() => {
		routerPush.mockClear();
		tolgeeTranslations.clear();
		mockedSearchParams = "search=old&page=2&pageSize=10&year=2026";
	});

	it("uses a visible table fallback while URL state resolves", () => {
		const source = readFileSync(
			"src/app/[locale]/(app)/team/absences/team-absences-table.tsx",
			"utf8",
		);

		expect(source).toContain("<Suspense fallback={<TeamAbsencesTableLoading />}>");
		expect(source).not.toContain("<Suspense fallback={null}>");
	});

	it("renders an immediate localized status while URL state resolves", () => {
		tolgeeTranslations.set("common:loading.teamAbsences", "Team-Abwesenheiten werden geladen");

		render(<TeamAbsencesTableLoading />);

		expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
		expect(screen.getByText("Team-Abwesenheiten werden geladen")).toBeTruthy();
	});

	it("renders translated table controls and accessible labels", () => {
		tolgeeTranslations.set("team.absences.filters.searchPlaceholder", "Mitarbeiter suchen…");
		tolgeeTranslations.set("team.absences.filters.searchLabel", "Mitarbeiter suchen");
		tolgeeTranslations.set("team.absences.filters.searchSubmit", "Suchen");
		tolgeeTranslations.set("team.absences.filters.allTeams", "Alle Teams");
		tolgeeTranslations.set("team.absences.table.employee", "Mitarbeiter");
		tolgeeTranslations.set("team.absences.table.actions", "Aktionen");
		tolgeeTranslations.set("team.absences.sort.ascending", "aufsteigend");
		tolgeeTranslations.set(
			"team.absences.sort.byWithDirection",
			"Nach {label} sortieren ({direction})",
		);
		tolgeeTranslations.set(
			"team.absences.actions.recordForEmployee",
			"Abwesenheit für {name} erfassen",
		);
		tolgeeTranslations.set("team.absences.pagination.page", "Seite {page} von {pageCount}");

		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search=""
			/>,
		);

		expect(screen.getByRole("searchbox", { name: "Mitarbeiter suchen" })).toHaveProperty(
			"placeholder",
			"Mitarbeiter suchen…",
		);
		expect(screen.getByRole("button", { name: "Suchen" })).toBeTruthy();
		expect(screen.getByText("Alle Teams")).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: /mitarbeiter/i })).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: "Aktionen" })).toBeTruthy();
		expect(
			screen.getByRole("button", {
				name: "Nach Mitarbeiter sortieren (aufsteigend)",
			}),
		).toBeTruthy();
		expect(
			screen.getByRole("button", {
				name: "Abwesenheit für Ada Lovelace erfassen",
			}),
		).toBeTruthy();
		expect(screen.getByText("Seite 1 von 1")).toBeTruthy();
	});

	it("submits search through URL params and resets to the first page", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 0,
					page: 2,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 0,
				}}
				categories={[]}
				search="old"
			/>,
		);

		fireEvent.change(screen.getByRole("searchbox", { name: /search employees/i }), {
			target: { value: "Ada" },
		});
		fireEvent.click(screen.getByRole("button", { name: /search/i }));

		expect(routerPush).toHaveBeenCalledWith(
			"/team/absences?search=Ada&page=1&pageSize=10&year=2026",
		);
	});

	it("renders an empty state when no employees match", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 0,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 0,
				}}
				categories={[]}
				search=""
			/>,
		);

		expect(screen.getByRole("status", { name: /no employees found/i })).toBeTruthy();
		expect(screen.getByText(/try adjusting filters/i)).toBeTruthy();
	});

	it("renders metrics and opens the record absence dialog", async () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: "https://example.com/ada.png",
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[
					{
						id: "category-sick",
						name: "Sick Leave",
						type: "sick",
						color: null,
						requiresApproval: true,
						countsAgainstVacation: false,
					},
				]}
				search=""
			/>,
		);

		expect(screen.getByText("Ada Lovelace")).toBeTruthy();
		expect(screen.getByTestId("user-avatar").getAttribute("data-image")).toBe(
			"https://example.com/ada.png",
		);
		expect(screen.getByTestId("user-avatar").getAttribute("data-seed")).toBe("user-1");
		expect(screen.getByText("24")).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: /employee/i }).getAttribute("aria-sort")).toBe(
			"ascending",
		);
		expect(screen.getByRole("columnheader", { name: /pending/i }).className).not.toContain(
			"hidden",
		);
		expect(screen.getByRole("columnheader", { name: /sick/i }).className).not.toContain("hidden");
		const recordButton = screen.getByRole("button", {
			name: "Record absence for Ada Lovelace",
		});
		expect(recordButton.textContent).toContain("Record absence");
		expect(recordButton.closest("div.rounded-lg")?.className).not.toContain("overflow-hidden");

		fireEvent.click(recordButton);
		expect(screen.getByRole("heading", { name: "Record absence for Ada Lovelace" })).toBeTruthy();
		expect(document.querySelector('[data-slot="action-panel-content"]')).toBeTruthy();
	});

	it("does not render absence entries below employee email addresses", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
							absences: [
								{
									id: "absence-1",
									category: { name: "Sick Leave", type: "sick", color: null },
									sickDetail: "child_sick",
								},
							],
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search=""
			/>,
		);

		expect(screen.queryByText("Sick Leave")).toBeNull();
		expect(screen.queryByText("Child sick")).toBeNull();
	});

	it("uses icon state instead of visible direction text for active sorting", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "desc",
					pageCount: 1,
				}}
				categories={[]}
				search=""
			/>,
		);

		const employeeHeader = screen.getByRole("columnheader", {
			name: /employee/i,
		});

		expect(employeeHeader.getAttribute("aria-sort")).toBe("descending");
		expect(employeeHeader.textContent).not.toMatch(/ascending|descending/i);
		expect(screen.getByRole("button", { name: /sort by employee \(descending\)/i })).toBeTruthy();
	});

	it("disables pagination controls at boundaries and routes to the next page", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: "https://example.com/ada.png",
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 15,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 2,
				}}
				categories={[]}
				search="old"
			/>,
		);

		expect(screen.getByRole<HTMLButtonElement>("button", { name: /previous page/i }).disabled).toBe(
			true,
		);
		const nextButton = screen.getByRole("button", { name: /next page/i });
		expect((nextButton as HTMLButtonElement).disabled).toBe(false);

		fireEvent.click(nextButton);

		expect(routerPush).toHaveBeenCalledWith(
			"/team/absences?search=old&page=2&pageSize=10&year=2026",
		);
	});

	it("filters by team through URL params and resets to the first page", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: "https://example.com/ada.png",
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 2,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search="old"
			/>,
		);

		fireEvent.click(screen.getByRole("combobox", { name: /filter by team/i }));
		fireEvent.click(screen.getByRole("option", { name: "Operations" }));

		expect(routerPush).toHaveBeenCalledWith(
			"/team/absences?search=old&page=1&pageSize=10&year=2026&teamId=team-ops",
		);
	});

	it("sorts by header through URL params and resets to the first page", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: "https://example.com/ada.png",
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 2,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search="old"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /sort by used/i }));

		expect(routerPush).toHaveBeenCalledWith(
			"/team/absences?search=old&page=1&pageSize=10&year=2026&sort=usedVacationDays&direction=asc",
		);
	});

	it("drops stale team ids from URL updates when server canonical state has no team", () => {
		mockedSearchParams = "search=old&page=2&pageSize=10&year=2026&teamId=stale";

		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 30,
							usedVacationDays: 4,
							pendingVacationDays: 2,
							remainingVacationDays: 24,
							overdrawnVacationDays: 0,
							sickDays: 1,
						},
					],
					teams: [{ id: "team-ops", name: "Operations" }],
					total: 1,
					page: 2,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search="old"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /sort by used/i }));

		expect(routerPush).toHaveBeenCalledWith(
			"/team/absences?search=old&page=1&pageSize=10&year=2026&sort=usedVacationDays&direction=asc",
		);

		fireEvent.change(screen.getByRole("searchbox", { name: /search employees/i }), {
			target: { value: "Grace" },
		});
		fireEvent.click(screen.getByRole("button", { name: /search/i }));

		expect(routerPush).toHaveBeenLastCalledWith(
			"/team/absences?search=Grace&page=1&pageSize=10&year=2026",
		);

		fireEvent.click(screen.getByRole("combobox", { name: /filter by year/i }));
		fireEvent.click(screen.getByRole("option", { name: "2025" }));

		expect(routerPush).toHaveBeenLastCalledWith(
			"/team/absences?search=old&page=1&pageSize=10&year=2025",
		);
	});

	it("explains a prorated allowance and shows overdrawn vacation (#1111)", () => {
		// The mocked t does no ICU plurals; use the plural-free copy of a translation.
		tolgeeTranslations.set(
			"common.vacationAllowance.employmentMonths",
			"{months} full employment months",
		);
		tolgeeTranslations.set("common.vacationAllowance.overdrawn", "{days} days overdrawn");

		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 8,
							usedVacationDays: 10,
							pendingVacationDays: 0,
							remainingVacationDays: 0,
							overdrawnVacationDays: 2,
							sickDays: 0,
							proratedAllowance: {
								fullAllowance: 30,
								days: 8,
								reason: {
									kind: "prorated",
									cappedAtFullAllowance: false,
									employments: [
										{
											kind: "start",
											startDate: "2026-10-01",
											lastWorkingDay: null,
											employmentMonths: 3,
											days: 8,
											floorApplied: false,
											floorEligible: false,
											statutoryDays: 8,
										},
									],
								},
							},
						},
					],
					teams: [],
					total: 1,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search=""
			/>,
		);

		expect(
			screen.getByText("8 of 30 days, prorated: started Oct 1, 2026, 3 full employment months"),
		).toBeTruthy();
		expect(screen.getByText("2 days overdrawn")).toBeTruthy();
	});

	it("shows an admin the 'youth minimum not assessed' note the server kept (#2137)", () => {
		render(
			<TeamAbsencesTable
				data={{
					rows: [
						{
							id: "employee-1",
							userId: "user-1",
							name: "Ada Lovelace",
							email: "ada@example.com",
							image: null,
							employeeNumber: "E-001",
							position: "Engineer",
							role: "employee",
							teamName: "Operations",
							vacationAllowance: 20,
							usedVacationDays: 0,
							pendingVacationDays: 0,
							remainingVacationDays: 20,
							overdrawnVacationDays: 0,
							sickDays: 0,
							proratedAllowance: {
								fullAllowance: 20,
								days: 20,
								reason: { kind: "none", cause: "full_year" },
								statutoryMinimum: {
									policyDays: 20,
									youth: null,
									days: 20,
									youthNotAssessed: true,
								},
							},
						},
					],
					teams: [],
					total: 1,
					page: 1,
					pageSize: 10,
					year: 2026,
					teamId: null,
					sort: "employee",
					direction: "asc",
					pageCount: 1,
				}}
				categories={[]}
				search=""
			/>,
		);

		expect(screen.getByText(/Youth minimum .* not assessed: no birthday is recorded/)).toBeTruthy();
	});
});

describe("validateRecordAbsenceFormDateRange", () => {
	it("accepts full-day absences without an explicit end date", () => {
		expect(
			validateRecordAbsenceFormDateRange({
				categoryId: "category-sick",
				startDate: "2026-05-12",
				startPeriod: "full_day",
				endDate: "",
				endPeriod: "full_day",
				durationKind: "full_day",
				startTime: "",
				endTime: "",
			}),
		).toBeNull();
	});

	it("rejects same-day partial-day times when the end time is before the start time", () => {
		expect(
			validateRecordAbsenceFormDateRange({
				categoryId: "category-sick",
				startDate: "2026-05-12",
				startPeriod: "full_day",
				endDate: "2026-05-12",
				endPeriod: "full_day",
				durationKind: "partial_day",
				startTime: "13:00",
				endTime: "09:00",
			}),
		).toBe(
			"Enter an end time after the start time, or choose the next end date for an overnight absence.",
		);
	});

	it("rejects reversed dates and same-day legacy afternoon-to-morning ranges", () => {
		expect(
			validateRecordAbsenceFormDateRange({
				categoryId: "category-sick",
				startDate: "2026-05-13",
				startPeriod: "am",
				endDate: "2026-05-12",
				endPeriod: "pm",
				durationKind: undefined,
				startTime: "",
				endTime: "",
			}),
		).toBe("Start date must be before end date");

		expect(
			validateRecordAbsenceFormDateRange({
				categoryId: "category-sick",
				startDate: "2026-05-12",
				startPeriod: "pm",
				endDate: "2026-05-12",
				endPeriod: "am",
				durationKind: undefined,
				startTime: "",
				endTime: "",
			}),
		).toBe("Cannot end in the morning if starting in the afternoon on the same day");
	});
});

describe("buildRecordAbsenceForEmployeeInput", () => {
	it("submits manager absence defaults as full-day ranges", () => {
		expect(
			buildRecordAbsenceForEmployeeInput("employee-1", {
				...getDefaultRecordAbsenceFormValues(),
				categoryId: "category-sick",
				startDate: "2026-05-18",
				endDate: "2026-05-18",
				sickDetail: "with_certificate",
			}),
		).toMatchObject({
			startPeriod: "full_day",
			endPeriod: "full_day",
			sickDetail: "with_certificate",
		});
	});

	it("includes sick detail for manager-recorded sick absences", () => {
		expect(
			buildRecordAbsenceForEmployeeInput("employee-1", {
				categoryId: "category-sick",
				startDate: "2026-05-18",
				startPeriod: "full_day",
				endDate: "2026-05-18",
				endPeriod: "full_day",
				notes: "",
				sickDetail: "with_certificate",
			}),
		).toMatchObject({
			employeeId: "employee-1",
			sickDetail: "with_certificate",
		});
	});

	it("names the picked deputy, and none when left empty (#1011)", () => {
		const values = {
			...getDefaultRecordAbsenceFormValues(),
			categoryId: "category-vacation",
			startDate: "2026-05-18",
		};
		expect(
			buildRecordAbsenceForEmployeeInput("employee-1", {
				...values,
				deputyEmployeeId: "employee-2",
			}).deputyEmployeeId,
		).toBe("employee-2");
		expect(buildRecordAbsenceForEmployeeInput("employee-1", values)).not.toHaveProperty(
			"deputyEmployeeId",
		);
	});
});
