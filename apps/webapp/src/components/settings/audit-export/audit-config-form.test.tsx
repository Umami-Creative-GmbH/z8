/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ save: vi.fn(), initialize: vi.fn(), refresh: vi.fn() }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_: string, fallback: string) => fallback }),
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ refresh: actions.refresh }) }));
vi.mock("@/app/[locale]/(app)/settings/audit-export/actions", () => ({
	updateAuditConfigAction: actions.save,
	initializeAuditExportAction: actions.initialize,
}));

import { Activity } from "react";
import { AuditConfigForm } from "./audit-config-form";
import { AuditScope } from "./audit-scope";

const config = {
	retentionYears: 10,
	retentionMode: "governance" as const,
	autoEnableDataExports: false,
	autoEnablePayrollExports: false,
	isEnabled: true,
	objectLockSupported: false,
};
beforeEach(() => {
	vi.clearAllMocks();
});
it("keeps an independent configuration draft until explicit Save, retaining it after refusal for retry", async () => {
	actions.save
		.mockResolvedValueOnce({ success: false, error: "Refused" })
		.mockResolvedValueOnce({ success: true, data: { ...config, autoEnableDataExports: true } });
	render(
		<QueryClientProvider client={new QueryClient()}>
			<AuditConfigForm initialConfig={config} />
		</QueryClientProvider>,
	);
	fireEvent.click(screen.getByRole("switch", { name: "Data Exports" }));
	expect(actions.save).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
	await screen.findByRole("alert");
	expect(screen.getByRole("switch", { name: "Data Exports" }).getAttribute("aria-checked")).toBe(
		"true",
	);
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await waitFor(() => expect(actions.save).toHaveBeenCalledTimes(2));
	expect(actions.save).toHaveBeenLastCalledWith({
		retentionYears: 10,
		retentionMode: "governance",
		autoEnableDataExports: true,
		autoEnablePayrollExports: false,
	});
});
it("keeps an uncertain Save reserved across tab retirement and ignores its late feedback", async () => {
	let settle: (result: unknown) => void = () => {};
	actions.save.mockImplementation(
		() =>
			new Promise((resolve) => {
				settle = resolve;
			}),
	);
	const client = new QueryClient();
	const view = (active: boolean) => (
		<QueryClientProvider client={client}>
			<AuditScope value={{ userId: "actor", organizationId: "org", readId: "read", active }}>
				<AuditConfigForm initialConfig={config} />
			</AuditScope>
		</QueryClientProvider>
	);
	const mounted = render(view(true));
	fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
	await waitFor(() => expect(actions.save).toHaveBeenCalledOnce());
	mounted.rerender(view(false));
	mounted.rerender(view(true));
	expect(screen.getByRole("button", { name: "Save configuration" })).toHaveProperty(
		"disabled",
		true,
	);
	fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
	expect(actions.save).toHaveBeenCalledOnce();
	settle({ success: true, data: config });
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Save configuration" })).toHaveProperty(
			"disabled",
			false,
		),
	);
	expect(screen.queryByText("Configuration updated")).toBeNull();
	expect(actions.refresh).toHaveBeenCalledOnce();
});

it("retires a queued DOM submit before TanStack validation can send it in a new tab arrival", async () => {
	const client = new QueryClient();
	const view = (active: boolean) => (
		<QueryClientProvider client={client}>
			<AuditScope value={{ userId: "actor", organizationId: "org", readId: "read", active }}>
				<AuditConfigForm initialConfig={config} />
			</AuditScope>
		</QueryClientProvider>
	);
	const mounted = render(view(true));
	fireEvent.submit(screen.getByRole("form", { name: "Audit Export Configuration" }));
	mounted.rerender(view(false));
	mounted.rerender(view(true));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Save configuration" })).toHaveProperty(
			"disabled",
			false,
		),
	);
	expect(actions.save).not.toHaveBeenCalled();
});

it("keeps pending Save reserved through React Activity hide and reveal until settlement", async () => {
	let settle: (result: unknown) => void = () => {};
	actions.save.mockImplementation(
		() =>
			new Promise((resolve) => {
				settle = resolve;
			}),
	);
	const client = new QueryClient();
	const view = (visible: boolean) => (
		<QueryClientProvider client={client}>
			<Activity mode={visible ? "visible" : "hidden"}>
				<AuditConfigForm initialConfig={config} />
			</Activity>
		</QueryClientProvider>
	);
	const mounted = render(view(true));
	fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
	await waitFor(() => expect(actions.save).toHaveBeenCalledOnce());
	mounted.rerender(view(false));
	mounted.rerender(view(true));
	expect(screen.getByRole("button", { name: "Save configuration" })).toHaveProperty(
		"disabled",
		true,
	);
	settle({ success: true, data: config });
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Save configuration" })).toHaveProperty(
			"disabled",
			false,
		),
	);
	expect(actions.save).toHaveBeenCalledOnce();
	expect(screen.queryByText("Configuration updated")).toBeNull();
});
