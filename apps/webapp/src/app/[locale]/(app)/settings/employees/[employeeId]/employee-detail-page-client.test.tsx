/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasOrganizationRole } from "@/lib/auth/organization-role";
import type { EmergencyContactsView } from "@/lib/organization/emergency-contacts/types";
import type { EmployeeReadSnapshot } from "@/lib/organization/employee-read-types";
import type { EquipmentView } from "@/lib/organization/equipment/contracts";
import type { PersonalDetailsView } from "@/lib/organization/personal-details/types";
import {
	meetsSettingsAccess,
	type SettingsAccess,
} from "@/lib/organization-action/settings-access-level";
import { minijobMonitorQueryKey } from "@/components/settings/contracts/minijob-query-keys";
import { shortTermMonitorQueryKey } from "@/components/settings/contracts/short-term-query-keys";
import { statutoryReviewInboxQueryKeys } from "@/components/settings/contracts/statutory-review-query-keys";
import { onCallStatusQueryKey } from "@/components/statutory/on-call/on-call-query-keys";
import { queryKeys } from "@/lib/query";
import type { EmployeeDetail } from "@/lib/query/use-employee";
import { EmployeeDetailPageClient } from "./employee-detail-page-client";
import type { EmployeeDetailFormApi } from "./page-utils";

const {
	pushMock,
	useEmployeeMock,
	formSection,
	saveEmployeeMock,
	teamApi,
	teamContractPreviewMock,
} = vi.hoisted(() => ({
	pushMock: vi.fn(),
	useEmployeeMock: vi.fn(),
	formSection: { real: false },
	saveEmployeeMock: vi.fn(),
	teamApi: { list: vi.fn(), preview: vi.fn() },
	teamContractPreviewMock: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/teams/actions", () => ({ listTeams: teamApi.list }));
vi.mock("@/app/[locale]/(app)/settings/employees/actions", () => ({
	previewEmployeeTeamChange: teamApi.preview,
}));
vi.mock("@/app/[locale]/(app)/settings/employees/employee-mutations.actions", () => ({
	previewEmployeeTeamChangeContractImpact: teamContractPreviewMock,
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

vi.mock("@/navigation", () => ({
	useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/lib/query/use-employee", () => ({
	useEmployee: useEmployeeMock,
}));

const detailHeaderProps = vi.hoisted(() => ({
	employeeName: undefined as string | null | undefined,
}));

vi.mock("./page-sections", async () => {
	const { EmployeeEditFormCard } = await import("./employee-edit-form-card");
	return {
		EmployeeDetailHeader: ({
			actions,
			employeeName,
		}: {
			actions?: ReactNode;
			employeeName?: string | null;
		}) => {
			detailHeaderProps.employeeName = employeeName;
			return (
				<header>
					<h1>Employee heading</h1>
					{actions}
				</header>
			);
		},
		EmployeeEditFormCard: (props: ComponentProps<typeof EmployeeEditFormCard>) =>
			formSection.real ? (
				<EmployeeEditFormCard {...props} />
			) : (
				(({ form }: { form: EmployeeDetailFormApi }) => (
					<div>
						Edit employee
						<form.Field name="firstName">
							{(field) => (
								<input
									aria-label="First name"
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							)}
						</form.Field>
					</div>
				))(props)
			),
		EmployeeOverviewCard: ({ employee }: { employee: EmployeeDetail }) => (
			<div>{employee.user.name}</div>
		),
	};
});

vi.mock("@/components/settings/employee-offboarding/employee-offboarding-section", () => ({
	EmployeeOffboardingSection: ({
		employeeId,
		highlightedReviewId,
	}: {
		employeeId: string;
		highlightedReviewId?: string | null;
	}) => (
		<section id="offboarding" aria-label="Employment and departure">
			{employeeId}
			{highlightedReviewId ? (
				<div id={`offboarding-review-${highlightedReviewId}`}>Review {highlightedReviewId}</div>
			) : null}
		</section>
	),
}));

vi.mock("@/components/settings/employee-offboarding/leaving-date-panel", () => ({
	LeavingDatePanel: ({ employeeId }: { employeeId: string }) => (
		<section aria-label="Leaving Date">{employeeId}</section>
	),
}));

const dateCorrectionProps = vi.hoisted(() => ({
	last: null as null | { onSaved?: () => Promise<void> | void },
}));
vi.mock("@/components/settings/employment-date-correction-card", () => ({
	EmploymentDateCorrectionCard: (props: { onSaved?: () => Promise<void> | void }) => {
		dateCorrectionProps.last = props;
		return null;
	},
}));

const contractTabProps = vi.hoisted(() => ({
	last: null as null | { onContractMutated?: () => void },
}));
vi.mock("@/components/settings/contracts/employee-contract-tab", () => ({
	EmployeeContractTab: (props: { employeeId: string; onContractMutated?: () => void }) => {
		contractTabProps.last = props;
		return <section aria-label="Effective Contract">{props.employeeId}</section>;
	},
}));
vi.mock("@/components/settings/contracts/employee-minijob-monitor-card", () => ({
	EmployeeMinijobMonitorCard: () => null,
}));
vi.mock("@/components/settings/contracts/short-term-monitor-card", () => ({
	ShortTermMonitorCard: () => null,
}));

vi.mock("@/components/settings/contracts/contractor-compensation-card", () => ({
	ContractorCompensationCard: ({ employeeId }: { employeeId: string }) => (
		<section aria-label="Contractor compensation">{employeeId}</section>
	),
}));

const policyCardProps = vi.hoisted(() => ({
	last: null as null | { onAssigned?: () => void },
}));
vi.mock("@/components/settings/contracts/scoped-manager-policy-card", () => ({
	ScopedManagerPolicyCard: (props: { employeeId: string; onAssigned?: () => void }) => {
		policyCardProps.last = props;
		return <section aria-label="Work Policy Assignment">{props.employeeId}</section>;
	},
}));
vi.mock("@/components/statutory/on-call/on-call-status-card", () => ({
	OnCallStatusCard: () => null,
}));
vi.mock("@/components/settings/employees/maternity-protection-card", () => ({
	MaternityProtectionCard: () => null,
}));
vi.mock("@/components/settings/contracts/working-student-monitor-card", () => ({
	WorkingStudentMonitorCard: ({ canManage }: { canManage: boolean }) => (
		<section aria-label="Working student monitor">{canManage ? "manage" : "read"}</section>
	),
}));
vi.mock("@/components/settings/personal-data-export/employee-personal-data-export-card", () => ({
	EmployeePersonalDataExportCard: ({ isOwnRecord }: { isOwnRecord: boolean }) => (
		<section aria-label="Personal data export">{isOwnRecord ? "own record" : "colleague"}</section>
	),
}));

vi.mock("./employee-draft-actions", () => ({
	EmployeeDraftActions: () => <div>Draft actions</div>,
}));

vi.mock("@/components/organization/employee-lifecycle-actions", () => ({
	EmployeeLifecycleActions: ({
		target,
		currentUserId,
		settingsAccess,
		onOptimisticStatusChange,
		onRemoved,
	}: {
		target: {
			employeeId: string;
			userId: string;
			isActive: boolean;
			membership: { status: string; role: string } | null;
		};
		currentUserId: string;
		settingsAccess: SettingsAccess | null;
		onOptimisticStatusChange(employeeId: string, isActive: boolean): void;
		onRemoved(employeeId: string): void;
	}) => {
		const actorIsOwner = meetsSettingsAccess(settingsAccess, "owner");
		const actorIsAdmin = meetsSettingsAccess(settingsAccess, "orgAdmin");
		const targetIsOwner = hasOrganizationRole(target.membership?.role, "owner");
		if (
			target.userId === currentUserId ||
			target.membership?.status !== "approved" ||
			(!actorIsOwner && !actorIsAdmin) ||
			(!actorIsOwner && actorIsAdmin && targetIsOwner)
		)
			return null;

		return (
			<div>
				<button
					type="button"
					onClick={() => onOptimisticStatusChange(target.employeeId, !target.isActive)}
				>
					{target.isActive ? "Deactivate" : "Reactivate"}
				</button>
				{actorIsOwner && (
					<button type="button" onClick={() => onRemoved(target.employeeId)}>
						Remove access
					</button>
				)}
			</div>
		);
	},
}));

vi.mock("@/components/settings/custom-roles/employee-custom-roles-card", () => ({
	EmployeeCustomRolesCard: ({
		employeeId,
		organizationId,
		isAdmin,
	}: {
		employeeId: string;
		organizationId: string;
		isAdmin: boolean;
	}) => (
		<section aria-label="Custom roles">
			Custom roles for {employeeId} in {organizationId}: {isAdmin ? "admin" : "read-only"}
		</section>
	),
}));
const employmentHistoryCardProps = vi.hoisted(() => ({
	last: null as null | Record<string, unknown>,
}));
vi.mock("@/components/settings/employee-employment-history-card", () => ({
	EmployeeEmploymentHistoryCard: (props: { notice?: ReactNode } & Record<string, unknown>) => {
		employmentHistoryCardProps.last = props;
		return <>{props.notice}</>;
	},
}));
vi.mock("@/components/settings/employee-employment-history/wage-history-merge-note", () => ({
	WageHistoryMergeNote: ({ employeeId }: { employeeId: string }) => (
		<p>Merge note for {employeeId}</p>
	),
}));
vi.mock("@/components/settings/employee-skills-card", () => ({
	EmployeeSkillsCard: () => null,
}));
vi.mock("@/components/settings/manager-assignment", () => ({
	ManagerAssignment: () => null,
}));
vi.mock("@/components/settings/work-balance-recalculation-card", () => ({
	WorkBalanceRecalculationCard: () => null,
}));
vi.mock("@/components/settings/work-balance/employee-work-balance-section", () => ({
	EmployeeWorkBalanceSection: () => null,
}));
vi.mock("@/components/personnel-file/personnel-file-panel", () => ({
	PersonnelFilePanel: ({ capability }: { capability: { employeeId: string } }) => (
		<section aria-label="Personnel file panel">{capability.employeeId}</section>
	),
}));

/** A section holding an unsaved draft, which only a remount clears. */
const draftSection = vi.hoisted(() => async (label: string) => {
	const { useState } = await import("react");
	return function DraftSection() {
		const [draft, setDraft] = useState("");
		return (
			<input aria-label={label} value={draft} onChange={(event) => setDraft(event.target.value)} />
		);
	};
});
vi.mock("@/components/settings/personal-details/personal-details-card", async () => ({
	PersonalDetailsCard: await draftSection("Personal details draft"),
}));
vi.mock("@/components/settings/emergency-contacts/emergency-contacts-card", async () => ({
	EmergencyContactsCard: await draftSection("Emergency contacts draft"),
}));
vi.mock("@/components/equipment/equipment-workspace", async () => ({
	EmployeeEquipment: await draftSection("Equipment draft"),
}));

const approvedMembership = {
	id: "member-2",
	role: "member",
	status: "approved",
};
const realEmployee = {
	id: "employee-2",
	kind: "employee",
	organizationId: "org-1",
	userId: "user-2",
	isActive: true,
	membership: approvedMembership,
	contractType: "fixed",
	user: {
		id: "user-2",
		name: "Alex Morgan",
		email: "alex@example.com",
		image: null,
	},
	managers: [],
} as EmployeeDetail;

const draftEmployee = {
	...realEmployee,
	id: "draft-2",
	encodedId: "draft:draft-2",
	kind: "invitationDraft",
	isActive: false,
	membership: null,
	realEmployeeId: null,
	invitationStatus: "pending",
	invitation: { id: "invitation-2" },
} as EmployeeDetail;

function employeeHookResult(employee: EmployeeDetail) {
	return {
		employee,
		schedule: null,
		availableManagers: [],
		employmentHistory: [],
		workPolicies: [],
		isLoading: false,
		hasEmployee: true,
		updateEmployee: saveEmployeeMock,
		isUpdating: false,
		changeWage: vi.fn().mockResolvedValue({ success: true }),
		isChangingWage: false,
		createEmploymentHistory: vi.fn().mockResolvedValue({ success: true }),
		isCreatingEmploymentHistory: false,
		confirmEmploymentHistory: vi.fn().mockResolvedValue({ success: true }),
		isConfirmingEmploymentHistory: false,
		cancelEmploymentHistory: vi.fn().mockResolvedValue({ success: true }),
		isCancelingEmploymentHistory: false,
		requestWorkBalanceRecalculation: vi.fn(),
		isRequestingWorkBalanceRecalculation: false,
		refetch: vi.fn(),
	};
}

function resolvedParams(employeeId: string) {
	const value = { employeeId };
	return Object.assign(Promise.resolve(value), {
		status: "fulfilled",
		value,
	});
}

function renderDetail({
	employee = realEmployee,
	currentUserId = "owner-user",
	settingsAccess = "owner",
	personnelFile = null,
	highlightedReviewId = null,
}: {
	employee?: EmployeeDetail;
	currentUserId?: string;
	settingsAccess?: SettingsAccess | null;
	personnelFile?: { employeeId: string; categories: []; today: string } | null;
	highlightedReviewId?: string | null;
} = {}) {
	const snapshot = {
		scope: { userId: currentUserId, organizationId: employee.organizationId },
		data: employee,
		updatedAt: Date.now(),
	};
	useEmployeeMock.mockImplementation(({ employeeId }: { employeeId: string }) => {
		const query = useQuery({
			queryKey: queryKeys.employees.detailFor(currentUserId, employee.organizationId, employeeId),
			queryFn: async () => snapshot,
			initialData: snapshot,
			staleTime: Number.POSITIVE_INFINITY,
		});
		return employeeHookResult(query.data.data);
	});
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	queryClient.setQueryData(
		queryKeys.employees.detailFor(currentUserId, employee.organizationId, employee.id),
		snapshot,
	);

	return {
		queryClient,
		setEmployee: (updated: EmployeeDetail) =>
			queryClient.setQueryData(
				queryKeys.employees.detailFor(currentUserId, employee.organizationId, employee.id),
				{ ...snapshot, data: updated, updatedAt: Date.now() },
			),
		...render(
			<QueryClientProvider client={queryClient}>
				<EmployeeDetailPageClient
					params={resolvedParams(employee.id)}
					currentUserId={currentUserId}
					settingsAccess={settingsAccess}
					personnelFile={personnelFile}
					highlightedReviewId={highlightedReviewId}
				/>
			</QueryClientProvider>,
		),
	};
}

describe("employee detail Team field (#1575)", () => {
	const token = "a".repeat(64);
	const inUmami = {
		...realEmployee,
		teamId: "team-1",
		team: { id: "team-1", name: "Umami" },
	} as EmployeeDetail;
	beforeEach(() => {
		vi.clearAllMocks();
		teamApi.list.mockResolvedValue({
			success: true,
			data: [
				{ id: "team-1", name: "Umami" },
				{ id: "team-2", name: "Vertrieb" },
			],
		});
		teamApi.preview.mockResolvedValue({
			success: true,
			data: { detail: "full", employees: [], previewToken: token },
		});
		teamContractPreviewMock.mockResolvedValue({
			success: true,
			data: {
				employeeId: "employee-2",
				effectiveOnDate: "2026-07-01",
				currentPrimaryTeamId: "team-1",
				currentPrimaryTeamName: "Umami",
				targetPrimaryTeamId: "team-2",
				targetPrimaryTeamName: "Vertrieb",
				hasOperationalChanges: true,
				changes: [
					{
						field: "workModel",
						before: "hybrid",
						after: "onsite",
						beforeLabel: "hybrid",
						afterLabel: "onsite",
						beforeSource: "team_default",
						afterSource: "team_default",
					},
				],
				preservedPersonalDivergences: [],
				preservedEmployeeOwnedTerms: {
					contractType: "fixed",
					employmentProfile: "regular",
					arbzgScope: "standard",
					arbzgNightWorker: false,
					onCallTerms: null,
				},
				mismatchWarning: null,
			},
		});
		saveEmployeeMock.mockResolvedValue({ success: true, data: undefined });
	});

	it("warns that the old membership ends, then saves the move with its driving licence check", async () => {
		formSection.real = true;
		try {
			renderDetail({ employee: inUmami });
			await userEvent.click(await screen.findByRole("combobox", { name: "Team" }));
			await userEvent.click(await screen.findByRole("option", { name: "Vertrieb" }));
			expect(screen.getByRole("status").textContent).toMatch(/team membership ends/);

			await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
			await waitFor(() =>
				expect(saveEmployeeMock).toHaveBeenCalledWith(
					expect.objectContaining({ teamId: "team-2", drivingLicencePreviewToken: token }),
				),
			);
			expect(teamApi.preview).toHaveBeenCalledWith({ employeeId: "employee-2", teamId: "team-2" });
		} finally {
			formSection.real = false;
		}
	});

	it("saves other fields without touching the team", async () => {
		formSection.real = true;
		try {
			renderDetail({ employee: inUmami });
			const input = await screen.findByRole("textbox", { name: "Position" });
			await userEvent.type(input, "Lead");
			await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
			await waitFor(() => expect(saveEmployeeMock).toHaveBeenCalled());
			expect(saveEmployeeMock.mock.calls[0][0]).not.toHaveProperty("teamId");
			expect(teamApi.preview).not.toHaveBeenCalled();
		} finally {
			formSection.real = false;
		}
	});

	it("reports teams that could not load instead of offering none", async () => {
		teamApi.list.mockResolvedValue({ success: false, error: "Teams are unavailable" });
		const toastError = vi.spyOn(toast, "error");
		formSection.real = true;
		try {
			renderDetail({ employee: inUmami });
			await waitFor(() => expect(toastError).toHaveBeenCalledWith("Teams are unavailable"));
			expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
		} finally {
			formSection.real = false;
			toastError.mockRestore();
		}
	});

	it("offers no Team field to a scoped manager", async () => {
		formSection.real = true;
		try {
			renderDetail({ employee: inUmami, settingsAccess: "scopedManager" });
			await screen.findByRole("textbox", { name: "Position" });
			expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
			expect(teamApi.list).not.toHaveBeenCalled();
		} finally {
			formSection.real = false;
		}
	});
});

describe("employee detail heading", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		detailHeaderProps.employeeName = undefined;
	});

	it("titles the loaded page with the employee's name", async () => {
		renderDetail();
		expect(await screen.findByText("Alex Morgan")).toBeTruthy();
		expect(detailHeaderProps.employeeName).toBe("Alex Morgan");
	});
});

describe("employee detail overview sections (#2425)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.location.hash = "";
	});

	it("resets every section for another employee, without a duplicate key warning", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			useEmployeeMock.mockImplementation(({ employeeId }: { employeeId: string }) =>
				employeeHookResult({ ...realEmployee, id: employeeId } as EmployeeDetail),
			);
			const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
			const page = (employeeId: string) => (
				<QueryClientProvider client={queryClient}>
					<EmployeeDetailPageClient
						params={resolvedParams(employeeId)}
						currentUserId="owner-user"
						settingsAccess="owner"
						organizationId="org-1"
						personalDetails={{} as PersonalDetailsView}
						emergencyContacts={{} as EmergencyContactsView}
						equipment={{} as EquipmentView}
					/>
				</QueryClientProvider>
			);
			const drafts = () =>
				screen
					.getAllByRole<HTMLInputElement>("textbox", { name: /draft$/ })
					.map((input) => input.value);

			const duplicateKeyWarnings = () =>
				consoleError.mock.calls.filter(([message]) =>
					String(message).includes("Encountered two children with the same key"),
				);

			const { rerender } = render(page("employee-2"));
			for (const input of await screen.findAllByRole("textbox", { name: /draft$/ })) {
				fireEvent.change(input, { target: { value: "Unsaved" } });
			}
			expect(drafts()).toEqual(["Unsaved", "Unsaved", "Unsaved"]);
			expect(duplicateKeyWarnings()).toEqual([]);

			rerender(page("employee-3"));
			await waitFor(() => expect(drafts()).toEqual(["", "", ""]));
			expect(duplicateKeyWarnings()).toEqual([]);
		} finally {
			consoleError.mockRestore();
		}
	});
});

describe("employee detail admin-only custom roles (#1475)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.location.hash = "";
	});

	it.each(["scopedManager", "member", null] as const)(
		"does not mount the custom roles card for %s settings access",
		async (settingsAccess) => {
			renderDetail({ settingsAccess });
			expect(await screen.findByText("Alex Morgan")).toBeTruthy();
			const tab = screen.getByRole("tab", { name: "Access & Roles" });
			act(() => {
				fireEvent.mouseDown(tab);
				fireEvent.click(tab);
			});
			expect(screen.queryByText(/Custom roles for/)).toBeNull();
		},
	);

	it.each(["orgAdmin", "owner"] as const)(
		"mounts the custom roles card with the employee scope for %s settings access",
		async (settingsAccess) => {
			renderDetail({ settingsAccess });
			const tab = await screen.findByRole("tab", { name: "Access & Roles" });
			act(() => {
				fireEvent.mouseDown(tab);
				fireEvent.click(tab);
			});
			expect((await screen.findByRole("region", { name: "Custom roles" })).textContent).toBe(
				"Custom roles for employee-2 in org-1: admin",
			);
		},
	);
});

describe("employee detail wage history merge note (#1176)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.location.hash = "";
	});

	it("shows the note on the terms card to org admins", async () => {
		renderDetail({ settingsAccess: "orgAdmin" });
		const tab = await screen.findByRole("tab", { name: "Contract" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		expect(await screen.findByText("Merge note for employee-2")).toBeTruthy();
		expect(screen.getByRole("region", { name: "Contractor compensation" })).toBeTruthy();
	});

	it("shows no note to managers and isolates to wage-free policy assignment (A1)", async () => {
		renderDetail({ settingsAccess: "scopedManager" });
		const tab = await screen.findByRole("tab", { name: "Work policy" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		expect(await screen.findByRole("region", { name: "Work Policy Assignment" })).toBeTruthy();
		// #1991: the wage-free working-student monitor, read-only for managers.
		expect(screen.getByRole("region", { name: "Working student monitor" }).textContent).toBe(
			"read",
		);
		expect(screen.queryByText(/Merge note/)).toBeNull();
		expect(screen.queryByRole("region", { name: "Effective Contract" })).toBeNull();
		// Contractor rates are org-admin-only (#1998).
		expect(screen.queryByRole("region", { name: "Contractor compensation" })).toBeNull();
		expect(screen.queryByRole("tab", { name: "Leaving Date" })).toBeNull();
		expect(screen.queryByRole("region", { name: "Employment and departure" })).toBeNull();
	});
});

describe("employee detail 6-tab deep links (#1930)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.location.hash = "";
	});

	it("auto-activates Contract tab for #employment-history deep link", async () => {
		window.location.hash = "#employment-history";
		renderDetail({ settingsAccess: "orgAdmin" });
		expect(await screen.findByRole("region", { name: "Effective Contract" })).toBeTruthy();
		expect(screen.getByRole("region", { name: "Working student monitor" }).textContent).toBe(
			"manage",
		);
	});

	it("auto-activates Leaving Date tab for #offboarding deep link", async () => {
		window.location.hash = "#offboarding";
		renderDetail({ settingsAccess: "orgAdmin" });
		expect(await screen.findByRole("region", { name: "Leaving Date" })).toBeTruthy();
		expect(screen.getByRole("region", { name: "Employment and departure" })).toBeTruthy();
	});

	it("auto-activates Leaving Date tab and highlights target review for ?review=<id>", async () => {
		renderDetail({
			settingsAccess: "orgAdmin",
			highlightedReviewId: "11111111-1111-4111-8111-111111111111",
		});
		expect(await screen.findByText("Review 11111111-1111-4111-8111-111111111111")).toBeTruthy();
	});
});

describe("employee detail personnel file tab (#865)", () => {
	beforeEach(() => vi.clearAllMocks());

	it("shows no tabs without a personnel file capability", async () => {
		renderDetail();
		expect(await screen.findByText("Alex Morgan")).toBeTruthy();
		expect(screen.queryByRole("tab", { name: "Personnel file" })).toBeNull();
	});

	it("offers the personnel file as a tab when the server grants it", async () => {
		renderDetail({
			personnelFile: {
				employeeId: "employee-2",
				categories: [],
				today: "2026-10-09",
			},
		});
		const tab = await screen.findByRole("tab", { name: "Personnel file" });
		expect(screen.getByRole("tab", { name: "Overview" })).toBeTruthy();

		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});

		expect(await screen.findByRole("region", { name: "Personnel file panel" })).toBeTruthy();
	});
});

describe("employee detail Change wage (#1177)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		employmentHistoryCardProps.last = null;
	});

	const hourlyToday = {
		...realEmployee,
		contractTypeToday: "hourly",
	} as EmployeeDetail;

	it("offers Change wage to an org admin while today's terms are hourly", async () => {
		window.location.hash = "";
		renderDetail({ employee: hourlyToday });
		const tab = await screen.findByRole("tab", { name: "Contract" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		expect(await screen.findByRole("region", { name: "Effective Contract" })).toBeTruthy();

		expect(employmentHistoryCardProps.last?.changeWage).toEqual({
			onSubmit: expect.any(Function),
			isPending: false,
		});
	});

	it("offers no Change wage or employment terms to a scoped manager", async () => {
		window.location.hash = "";
		renderDetail({
			employee: hourlyToday,
			settingsAccess: "scopedManager",
		});
		const tab = await screen.findByRole("tab", { name: "Work policy" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		expect(await screen.findByRole("region", { name: "Work Policy Assignment" })).toBeTruthy();
		expect(employmentHistoryCardProps.last).toBeNull();
	});

	it("offers no Change wage while today's terms are fixed", async () => {
		window.location.hash = "";
		renderDetail({
			employee: {
				...realEmployee,
				contractTypeToday: "fixed",
			} as EmployeeDetail,
		});
		const tab = await screen.findByRole("tab", { name: "Contract" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		expect(await screen.findByRole("region", { name: "Effective Contract" })).toBeTruthy();

		expect(employmentHistoryCardProps.last?.changeWage).toBeUndefined();
	});
});

describe("employee detail Minijob monitor refresh (#1989)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.location.hash = "";
		employmentHistoryCardProps.last = null;
		contractTabProps.last = null;
	});

	it("refreshes the Minijob monitor and reviews after every change to terms, history, wage or start date", async () => {
		const { queryClient } = renderDetail({
			employee: { ...realEmployee, contractTypeToday: "hourly" } as EmployeeDetail,
		});
		const tab = await screen.findByRole("tab", { name: "Contract" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		await screen.findByRole("region", { name: "Effective Contract" });
		// The monitor as the viewer (renderDetail's default owner) caches it.
		const monitorKey = minijobMonitorQueryKey(
			"owner-user",
			realEmployee.organizationId,
			realEmployee.id,
		);
		const history = employmentHistoryCardProps.last as {
			onCreate: (input: unknown) => Promise<unknown>;
			onConfirm: (id: string) => Promise<unknown>;
			onCancel: (id: string) => Promise<unknown>;
			changeWage: { onSubmit: (input: unknown) => Promise<unknown> };
		};
		const mutations: [string, () => unknown][] = [
			["contract terms", () => contractTabProps.last?.onContractMutated?.()],
			["new history", () => history.onCreate({})],
			["confirmed history", () => history.onConfirm("history-1")],
			["canceled history", () => history.onCancel("history-1")],
			["wage change", () => history.changeWage.onSubmit({})],
			["start date correction", () => dateCorrectionProps.last?.onSaved?.()],
		];
		const reviewsKey = statutoryReviewInboxQueryKeys.read(
			realEmployee.organizationId,
			"minijob",
			false,
		);
		// The short-term monitor of next year and the Berufsmäßigkeit reviews (#1990) too.
		const shortTermKey = shortTermMonitorQueryKey(
			realEmployee.organizationId,
			realEmployee.id,
			2027,
		);
		const shortTermReviewsKey = statutoryReviewInboxQueryKeys.read(
			realEmployee.organizationId,
			"short_term",
			false,
		);
		// The on-call status card in the same tab and the on-call reviews (#2133): recording a frame
		// clears their notice.
		const onCallStatusKey = onCallStatusQueryKey(
			realEmployee.organizationId,
			realEmployee.id,
			"three_months",
		);
		const onCallReviewsKey = statutoryReviewInboxQueryKeys.read(
			realEmployee.organizationId,
			"on_call",
			false,
		);
		const foreignOnCallKey = statutoryReviewInboxQueryKeys.read(
			"another-organization",
			"on_call",
			false,
		);
		queryClient.setQueryData(foreignOnCallKey, []);

		for (const [name, mutate] of mutations) {
			queryClient.setQueryData(monitorKey, { months: [] });
			queryClient.setQueryData(reviewsKey, []);
			queryClient.setQueryData(shortTermKey, { applies: true });
			queryClient.setQueryData(shortTermReviewsKey, []);
			queryClient.setQueryData(onCallStatusKey, { findings: [] });
			queryClient.setQueryData(onCallReviewsKey, []);
			await act(async () => {
				await mutate();
			});
			await waitFor(() =>
				expect([
					name,
					queryClient.getQueryState(monitorKey)?.isInvalidated,
					queryClient.getQueryState(reviewsKey)?.isInvalidated,
					queryClient.getQueryState(shortTermKey)?.isInvalidated,
					queryClient.getQueryState(shortTermReviewsKey)?.isInvalidated,
					queryClient.getQueryState(onCallStatusKey)?.isInvalidated,
					queryClient.getQueryState(onCallReviewsKey)?.isInvalidated,
				]).toEqual([name, true, true, true, true, true, true]),
			);
		}
		expect(queryClient.getQueryState(foreignOnCallKey)?.isInvalidated).toBe(false);
	});

	it("refreshes the short-term monitor after a scoped manager assigns a work policy", async () => {
		policyCardProps.last = null;
		const { queryClient } = renderDetail({ settingsAccess: "scopedManager" });
		const tab = await screen.findByRole("tab", { name: "Work policy" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		await screen.findByRole("region", { name: "Work Policy Assignment" });
		const shortTermKey = shortTermMonitorQueryKey(
			realEmployee.organizationId,
			realEmployee.id,
			null,
		);
		queryClient.setQueryData(shortTermKey, { applies: true });

		await act(async () => {
			policyCardProps.last?.onAssigned?.();
		});

		await waitFor(() => expect(queryClient.getQueryState(shortTermKey)?.isInvalidated).toBe(true));
	});
});

describe("employee detail lifecycle integration", () => {
	beforeEach(() => vi.clearAllMocks());

	it.each([
		[realEmployee, "owner", "Deactivate", true],
		[{ ...realEmployee, isActive: false }, "orgAdmin", "Reactivate", false],
		[{ ...realEmployee, isActive: false }, "owner", "Reactivate", true],
		[realEmployee, "orgAdmin", "Deactivate", false],
	] as const)(
		"renders authorized controls for settings access %s",
		async (employee, settingsAccess, statusAction, canRemove) => {
			renderDetail({
				employee: employee as EmployeeDetail,
				settingsAccess,
			});

			expect(await screen.findByRole("button", { name: statusAction })).toBeTruthy();
			expect(Boolean(screen.queryByRole("button", { name: "Remove access" }))).toBe(canRemove);
		},
	);

	it("renders no lifecycle controls for self or manager actors", async () => {
		const { rerender, queryClient } = renderDetail({ currentUserId: "user-2" });
		expect(await screen.findByText("Alex Morgan")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();

		rerender(
			<QueryClientProvider client={queryClient}>
				<EmployeeDetailPageClient
					params={resolvedParams("employee-2")}
					currentUserId="manager-user"
					settingsAccess="scopedManager"
				/>
			</QueryClientProvider>,
		);
		expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
	});

	it.each(["owner", "member,owner"])(
		"hides lifecycle controls from admins for target owner role %s",
		async (targetRole) => {
			renderDetail({
				settingsAccess: "orgAdmin",
				employee: {
					...realEmployee,
					membership: { ...approvedMembership, role: targetRole },
				} as EmployeeDetail,
			});

			expect(await screen.findByText("Alex Morgan")).toBeTruthy();
			expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
		},
	);

	it.each(["owner", "member,owner"])(
		"shows lifecycle controls to another owner for target owner role %s",
		async (targetRole) => {
			renderDetail({
				employee: {
					...realEmployee,
					membership: { ...approvedMembership, role: targetRole },
				} as EmployeeDetail,
			});

			expect(await screen.findByRole("button", { name: "Deactivate" })).toBeTruthy();
		},
	);

	it("keeps draft actions without employee lifecycle controls", async () => {
		renderDetail({ employee: draftEmployee });

		expect(await screen.findByText("Draft actions")).toBeTruthy();
		expect(
			screen.queryByRole("button", {
				name: /Deactivate|Reactivate|Remove access/,
			}),
		).toBeNull();
	});

	it.each(["member", "scopedManager", null] as const)(
		"hides draft actions for settings access %s",
		async (settingsAccess) => {
			renderDetail({ employee: draftEmployee, settingsAccess });

			expect(await screen.findByText("Alex Morgan")).toBeTruthy();
			expect(screen.queryByText("Draft actions")).toBeNull();
		},
	);

	it("shows the departure section and Leaving Date panel to org admins only, hiding both from managers (A1-2)", async () => {
		window.location.hash = "";
		const adminRender = renderDetail({
			settingsAccess: "orgAdmin",
		});
		const tab = await screen.findByRole("tab", { name: "Leaving Date" });
		act(() => {
			fireEvent.mouseDown(tab);
			fireEvent.click(tab);
		});
		expect(await screen.findByRole("region", { name: "Employment and departure" })).toBeTruthy();
		expect(screen.getByRole("region", { name: "Leaving Date" })).toBeTruthy();
		adminRender.unmount();

		renderDetail({
			settingsAccess: "scopedManager",
		});
		expect(await screen.findByText("Alex Morgan")).toBeTruthy();
		expect(screen.queryByRole("tab", { name: "Leaving Date" })).toBeNull();
		expect(screen.queryByRole("region", { name: "Employment and departure" })).toBeNull();
		expect(screen.queryByRole("region", { name: "Leaving Date" })).toBeNull();
	});

	it("offers the admin export to org admins only, marked on their own record (#1166)", async () => {
		try {
			window.location.hash = "#offboarding";
			const { unmount } = renderDetail({ settingsAccess: "orgAdmin" });
			expect(
				(await screen.findByRole("region", { name: "Personal data export" })).textContent,
			).toBe("colleague");
			unmount();

			const own = renderDetail({
				settingsAccess: "orgAdmin",
				currentUserId: "user-2",
			});
			expect(
				(await screen.findByRole("region", { name: "Personal data export" })).textContent,
			).toBe("own record");
			own.unmount();

			renderDetail({ settingsAccess: "scopedManager" });
			expect(await screen.findByText("Alex Morgan")).toBeTruthy();
			expect(screen.queryByRole("region", { name: "Employment and departure" })).toBeNull();
			expect(screen.queryByRole("region", { name: "Personal data export" })).toBeNull();
		} finally {
			window.location.hash = "";
		}
	});

	it("never offers departure controls on an invitation draft", async () => {
		renderDetail({ employee: draftEmployee });

		expect(await screen.findByText("Draft actions")).toBeTruthy();
		expect(screen.queryByRole("region", { name: "Employment and departure" })).toBeNull();
	});

	it("shows reinvitation guidance when inactive history has no membership", async () => {
		renderDetail({
			employee: {
				...realEmployee,
				isActive: false,
				membership: null,
			} as EmployeeDetail,
		});

		expect(
			await screen.findByText(
				"This employee no longer has organization membership. Send a new invitation to restore access.",
			),
		).toBeTruthy();
	});

	it("updates local and query detail status optimistically", async () => {
		const { queryClient } = renderDetail();
		fireEvent.click(await screen.findByRole("button", { name: "Deactivate" }));

		expect(await screen.findByRole("button", { name: "Reactivate" })).toBeTruthy();
		expect(
			queryClient.getQueryData<EmployeeReadSnapshot<"detail">>(
				queryKeys.employees.detailFor("owner-user", "org-1", "employee-2"),
			)?.data.isActive,
		).toBe(false);
	});

	it("keeps historical detail after removal and clears membership without redirecting", async () => {
		const { queryClient } = renderDetail();
		fireEvent.click(await screen.findByRole("button", { name: "Remove access" }));

		expect(screen.getByText("Alex Morgan")).toBeTruthy();
		expect(
			await screen.findByText(
				"This employee no longer has organization membership. Send a new invitation to restore access.",
			),
		).toBeTruthy();
		expect(
			queryClient.getQueryData<EmployeeReadSnapshot<"detail">>(
				queryKeys.employees.detailFor("owner-user", "org-1", "employee-2"),
			)?.data,
		).toMatchObject({
			id: "employee-2",
			isActive: false,
			membership: null,
		});
		expect(pushMock).not.toHaveBeenCalled();
	});

	it("renders restored membership from authoritative query data after local removal", async () => {
		const { setEmployee } = renderDetail();
		fireEvent.click(await screen.findByRole("button", { name: "Remove access" }));
		expect(
			await screen.findByText(
				"This employee no longer has organization membership. Send a new invitation to restore access.",
			),
		).toBeTruthy();

		await act(async () => {
			setEmployee({
				...realEmployee,
				isActive: true,
				membership: { ...approvedMembership, id: "member-restored" },
			});
		});

		expect(await screen.findByRole("button", { name: "Deactivate" })).toBeTruthy();
		expect(screen.queryByText(/Invite this person again/)).toBeNull();
	});

	it("renders an external status refresh after a local optimistic change", async () => {
		const { setEmployee } = renderDetail();
		fireEvent.click(await screen.findByRole("button", { name: "Deactivate" }));
		expect(await screen.findByRole("button", { name: "Reactivate" })).toBeTruthy();

		await act(async () => {
			setEmployee({
				...realEmployee,
				isActive: true,
			});
		});

		expect(await screen.findByRole("button", { name: "Deactivate" })).toBeTruthy();
	});
});

describe("employee detail drafts during refresh", () => {
	beforeEach(() => vi.clearAllMocks());
	it("keeps typed fields when fresh server data arrives", async () => {
		const employee = {
			...realEmployee,
			user: { ...realEmployee.user, firstName: "Alex" },
		} as EmployeeDetail;
		const { setEmployee } = renderDetail({ employee });
		const input = await screen.findByRole("textbox", { name: "First name" });
		await act(async () => fireEvent.change(input, { target: { value: "Unsaved Alex" } }));
		await act(async () =>
			setEmployee({
				...employee,
				user: { ...employee.user, firstName: "Server Alex" },
			}),
		);
		expect((input as HTMLInputElement).value).toBe("Unsaved Alex");
	});
	it("updates untouched fields when fresh server data arrives", async () => {
		const employee = {
			...realEmployee,
			user: { ...realEmployee.user, firstName: "Alex" },
		} as EmployeeDetail;
		const { setEmployee } = renderDetail({ employee });
		const input = await screen.findByRole("textbox", { name: "First name" });
		await act(async () =>
			setEmployee({
				...employee,
				user: { ...employee.user, firstName: "Server Alex" },
			}),
		);
		await waitFor(() => expect((input as HTMLInputElement).value).toBe("Server Alex"));
	});
});

describe("preseeded employee edit form baseline", () => {
	const employee: EmployeeDetail = {
		...realEmployee,
		user: { ...realEmployee.user, firstName: "Ada", lastName: "Lovelace" },
		startDate: new Date("2025-01-01T00:00:00Z"),
	};

	it("renders the authorized snapshot into real form fields before client effects run", () => {
		formSection.real = true;
		useEmployeeMock.mockReturnValue(employeeHookResult(employee));
		const queryClient = new QueryClient();
		const snapshot = {
			scope: { userId: "owner-user", organizationId: employee.organizationId },
			data: employee,
			updatedAt: 1,
		};
		try {
			const html = renderToString(
				<QueryClientProvider client={queryClient}>
					<EmployeeDetailPageClient
						params={resolvedParams(employee.id)}
						currentUserId="owner-user"
						settingsAccess="owner"
						organizationId={employee.organizationId}
						initialSnapshot={snapshot}
					/>
				</QueryClientProvider>,
			);
			const container = document.createElement("div");
			container.innerHTML = html;
			expect(container.querySelector<HTMLInputElement>('input[name="firstName"]')?.value).toBe(
				"Ada",
			);
			expect(container.querySelector<HTMLInputElement>('input[name="lastName"]')?.value).toBe(
				"Lovelace",
			);
			expect(container.querySelector<HTMLInputElement>('input[name="startDate"]')?.value).toBe(
				"2025-01-01",
			);
		} finally {
			formSection.real = false;
		}
	});

	it("keeps a real form draft when its authorized snapshot refreshes", async () => {
		formSection.real = true;
		try {
			const { setEmployee } = renderDetail({ employee });
			const input = await screen.findByRole("textbox", { name: "First name" });
			await act(async () => fireEvent.change(input, { target: { value: "Unsaved Ada" } }));
			await act(async () =>
				setEmployee({
					...employee,
					user: { ...employee.user, firstName: "Fresh Ada" },
				}),
			);
			expect((input as HTMLInputElement).value).toBe("Unsaved Ada");
		} finally {
			formSection.real = false;
		}
	});

	it("updates a pristine real form when its authorized snapshot refreshes", async () => {
		formSection.real = true;
		try {
			const { setEmployee } = renderDetail({ employee });
			const input = await screen.findByRole("textbox", { name: "First name" });
			await act(async () =>
				setEmployee({
					...employee,
					user: { ...employee.user, firstName: "Fresh Ada" },
				}),
			);
			await waitFor(() => expect((input as HTMLInputElement).value).toBe("Fresh Ada"));
			expect(screen.getByRole("button", { name: "Save Changes" }).hasAttribute("disabled")).toBe(
				true,
			);
		} finally {
			formSection.real = false;
		}
	});
});
