/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestTolgee } from "@/test/render-with-translations";

const mocks = vi.hoisted(() => ({
	attestWillingnessAction: vi.fn(),
	listMaternityProtectionRecordsAction: vi.fn(),
	listOwnMaternityProtectionRecordsAction: vi.fn(),
	recordMaternityWorkBanAction: vi.fn(),
	recordOwnWillingnessAction: vi.fn(),
	voidMaternityProtectionRecordAction: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/employees/maternity-protection-actions", () => mocks);

const { MaternityProtectionCard } = await import("./maternity-protection-card");

const waivable = (willingness: object) => ({
	id: "r1",
	recordKind: "work_ban",
	workBanKind: "waivable",
	startsOn: "2027-03-10",
	endsOn: "2027-04-20",
	createdAt: new Date("2027-01-01T00:00:00Z"),
	voidedAt: null,
	willingness: { status: "not_willing", timezone: "Europe/Berlin", events: [], ...willingness },
});

function renderCard(view: "self" | "employee") {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<TolgeeProvider tolgee={createTestTolgee()} fallback={null}>
			<QueryClientProvider client={client}>
				<MaternityProtectionCard view={view} organizationId="org" employeeId="employee-a" />
			</QueryClientProvider>
		</TolgeeProvider>,
	);
}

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
					willingness: null,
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

describe("MaternityProtectionCard, willingness (#2116)", () => {
	it("lets the employee declare after confirming, and revoke", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValueOnce({
			success: true,
			data: [waivable({})],
		});
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [
				waivable({
					status: "willing",
					events: [
						{
							id: "e1",
							eventKind: "declaration",
							provenance: "employee_declaration",
							effectiveAt: new Date("2027-03-01T08:00:00Z"),
							recordedAt: new Date("2027-03-01T08:00:00Z"),
						},
					],
				}),
			],
		});
		mocks.recordOwnWillingnessAction.mockResolvedValue({ success: true, data: { id: "e" } });
		renderCard("self");

		fireEvent.click(await screen.findByRole("button", { name: "Declare willingness" }));
		expect(mocks.recordOwnWillingnessAction).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Confirm declaration" }));
		await waitFor(() =>
			expect(mocks.recordOwnWillingnessAction).toHaveBeenCalledWith({
				recordId: "r1",
				eventKind: "declaration",
			}),
		);
		// In the organization's timezone, with who it came from.
		expect(await screen.findByText(/Declared in Z8/)).toBeTruthy();
		expect(screen.getByText(/9:00/)).toBeTruthy();

		// One step: revoking must not be held up by a confirmation.
		fireEvent.click(await screen.findByRole("button", { name: "Revoke willingness" }));
		await waitFor(() =>
			expect(mocks.recordOwnWillingnessAction).toHaveBeenLastCalledWith({
				recordId: "r1",
				eventKind: "revocation",
			}),
		);
		expect(mocks.attestWillingnessAction).not.toHaveBeenCalled();
	});

	it("offers nothing on an ended, a voided or a mandatory period", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [
				waivable({ status: "ended" }),
				{ ...waivable({}), id: "r2", voidedAt: new Date("2027-02-01T00:00:00Z") },
				{ ...waivable({}), id: "r3", workBanKind: "mandatory", willingness: null },
			],
		});
		renderCard("self");
		await screen.findByText("Mandatory work ban");
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("lets an org admin attest with an effective time or now, and explains a refusal", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [waivable({})],
		});
		mocks.attestWillingnessAction.mockResolvedValue({
			success: false,
			code: "ValidationError",
			refusal: "maternity_willingness_effective_time",
		});
		renderCard("employee");
		fireEvent.click(await screen.findByRole("button", { name: "Attest declaration" }));
		const input = screen.getByLabelText(/Effective from/);
		fireEvent.change(input, { target: { value: "2027-03-02T07:30" } });
		fireEvent.click(screen.getByRole("button", { name: "Record attestation" }));
		await waitFor(() =>
			expect(mocks.attestWillingnessAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				recordId: "r1",
				eventKind: "declaration",
				effectiveAt: { date: "2027-03-02", time: "07:30" },
			}),
		);
		expect(await screen.findByText(/Choose an effective time that exists/)).toBeTruthy();

		fireEvent.change(input, { target: { value: "" } });
		fireEvent.click(screen.getByRole("button", { name: "Record attestation" }));
		await waitFor(() =>
			expect(mocks.attestWillingnessAction).toHaveBeenLastCalledWith({
				employeeId: "employee-a",
				recordId: "r1",
				eventKind: "declaration",
				effectiveAt: undefined,
			}),
		);
	});

	it("records a waivable period by its dates, with guidance that names no case to record", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue({ success: true, data: [] });
		mocks.recordMaternityWorkBanAction.mockResolvedValue({ success: true, data: { id: "r" } });
		renderCard("employee");
		await screen.findByText("No protection periods recorded.");
		expect(screen.getByText(/after the birth 8 weeks/)).toBeTruthy();
		fireEvent.click(screen.getByRole("radio", { name: /Waivable/ }));
		const guidance = screen.getByText(/6 weeks before/);
		expect(guidance.textContent).toMatch(/13th.*17th.*20th/);
		expect(within(guidance).queryByRole("radio")).toBeNull();
		fireEvent.change(screen.getByLabelText("First day"), { target: { value: "2027-03-10" } });
		fireEvent.change(screen.getByLabelText("Last day"), { target: { value: "2027-04-20" } });
		fireEvent.click(screen.getByRole("button", { name: "Record period" }));
		await waitFor(() =>
			expect(mocks.recordMaternityWorkBanAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				banKind: "waivable",
				startsOn: "2027-03-10",
				endsOn: "2027-04-20",
			}),
		);
	});
});
