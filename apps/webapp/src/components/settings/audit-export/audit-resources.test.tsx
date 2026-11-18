/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ config: vi.fn(), packages: vi.fn(), refresh: vi.fn() }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_: string, text: string) => text }),
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
vi.mock("@/app/[locale]/(app)/settings/audit-export/actions", () => ({
	getAuditConfigAction: calls.config,
	getAuditPackagesAction: calls.packages,
}));

import { AuditConfiguration } from "./audit-resources";

it("distinguishes a failed key source from a successful read with no eligible key and permits local Retry", async () => {
	calls.config
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce({ success: true, data: null });
	render(
		<QueryClientProvider client={new QueryClient()}>
			<AuditConfiguration organizationId="org" section="keys" />
		</QueryClientProvider>,
	);
	await screen.findByRole("alert");
	expect(screen.queryByText(/No active signing key/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByText(/No active signing key/);
	expect(calls.config).toHaveBeenCalledTimes(2);
});
it("retains the loaded configuration when its refresh has a temporary failure", async () => {
	calls.config
		.mockResolvedValueOnce({
			success: true,
			data: {
				retentionYears: 10,
				retentionMode: "governance",
				autoEnableDataExports: false,
				autoEnablePayrollExports: false,
				isEnabled: true,
				objectLockSupported: false,
			},
		})
		.mockResolvedValueOnce({ success: false, code: "DatabaseError", error: "Unavailable" });
	const client = new QueryClient();
	render(
		<QueryClientProvider client={client}>
			<AuditConfiguration organizationId="org" section="config" />
		</QueryClientProvider>,
	);
	await screen.findByRole("button", { name: "Save configuration" });
	await act(() => client.invalidateQueries({ queryKey: ["audit-config", "org"] }));
	await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
	expect(screen.getByRole("switch", { name: "Data Exports" })).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Enable Audit Export" })).toBeNull();
});
