/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestTolgee } from "@/test/render-with-translations";

const mocks = vi.hoisted(() => ({
	listMaternityProtectionRecordsAction: vi.fn(),
	listOwnMaternityProtectionRecordsAction: vi.fn(),
	recordMaternityWorkBanAction: vi.fn(),
	voidMaternityProtectionRecordAction: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/employees/maternity-protection-actions", () => mocks);

const { MaternityProtectionCard } = await import("./maternity-protection-card");

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("MaternityProtectionCard, self view", () => {
	it("never shows one account's records to the next one signed in on the same page", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValueOnce({
			success: true,
			data: [
				{
					id: "r1",
					recordKind: "work_ban",
					workBanKind: "mandatory",
					startsOn: "2027-03-10",
					endsOn: "2027-05-05",
					createdAt: new Date("2027-01-01T00:00:00Z"),
					voidedAt: null,
				},
			],
		});
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({ success: true, data: [] });
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const tolgee = createTestTolgee();
		const card = (employeeId: string) => (
			<TolgeeProvider tolgee={tolgee} fallback={null}>
				<QueryClientProvider client={client}>
					<MaternityProtectionCard view="self" organizationId="org" employeeId={employeeId} />
				</QueryClientProvider>
			</TolgeeProvider>
		);

		const page = render(card("employee-a"));
		await screen.findByText("Mandatory work ban");
		page.rerender(card("employee-b"));
		expect(screen.queryByText("Mandatory work ban")).toBeNull();
		await waitFor(() =>
			expect(mocks.listOwnMaternityProtectionRecordsAction).toHaveBeenCalledTimes(2),
		);
		expect(screen.queryByText("Mandatory work ban")).toBeNull();
	});
});
