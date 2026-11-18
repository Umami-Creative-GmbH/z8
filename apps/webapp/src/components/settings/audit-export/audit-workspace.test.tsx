/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	pending: false,
	actor: "actor",
	org: "org",
	listeners: new Set<
		(value: {
			isPending: boolean;
			data: { user: { id: string }; session: { activeOrganizationId: string } };
		}) => void
	>(),
	refresh: vi.fn(),
	refetch: vi.fn(),
	logs: vi.fn(),
	packages: vi.fn(),
	requests: vi.fn(),
	config: vi.fn(),
	exportLogs: vi.fn(),
	verify: vi.fn(),
	download: vi.fn(),
	generate: vi.fn(),
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_: string, fallback: string) => fallback }),
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(window.location.search),
	useRouter: () => ({ refresh: state.refresh }),
}));
vi.mock("@/components/providers/organization-context-provider", () => ({
	useOrganization: () => ({
		userId: state.actor,
		activeOrganizationId: state.org,
		isLoading: false,
		error: null,
		refetch: state.refetch,
	}),
}));
vi.mock("@/lib/auth-client", () => ({
	useSession: () => ({
		isPending: state.pending,
		data: { user: { id: state.actor }, session: { activeOrganizationId: state.org } },
	}),
	authClient: {
		$store: {
			atoms: {
				session: {
					subscribe: (fn: typeof state.listeners extends Set<infer T> ? T : never) => {
						state.listeners.add(fn);
						return () => state.listeners.delete(fn);
					},
				},
			},
		},
	},
}));
vi.mock("@/app/[locale]/(app)/settings/audit-log/actions", () => ({
	getAuditLogsAction: state.logs,
	exportAuditLogsAction: state.exportLogs,
}));
vi.mock("@/app/[locale]/(app)/settings/audit-export/actions", () => ({
	getAuditConfigAction: state.config,
	getAuditPackagesAction: state.packages,
	getAuditPackRequestsAction: state.requests,
	getAuditPackDownloadUrlAction: state.download,
	verifyAuditPackageAction: state.verify,
	createAuditPackAction: state.generate,
}));
vi.mock("@/lib/queue/use-job-status", () => ({
	useJobStatus: () => ({ status: null }),
}));
vi.mock("@/hooks/use-display-context", () => ({
	useDisplayContext: () => ({ locale: "en-US", timezone: "UTC", timeFormat: "24h" }),
}));
vi.mock("next-intl", async (importOriginal) => ({
	...(await importOriginal<typeof import("next-intl")>()),
	useLocale: () => "en-US",
}));

import {
	useViewRefreshAction,
	ViewRefreshProvider,
} from "@/components/providers/view-refresh-provider";
import { AuditLogViewer } from "../audit-log-viewer";
import { AuditPackGeneratorCard } from "./audit-pack-generator-card";
import { AuditConfiguration, AuditPackageRecords } from "./audit-resources";
import { AuditWorkspace } from "./audit-workspace";

const tabs = [
	{
		value: "activity",
		label: "Activity",
		description: "Activity for this organization",
		panel: <p>Activity evidence</p>,
	},
	{ value: "packages", label: "Packages", description: "Packages", panel: <p>Package records</p> },
];
beforeEach(() => {
	state.pending = false;
	state.actor = "actor";
	state.org = "org";
	state.listeners.clear();
	vi.clearAllMocks();
	window.history.replaceState(null, "", "/en/settings/audit-export?tab=activity&search=kept");
});
function workspace(readId = "read") {
	return (
		<QueryClientProvider client={new QueryClient()}>
			<AuditWorkspace userId="actor" organizationId="org" readId={readId} tabs={tabs} />
		</QueryClientProvider>
	);
}
it("retires completed evidence through a pending retained session until a new authorized read arrives", () => {
	const view = render(workspace());
	expect(screen.getByRole("region", { name: "Audit settings workspace" })).toBeTruthy();
	state.pending = true;
	view.rerender(workspace());
	expect(screen.queryByRole("region", { name: "Audit settings workspace" })).toBeNull();
	state.pending = false;
	view.rerender(workspace());
	expect(screen.queryByRole("region", { name: "Audit settings workspace" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	expect(state.refresh).toHaveBeenCalledOnce();
	view.rerender(workspace("fresh"));
	expect(screen.getByRole("region", { name: "Audit settings workspace" })).toBeTruthy();
});
it("remembers a synchronous actor/org A–B–A interruption and retains arrival filters on tab navigation", () => {
	const view = render(workspace());
	fireEvent.click(screen.getByRole("button", { name: "Generate audit package" }));
	expect(window.location.search).toBe("?tab=packages&search=kept");
	act(() => {
		for (const fn of state.listeners)
			fn({
				isPending: false,
				data: { user: { id: "actor" }, session: { activeOrganizationId: "other" } },
			});
	});
	view.rerender(workspace());
	expect(screen.queryByRole("tab", { name: "Activity" })).toBeNull();
});

const stamp = new Date("2026-01-01T12:00:00Z");
const transient = { success: false, code: "DatabaseError", error: "Synthetic outage" };
const refused = { success: false, code: "AuthorizationError", error: "Synthetic refusal" };
const readers = ["audit-logs", "audit-packages", "audit-requests", "audit-config"];

function activityFor(name: string) {
	return {
		success: true,
		data: {
			logs: [
				{
					id: "synthetic-log",
					entityType: "test",
					entityId: "synthetic-entity",
					action: "test.updated",
					performedBy: "actor",
					performedByName: name,
					employeeId: null,
					changes: null,
					metadata: null,
					ipAddress: null,
					userAgent: null,
					timestamp: stamp,
				},
			],
			total: 1,
			hasMore: false,
		},
	};
}

function HeaderRefresh() {
	const { refresh, isRefreshing } = useViewRefreshAction();
	return (
		<button type="button" disabled={isRefreshing} onClick={refresh}>
			Refresh data
		</button>
	);
}

function mountReaders() {
	state.logs.mockReset().mockResolvedValue(activityFor("Previously admitted actor"));
	state.config.mockReset().mockResolvedValue({
		success: true,
		data: {
			retentionYears: 10,
			retentionMode: "governance",
			autoEnableDataExports: false,
			autoEnablePayrollExports: false,
			isEnabled: true,
			objectLockSupported: false,
		},
	});
	state.packages.mockReset().mockResolvedValue({
		success: true,
		data: [1, 2].map((id) => ({
			id: `synthetic-package-${id}`,
			status: "completed",
			exportType: "data",
			fileCount: id,
			fileSizeBytes: id,
			createdAt: stamp,
			retentionYears: 10,
		})),
	});
	state.requests.mockReset().mockResolvedValue({
		success: true,
		data: [
			{
				id: "synthetic-request",
				status: "completed",
				startDate: stamp,
				endDate: stamp,
				createdAt: stamp,
				artifact: { entryCount: 67 },
			},
		],
	});
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
	const panels = [
		{
			...tabs[0],
			panel: <AuditLogViewer organizationId="org" organizationTimezone="UTC" />,
		},
		{
			...tabs[1],
			panel: (
				<>
					<AuditPackGeneratorCard organizationId="org" organizationTimezone="UTC" />
					<AuditPackageRecords organizationId="org" />
				</>
			),
		},
		{
			value: "config",
			label: "Configuration",
			description: "Audit configuration",
			panel: <AuditConfiguration organizationId="org" section="config" />,
		},
	];
	const element = (readId = "read") => (
		<QueryClientProvider client={client}>
			<ViewRefreshProvider>
				<HeaderRefresh />
				<AuditWorkspace userId="actor" organizationId="org" readId={readId} tabs={panels} />
			</ViewRefreshProvider>
		</QueryClientProvider>
	);
	const view = render(element());
	return {
		client,
		view,
		element,
		selectTab(name: string) {
			fireEvent.click(screen.getByRole("tab", { name }));
			view.rerender(element());
		},
	};
}

function expectWithdrawn() {
	expect(screen.queryByText("Previously admitted actor")).toBeNull();
	expect(screen.queryByText("Late actor")).toBeNull();
	expect(screen.queryByText("67")).toBeNull();
	expect(screen.queryAllByText("10y")).toHaveLength(0);
	expect(
		screen.queryByRole("button", { name: /^(Export|Verify|Download|Generate audit pack(age)?)$/ }),
	).toBeNull();
	expect(screen.queryByRole("button", { name: "Save configuration" })).toBeNull();
}

it.each([
	{ reader: "audit-logs", action: "logs", tab: "Activity", code: "AuthorizationError" },
	{ reader: "audit-packages", action: "packages", tab: "Packages", code: "AuthorizationError" },
	{ reader: "audit-requests", action: "requests", tab: "Packages", code: "AuthenticationError" },
] as const)(
	"withdraws previously admitted content when $reader refuses access",
	async ({ reader, action, tab, code }) => {
		const { client, view, element, selectTab } = mountReaders();
		const otherWorkspace = ["audit-packages", "other-org", "actor", "read"];
		client.setQueryData(otherWorkspace, "Synthetic other scope");
		await screen.findByText("Previously admitted actor");
		expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
		selectTab("Packages");
		await screen.findByRole("button", { name: "Download" });
		expect(await screen.findAllByRole("button", { name: "Verify" })).toHaveLength(2);
		if (tab === "Activity") selectTab(tab);

		const refresh = () => client.invalidateQueries({ queryKey: [reader, "org"] });
		const source = state[action];
		source.mockResolvedValueOnce(transient);
		await act(refresh);
		expect((await screen.findByRole("alert")).textContent).toMatch(
			/last loaded|previously loaded/i,
		);
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(screen.getByText("Previously admitted actor")).toBeTruthy();
		expect(screen.getAllByText("10y")).toHaveLength(2);
		expect(screen.getByText("67")).toBeTruthy();

		const open = vi.spyOn(window, "open").mockImplementation(() => null);
		const message =
			code === "AuthenticationError"
				? "Sign in to continue."
				: "You do not have access to this setting.";
		try {
			source.mockResolvedValue({ ...refused, code });
			fireEvent.click(screen.getByRole("button", { name: "Retry" }));
			await waitFor(expectWithdrawn);
			expect(screen.getByRole("alert").textContent).toContain(message);
			for (const key of readers) {
				expect(client.getQueriesData({ queryKey: [key, "org"] })).toEqual([]);
			}
			expect(client.getQueryData(otherWorkspace)).toBe("Synthetic other scope");

			source.mockResolvedValue(transient);
			source.mockClear();
			fireEvent.click(screen.getByRole("button", { name: "Retry" }));
			await waitFor(() => {
				expect(source).toHaveBeenCalledOnce();
				expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty("disabled", false);
			});
			expectWithdrawn();
			expect(screen.getByRole("alert").textContent).toContain(message);
			view.unmount();
			window.history.replaceState(null, "", "/en/settings/audit-export?tab=activity");
			const remounted = render(element("new-arrival"));
			expectWithdrawn();
			expect(screen.getByRole("alert").textContent).toContain(message);

			state.logs.mockResolvedValue(activityFor("Fresh authorized actor"));
			state.packages.mockResolvedValue({ success: true, data: [] });
			state.requests.mockResolvedValue({ success: true, data: [] });
			fireEvent.click(screen.getByRole("button", { name: "Retry" }));
			await screen.findByText("Fresh authorized actor");
			expect(screen.queryByText("Previously admitted actor")).toBeNull();
			expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
			expect(state.exportLogs).not.toHaveBeenCalled();
			expect(state.verify).not.toHaveBeenCalled();
			expect(state.download).not.toHaveBeenCalled();
			expect(open).not.toHaveBeenCalled();
			remounted.unmount();
		} finally {
			open.mockRestore();
		}
	},
);

it("discards a late activity result from a kept-mounted tab after a sibling reader refuses", async () => {
	const { client, selectTab } = mountReaders();
	await screen.findByText("Previously admitted actor");
	const late = Promise.withResolvers<ReturnType<typeof activityFor>>();
	state.logs.mockReturnValueOnce(late.promise);
	const pending = client.invalidateQueries({ queryKey: ["audit-logs", "org"] });
	selectTab("Packages");
	const download = await screen.findByRole("button", { name: "Download" });
	const lateDownload = Promise.withResolvers<{ success: true; data: object }>();
	state.download.mockReturnValueOnce(lateDownload.promise);
	const open = vi.spyOn(window, "open").mockImplementation(() => null);
	try {
		fireEvent.click(download);
		expect(state.download).toHaveBeenCalledOnce();
		state.packages.mockResolvedValue(refused);
		await act(() => client.invalidateQueries({ queryKey: ["audit-packages", "org"] }));
		await waitFor(expectWithdrawn);
		await act(async () => {
			late.resolve(activityFor("Late actor"));
			lateDownload.resolve({ success: true, data: {} });
			await pending;
		});
		expectWithdrawn();
		expect(client.getQueriesData({ queryKey: ["audit-logs", "org"] })).toEqual([]);
		expect(open).not.toHaveBeenCalled();
	} finally {
		open.mockRestore();
	}
});

it("withdraws the whole workspace after a configuration refusal while preserving a draft through an outage", async () => {
	const { client, selectTab } = mountReaders();
	await screen.findByText("Previously admitted actor");
	selectTab("Packages");
	await screen.findByRole("button", { name: "Download" });
	selectTab("Configuration");
	const dataExports = () => screen.getByRole("switch", { name: "Data Exports" });
	await screen.findByRole("button", { name: "Save configuration" });
	fireEvent.click(dataExports());
	expect(dataExports().getAttribute("aria-checked")).toBe("true");

	const refreshConfiguration = () =>
		client.invalidateQueries({ queryKey: ["audit-config", "org"] });
	state.config.mockResolvedValueOnce(transient);
	await act(refreshConfiguration);
	await screen.findByRole("alert");
	expect(dataExports().getAttribute("aria-checked")).toBe("true");

	state.config.mockResolvedValueOnce(refused);
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await waitFor(expectWithdrawn);
	expect(screen.getByRole("alert").textContent).toContain(
		"You do not have access to this setting.",
	);
	for (const reader of readers) {
		expect(client.getQueriesData({ queryKey: [reader, "org"] })).toEqual([]);
	}

	state.config.mockResolvedValueOnce(transient);
	state.config.mockClear();
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await waitFor(() => {
		expect(state.config).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty("disabled", false);
	});
	expectWithdrawn();

	state.logs.mockResolvedValue(activityFor("Fresh authorized actor"));
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByRole("button", { name: "Save configuration" });
	expect(dataExports().getAttribute("aria-checked")).toBe("false");
	selectTab("Activity");
	await screen.findByText("Fresh authorized actor");
	expect(screen.queryByText("Previously admitted actor")).toBeNull();
});

it("releases a package download that settles off-tab without opening a window", async () => {
	const { selectTab } = mountReaders();
	const pending = Promise.withResolvers<{ success: true; data: { url: string } }>();
	const result = { success: true, data: { url: "https://download.invalid/synthetic" } } as const;
	state.download.mockReset().mockReturnValueOnce(pending.promise).mockResolvedValue(result);
	const open = vi.spyOn(window, "open").mockImplementation(() => null);
	try {
		selectTab("Packages");
		const button = await screen.findByRole("button", { name: "Download" });
		fireEvent.click(button);
		expect(button).toHaveProperty("disabled", true);
		selectTab("Activity");
		await act(async () => pending.resolve(result));
		expect(open).not.toHaveBeenCalled();
		selectTab("Packages");
		const restored = screen.getByRole("button", { name: "Download" });
		expect(restored).toHaveProperty("disabled", false);
		fireEvent.click(restored);
		await waitFor(() => expect(open).toHaveBeenCalledOnce());
		expect(state.download).toHaveBeenCalledTimes(2);
	} finally {
		open.mockRestore();
	}
});

it("refreshes each reader once on the active Audit Export tab", async () => {
	const { client, selectTab } = mountReaders();
	await screen.findByText("Previously admitted actor");
	selectTab("Packages");
	await screen.findByRole("button", { name: "Download" });
	await screen.findAllByRole("button", { name: "Verify" });
	selectTab("Configuration");
	await screen.findByRole("button", { name: "Save configuration" });
	selectTab("Activity");
	await screen.findByRole("button", { name: "Export" });
	for (const read of [state.logs, state.packages, state.requests, state.config]) read.mockClear();
	const button = screen.getByRole("button", { name: "Refresh data" });
	await act(async () => fireEvent.click(button));
	await waitFor(() => {
		expect(state.refresh).toHaveBeenCalledOnce();
		expect(button).toHaveProperty("disabled", false);
	});
	expect(state.logs).toHaveBeenCalledOnce();
	for (const read of [state.packages, state.requests, state.config]) {
		expect(read).not.toHaveBeenCalled();
	}

	selectTab("Packages");
	await screen.findByRole("button", { name: "Download" });
	await waitFor(() => expect(client.isFetching()).toBe(0));
	for (const read of [state.logs, state.packages, state.requests, state.config]) read.mockClear();
	await act(async () => fireEvent.click(button));
	await waitFor(() => {
		expect(state.refresh).toHaveBeenCalledTimes(2);
		expect(button).toHaveProperty("disabled", false);
	});
	expect(state.packages).toHaveBeenCalledOnce();
	expect(state.requests).toHaveBeenCalledOnce();
	expect(state.logs).not.toHaveBeenCalled();
	expect(state.config).not.toHaveBeenCalled();
});
