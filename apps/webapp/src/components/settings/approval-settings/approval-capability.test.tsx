/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApprovalEscalationManagement } from "@/components/settings/approval-escalation/approval-escalation-management";
import { DeputyDecisionsSetting } from "@/components/settings/approval-escalation/deputy-decisions-setting";
import { ApprovalPolicyManagement } from "@/components/settings/approval-policy/approval-policy-management";
import { EmployeeGroupManagement } from "@/components/settings/employee-group-management";
import type { EscalationManagementOverview } from "@/lib/approvals/escalation/management-overview";
import type { ServerActionResult } from "@/lib/effect/result";
import { type ApprovalSettingsTab, ApprovalSettingsTabs } from "./approval-settings-tabs";
import { ApprovalTriageSettingsPanel } from "./triage-settings-panel";

const transport = vi.hoisted(() => ({
	policies: vi.fn(),
	groups: vi.fn(),
	triage: vi.fn(),
	overview: vi.fn(),
	candidates: vi.fn(),
	savePolicy: vi.fn(),
	saveTriage: vi.fn(),
	saveDeputies: vi.fn(),
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("next/navigation", async (original) => ({
	...(await original<typeof import("next/navigation")>()),
	useSearchParams: () => new URLSearchParams(location.search),
}));
vi.mock("@/components/providers/user-preferences-provider", () => ({
	useTimeFormat: () => "24h",
	useUserTimezone: () => "Europe/Berlin",
}));
vi.mock("@/lib/auth-client", () => ({
	useSession: () => ({
		data: {
			user: { id: "owner-a" },
			session: { id: "login-a", activeOrganizationId: "org-a" },
		},
	}),
}));
vi.mock("@/components/providers/organization-context-provider", () => ({
	useOrganization: () => ({
		userId: "owner-a",
		activeOrganizationId: "org-a",
		employeeId: null,
		role: null,
	}),
}));
vi.mock("@/app/[locale]/(app)/settings/approval-policies/actions", () => ({
	getApprovalPolicies: transport.policies,
	getEmployeeGroups: transport.groups,
	upsertApprovalPolicy: transport.savePolicy,
}));
vi.mock("@/app/[locale]/(app)/settings/approval-policies/triage-actions", () => ({
	getApprovalTriageSettingsAction: transport.triage,
	saveApprovalTriageSettingsAction: transport.saveTriage,
}));
vi.mock("@/app/[locale]/(app)/settings/approval-escalation/actions", () => ({
	getApprovalEscalationOverview: transport.overview,
	listApprovalEscalationCandidates: transport.candidates,
}));
vi.mock("@/app/[locale]/(app)/settings/approval-escalation/deputy-decisions-actions", () => ({
	saveDeputyDecisionsEnabledAction: transport.saveDeputies,
}));

const refused = {
	success: false,
	code: "AuthorizationError",
	error: "Synthetic refusal detail",
} satisfies ServerActionResult<never>;
const unavailable = {
	success: false,
	code: "DatabaseError",
	error: "Synthetic outage",
} satisfies ServerActionResult<never>;
const instant = "2026-11-18T12:00:00Z";
const overview: EscalationManagementOverview = {
	control: { owner: "escalation", automationPaused: false },
	policy: {
		enabled: false,
		revision: 1,
		responseWindowHours: 24,
		migratedAt: instant,
		updatedAt: instant,
		provenance: {
			rule: "active_escalation_enabled_shortest_timeout@1",
			outcome: "disabled_no_enabled_source",
			sources: [],
			conflicts: [],
		},
		conflictReviewStatus: "none",
		conflictReviewedAt: null,
		conflictReviewedByName: null,
	},
	openAttention: [
		{
			id: "attention-a",
			reason: "no_eligible_backup",
			status: "open",
			approvalType: "absence",
			approvalRequestId: null,
			workflowId: null,
			assignmentId: "assignment-a",
			deliveryChannel: null,
			currentApprover: { employeeId: "employee-a", name: "Synthetic approver" },
			evidence: {},
			attempts: [],
			policyRevision: 1,
			observationCount: 1,
			firstRaisedAt: instant,
			lastObservedAt: instant,
			adminAlertedAt: null,
			closedAt: null,
			closureNote: null,
			disposedByName: null,
			approvalHref: "/approvals",
			events: [],
		},
	],
	closedAttention: [],
	channels: [],
	revisions: [],
};

let client: QueryClient;
beforeEach(() => {
	vi.resetAllMocks();
	transport.policies.mockResolvedValue({ success: true, data: [] });
	transport.groups.mockResolvedValue({ success: true, data: [] });
	transport.triage.mockResolvedValue({
		success: true,
		data: { staleAfterHours: 72, smallCorrectionMinutes: 15 },
	});
	transport.overview.mockResolvedValue({ success: true, data: overview });
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
	cleanup();
	client.clear();
});

function openTab(tab: ApprovalSettingsTab, readId = "read-a", key = "route") {
	window.history.replaceState(null, "", `/en/settings/approval-policies?tab=${tab}`);
	return (
		<QueryClientProvider client={client}>
			<NextIntlClientProvider locale="en" timeZone="Europe/Berlin">
				<ApprovalSettingsTabs
					key={key}
					readId={readId}
					admission={{
						userId: "owner-a",
						sessionId: "login-a",
						organizationId: "org-a",
						employeeId: null,
						employeeRole: null,
					}}
					panels={{
						policies: <ApprovalPolicyManagement organizationId="org-a" />,
						groups: <EmployeeGroupManagement organizationId="org-a" />,
						triage: <ApprovalTriageSettingsPanel />,
						escalation: (
							<>
								<ApprovalEscalationManagement organizationId="org-a" section="escalation" />
								<DeputyDecisionsSetting enabled />
							</>
						),
						attention: <ApprovalEscalationManagement organizationId="org-a" section="attention" />,
					}}
				/>
			</NextIntlClientProvider>
		</QueryClientProvider>
	);
}

it.each(["groups", "triage"] as const)(
	"retires policy configuration after a %s refusal through late reads and stale route deliveries",
	async (source) => {
		const view = render(openTab("policies"));
		await screen.findByText(/No approval policies configured/);
		const staleRead = Promise.withResolvers<ServerActionResult<never[]>>();
		transport.policies.mockReturnValueOnce(staleRead.promise);
		const refresh = client.invalidateQueries({
			queryKey: ["approval-policies", "org-a"],
		});
		transport[source].mockResolvedValue(refused);
		view.rerender(openTab(source));
		await within(screen.getByRole("tabpanel")).findByText(
			"You do not have access to this setting.",
		);

		await act(async () => {
			staleRead.resolve(source === "groups" ? { success: true, data: [] } : unavailable);
			await refresh;
		});
		const readsBeforeRemount = transport.policies.mock.calls.length;
		transport.policies.mockResolvedValue(unavailable);
		view.rerender(openTab("policies", "delayed-read", "remounted-route"));
		expect(
			within(screen.getByRole("tabpanel")).getByText("You do not have access to this setting."),
		).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Add Policy" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
		expect(transport.policies).toHaveBeenCalledTimes(readsBeforeRemount);
		view.rerender(openTab("escalation", "delayed-read", "remounted-route"));
		expect(await screen.findByRole("switch", { name: "Escalate overdue approvals" })).toBeTruthy();
		expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
	},
);

it("withdraws the escalation policy and deputy controls while keeping policy configuration available", async () => {
	const view = render(openTab("escalation"));
	await screen.findByRole("switch", { name: "Escalate overdue approvals" });
	expect(screen.getByRole("switch", { name: "Deputies can decide approvals" })).toBeTruthy();
	transport.overview.mockResolvedValue(refused);
	await act(() => client.invalidateQueries({ queryKey: ["approval-escalation", "org-a"] }));
	await screen.findByText("You do not have access to this setting.");
	expect(screen.queryByRole("switch")).toBeNull();
	view.rerender(openTab("policies"));
	await screen.findByText(/No approval policies configured/);
	expect(screen.getByRole("button", { name: "Add Policy" })).toBeTruthy();
});

it.each(["retained", "withdrawn"] as const)(
	"confirms broad access after a candidate refusal and leaves escalation %s accordingly",
	async (access) => {
		const view = render(openTab("attention"));
		if (access === "withdrawn") {
			await screen.findByText("Synthetic approver");
			transport.overview.mockResolvedValue(refused);
		}
		transport.candidates.mockResolvedValue(refused);
		fireEvent.click(await screen.findByRole("button", { name: /Transfer/ }));
		if (access === "withdrawn") {
			await screen.findByText("You do not have access to this setting.");
			expect(screen.queryByText("Synthetic approver")).toBeNull();
			expect(screen.queryByRole("dialog")).toBeNull();
		} else {
			const dialog = await screen.findByRole("dialog");
			await within(dialog).findByText("Eligible managers could not be loaded.");
			expect(within(dialog).queryByRole("button", { name: "Transfer" })).toBeNull();
			await waitFor(() => expect(transport.overview).toHaveBeenCalledTimes(2));
			view.rerender(openTab("escalation"));
			await screen.findByRole("switch", {
				name: "Deputies can decide approvals",
			});
		}
	},
);

it("withdraws escalation when a candidate read reports that authentication was lost", async () => {
	render(openTab("attention"));
	transport.candidates.mockResolvedValue({ ...refused, code: "AuthenticationError" });
	await screen.findByText("Synthetic approver");
	transport.overview.mockResolvedValue(unavailable);
	fireEvent.click(screen.getByRole("button", { name: /Transfer/ }));
	await screen.findByText("Sign in to continue.");
	expect(screen.queryByText("Synthetic approver")).toBeNull();
	expect(screen.queryByRole("dialog")).toBeNull();
});
