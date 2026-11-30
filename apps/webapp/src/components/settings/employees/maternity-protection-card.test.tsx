/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestTolgee } from "@/test/render-with-translations";

const mocks = vi.hoisted(() => ({
	attestWillingnessAction: vi.fn(),
	listEveningEndingsAction: vi.fn(),
	listMaternityAuthorizationsAction: vi.fn(async () => ({ success: true, data: [] as object[] })),
	listMaternityProtectionRecordsAction: vi.fn(),
	listOwnMaternityProtectionRecordsAction: vi.fn(),
	recordEveningEndingAction: vi.fn(),
	recordMaternityAuthorizationAction: vi.fn(),
	recordMaternityLimitsPeriodAction: vi.fn(),
	recordMaternityWorkBanAction: vi.fn(),
	recordOwnWillingnessAction: vi.fn(),
	voidMaternityAuthorizationAction: vi.fn(),
	voidMaternityProtectionRecordAction: vi.fn(),
	withdrawEveningEndingAction: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/employees/maternity-protection-actions", () => mocks);

const { MaternityProtectionCard } = await import("./maternity-protection-card");

/** What the server accepts in each state, without gaps before now or announced revocations. */
const accepts = {
	not_willing: { declarationNow: true, attestedDeclaration: true, revocation: false },
	scheduled: { declarationNow: true, attestedDeclaration: true, revocation: true },
	willing: { declarationNow: false, attestedDeclaration: false, revocation: true },
	ended: { declarationNow: false, attestedDeclaration: false, revocation: false },
};

const waivable = (willingness: { status?: keyof typeof accepts } & object) => ({
	id: "r1",
	recordKind: "work_ban",
	workBanKind: "waivable",
	startsOn: "2027-03-10",
	endsOn: "2027-04-20",
	createdAt: new Date("2027-01-01T00:00:00Z"),
	voidedAt: null,
	willingness: {
		status: "not_willing",
		changesAt: null,
		accepts: accepts[willingness.status ?? "not_willing"],
		announcedRevocationAt: null,
		timezone: "Europe/Berlin",
		events: [],
		...willingness,
	},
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

	const scheduled = () =>
		waivable({
			status: "scheduled",
			changesAt: new Date("2027-04-01T06:00:00Z"),
			events: [
				{
					id: "e1",
					eventKind: "declaration",
					provenance: "org_admin_attestation",
					effectiveAt: new Date("2027-04-01T06:00:00Z"),
					recordedAt: new Date("2027-03-12T08:00:00Z"),
				},
			],
		});

	it("shows willingness that starts later as such, and lets the employee declare it from now", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [scheduled()],
		});
		mocks.recordOwnWillingnessAction.mockResolvedValue({ success: true, data: { id: "e" } });
		renderCard("self");

		// In the organization's timezone.
		expect(await screen.findByText(/^Not willing to work yet, willing from .*8:00/)).toBeTruthy();
		expect(screen.queryByText("Willing to work")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Declare willingness" }));
		fireEvent.click(screen.getByRole("button", { name: "Confirm declaration" }));
		await waitFor(() =>
			expect(mocks.recordOwnWillingnessAction).toHaveBeenCalledWith({
				recordId: "r1",
				eventKind: "declaration",
			}),
		);
	});

	it("lets the employee revoke willingness that starts later, in one step", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [scheduled()],
		});
		mocks.recordOwnWillingnessAction.mockResolvedValue({ success: true, data: { id: "e" } });
		renderCard("self");

		fireEvent.click(await screen.findByRole("button", { name: "Revoke willingness" }));
		await waitFor(() =>
			expect(mocks.recordOwnWillingnessAction).toHaveBeenCalledExactlyOnceWith({
				recordId: "r1",
				eventKind: "revocation",
			}),
		);
	});

	it.each([
		["Attest declaration", "declaration"],
		["Attest revocation", "revocation"],
	])("lets an org admin %s while willingness starts later", async (name, eventKind) => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [scheduled()],
		});
		mocks.attestWillingnessAction.mockResolvedValue({ success: true, data: { id: "e" } });
		renderCard("employee");

		expect(await screen.findByText(/^Not willing to work yet, willing from/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name }));
		fireEvent.click(screen.getByRole("button", { name: "Record attestation" }));
		await waitFor(() =>
			expect(mocks.attestWillingnessAction).toHaveBeenCalledExactlyOnceWith({
				employeeId: "employee-a",
				recordId: "r1",
				eventKind,
				effectiveAt: undefined,
			}),
		);
	});

	it("shows when current willingness ends", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [waivable({ status: "willing", changesAt: new Date("2027-04-01T06:00:00Z") })],
		});
		renderCard("self");
		expect(await screen.findByText(/^Willing to work until .*8:00/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Revoke willingness" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Declare willingness" })).toBeNull();
	});

	it.each([
		["willing until an announced revocation", "willing", new Date("2027-04-01T06:00:00Z")],
		["willing, with days before that a paper declaration may cover", "willing", null],
		["not willing any more as the period has ended", "ended", null],
	] as const)(
		"lets an org admin attest a declaration for a given time while she is %s",
		async (_, status, changesAt) => {
			mocks.listMaternityProtectionRecordsAction.mockResolvedValue({
				success: true,
				data: [
					waivable({
						status,
						changesAt,
						accepts: { ...accepts[status], attestedDeclaration: true },
					}),
				],
			});
			mocks.attestWillingnessAction.mockResolvedValue({ success: true, data: { id: "e" } });
			renderCard("employee");

			fireEvent.click(await screen.findByRole("button", { name: "Attest declaration" }));
			// The server refuses one effective now.
			expect(screen.queryByText(/Leave empty for now/)).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Record attestation" }));
			expect(screen.getByLabelText<HTMLInputElement>(/Effective from/).validity.valueMissing).toBe(
				true,
			);
			fireEvent.change(screen.getByLabelText(/Effective from/), {
				target: { value: "2027-04-02T07:30" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Record attestation" }));
			await waitFor(() =>
				expect(mocks.attestWillingnessAction).toHaveBeenCalledExactlyOnceWith({
					employeeId: "employee-a",
					recordId: "r1",
					eventKind: "declaration",
					effectiveAt: { date: "2027-04-02", time: "07:30" },
				}),
			);
			expect(screen.queryAllByRole("button", { name: "Attest revocation" })).toHaveLength(
				status === "willing" ? 1 : 0,
			);
		},
	);

	it("offers an org admin no declaration once it would change nothing", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue({
			success: true,
			data: [waivable({ status: "willing" })],
		});
		renderCard("employee");
		expect(await screen.findByRole("button", { name: "Attest revocation" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Attest declaration" })).toBeNull();
	});

	it.each([
		["not_willing", []],
		["scheduled", ["Revoke willingness"]],
	] as const)(
		"names the announced revocation instead of a declaration it cuts off (%s)",
		async (status, buttons) => {
			mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue({
				success: true,
				data: [
					waivable({
						status,
						changesAt: status === "scheduled" ? new Date("2027-04-01T06:00:00Z") : null,
						accepts: { ...accepts[status], declarationNow: false },
						announcedRevocationAt: new Date("2027-03-09T11:00:00Z"),
					}),
				],
			});
			renderCard("self");
			expect(
				await screen.findByText(/A revocation takes effect Mar 9, 2027, 12:00.*declare/),
			).toBeTruthy();
			expect(screen.queryAllByRole("button").map((button) => button.textContent)).toEqual(buttons);
		},
	);

	it.each(["self", "employee"] as const)(
		"keeps a voided period's willingness history readable, without controls (%s view)",
		async (view) => {
			const listed = {
				success: true,
				data: [
					{ ...scheduled(), voidedAt: new Date("2027-03-20T00:00:00Z") },
					{
						...waivable({
							status: "willing",
							events: [
								{
									id: "e2",
									eventKind: "declaration",
									provenance: "employee_declaration",
									effectiveAt: new Date("2027-03-01T08:00:00Z"),
									recordedAt: new Date("2027-03-01T08:00:00Z"),
								},
							],
						}),
						id: "r2",
						voidedAt: new Date("2027-03-21T00:00:00Z"),
					},
				],
			};
			mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue(listed);
			mocks.listMaternityProtectionRecordsAction.mockResolvedValue(listed);
			renderCard(view);

			expect(await screen.findByText(/Declaration attested by an org admin/)).toBeTruthy();
			expect(screen.getByText(/Declared in Z8/)).toBeTruthy();
			// It lifts nothing any more.
			expect(screen.queryByText(/^(Not willing|Willing) to work/)).toBeNull();
			// The admin's form for a new period is the only control left.
			expect(screen.queryAllByRole("button").map((button) => button.textContent)).toEqual(
				view === "self" ? [] : ["Record period"],
			);
		},
	);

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

describe("MaternityProtectionCard, limits period (#2117)", () => {
	it("lets an org admin record one with both dates", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue({ success: true, data: [] });
		mocks.recordMaternityLimitsPeriodAction.mockResolvedValue({ success: true, data: { id: "r" } });
		renderCard("employee");

		fireEvent.click(await screen.findByRole("radio", { name: /Working-time limits/ }));
		expect(screen.getByText(/90 hours in any 14 consecutive days/)).toBeTruthy();
		const first = screen.getByLabelText<HTMLInputElement>("First day");
		const last = screen.getByLabelText<HTMLInputElement>("Last day");
		expect(first.required && last.required).toBe(true);
		fireEvent.change(first, { target: { value: "2027-03-10" } });
		fireEvent.change(last, { target: { value: "2027-09-05" } });
		fireEvent.click(screen.getByRole("button", { name: "Record period" }));
		await waitFor(() =>
			expect(mocks.recordMaternityLimitsPeriodAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				startsOn: "2027-03-10",
				endsOn: "2027-09-05",
			}),
		);
		expect(mocks.recordMaternityWorkBanAction).not.toHaveBeenCalled();
	});
});

describe("MaternityProtectionCard, what ends the evening exception (#2119)", () => {
	const limits = (voidedAt: Date | null = null) => ({
		success: true,
		data: [
			{
				id: "l1",
				recordKind: "limits_period",
				workBanKind: null,
				startsOn: "2027-03-10",
				endsOn: "2027-12-31",
				createdAt: new Date("2027-01-01T00:00:00Z"),
				voidedAt,
				willingness: null,
			},
		],
	});
	const endings = (data: readonly object[]) => ({
		success: true,
		data: { timezone: "Europe/Berlin", endings: data },
	});

	it("records a refusal after a confirmation, and withdraws one", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue(limits());
		mocks.listEveningEndingsAction.mockResolvedValue(
			endings([
				{
					id: "e1",
					endingKind: "provisional_prohibition",
					recordedAt: new Date("2027-03-12T09:00:00Z"),
					withdrawnAt: null,
				},
			]),
		);
		mocks.recordEveningEndingAction.mockResolvedValue({ success: true, data: { id: "e2" } });
		mocks.withdrawEveningEndingAction.mockResolvedValue({ success: true, data: undefined });
		renderCard("employee");
		fireEvent.click(await screen.findByRole("button", { name: "Record refusal" }));
		expect(mocks.recordEveningEndingAction).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Confirm: Record refusal" }));
		await waitFor(() =>
			expect(mocks.recordEveningEndingAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				endingKind: "refusal",
			}),
		);
		fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
		fireEvent.click(screen.getByRole("button", { name: "Confirm: Withdraw" }));
		await waitFor(() =>
			expect(mocks.withdrawEveningEndingAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				endingId: "e1",
			}),
		);
	});

	it("shows none without a limits period, nor to the employee", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue(limits(new Date()));
		renderCard("employee");
		await screen.findByText("Voided");
		expect(screen.queryByText("Decisions on evening work")).toBeNull();
		cleanup();
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue(limits());
		renderCard("self");
		await screen.findByText("Working-time limits");
		expect(screen.queryByText("Decisions on evening work")).toBeNull();
		expect(mocks.listEveningEndingsAction).not.toHaveBeenCalled();
	});
});

describe("MaternityProtectionCard, authorizations (#2121)", () => {
	const limits = {
		success: true,
		data: [
			{
				id: "l1",
				recordKind: "limits_period",
				workBanKind: null,
				startsOn: "2027-03-10",
				endsOn: "2027-12-31",
				createdAt: new Date("2027-01-01T00:00:00Z"),
				voidedAt: null,
				willingness: null,
			},
		],
	};

	it("records scope, authority, decision and validity, and voids one after a confirmation", async () => {
		mocks.listMaternityProtectionRecordsAction.mockResolvedValue(limits);
		mocks.listEveningEndingsAction.mockResolvedValue({
			success: true,
			data: { timezone: "Europe/Berlin", endings: [] },
		});
		mocks.listMaternityAuthorizationsAction.mockResolvedValue({
			success: true,
			data: [
				{
					id: "a1",
					coversOvertime: true,
					coversNightWork: true,
					authority: "Bezirksregierung",
					decidedOn: "2027-03-01",
					validFrom: "2027-03-15",
					validUntil: "2027-04-15",
					createdAt: new Date("2027-03-02T00:00:00Z"),
					voidedAt: null,
				},
			],
		});
		mocks.recordMaternityAuthorizationAction.mockResolvedValue({
			success: true,
			data: { id: "a2" },
		});
		mocks.voidMaternityAuthorizationAction.mockResolvedValue({ success: true, data: undefined });
		renderCard("employee");
		const entry = (await screen.findByText("Overtime and night work")).closest("li");
		if (!entry) throw new Error("no entry");
		expect(entry.textContent).toContain("Bezirksregierung");
		fireEvent.click(within(entry).getByRole("button", { name: "Void" }));
		expect(mocks.voidMaternityAuthorizationAction).not.toHaveBeenCalled();
		fireEvent.click(within(entry).getByRole("button", { name: "Confirm void" }));
		await waitFor(() =>
			expect(mocks.voidMaternityAuthorizationAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				authorizationId: "a1",
			}),
		);

		fireEvent.click(screen.getByRole("checkbox", { name: "Night work (22:00 to 06:00)" }));
		const enter = (label: string, value: string) =>
			fireEvent.change(screen.getByLabelText(label), { target: { value } });
		enter("Authority (name only)", "Gewerbeaufsicht");
		enter("Decision date", "2027-03-05");
		enter("Valid from", "2027-05-01");
		enter("Valid until (last day)", "2027-05-31");
		fireEvent.click(screen.getByRole("button", { name: "Record authorization" }));
		await waitFor(() =>
			expect(mocks.recordMaternityAuthorizationAction).toHaveBeenCalledWith({
				employeeId: "employee-a",
				coversOvertime: false,
				coversNightWork: true,
				authority: "Gewerbeaufsicht",
				decidedOn: "2027-03-05",
				validFrom: "2027-05-01",
				validUntil: "2027-05-31",
			}),
		);
	});

	it("is not for the employee", async () => {
		mocks.listOwnMaternityProtectionRecordsAction.mockResolvedValue(limits);
		renderCard("self");
		await screen.findByText("Working-time limits");
		expect(screen.queryByText("Authorizations for overtime and night work")).toBeNull();
		expect(mocks.listMaternityAuthorizationsAction).not.toHaveBeenCalled();
	});
});
