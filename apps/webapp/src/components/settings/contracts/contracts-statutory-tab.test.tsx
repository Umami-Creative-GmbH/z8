/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getStatutorySettingsAction: vi.fn(),
	updateStatutoryPreferencesAction: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, unknown>) =>
			Object.entries(params ?? {}).reduce(
				(text, [k, v]) => text.replaceAll(`{${k}}`, String(v)),
				fallback,
			),
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-actions", () => ({
	getStatutorySettingsAction: mocks.getStatutorySettingsAction,
	updateStatutoryPreferencesAction: mocks.updateStatutoryPreferencesAction,
}));

const { ContractsStatutoryTab } = await import("./contracts-statutory-tab");
const { UserPreferencesProvider } =
	await import("@/components/providers/user-preferences-provider");

function baseline(
	key: string,
	value: number,
	unit: string,
	effectiveFromDate: string,
	effectiveUntilDate: string | null,
	status: "past" | "current" | "upcoming",
) {
	return {
		key,
		countryCode: "DE",
		value,
		unit,
		currency: unit === "cents" ? "EUR" : null,
		effectiveFromDate,
		effectiveUntilDate,
		legalReference: "§ 8 Abs. 1a SGB IV",
		notes: null,
		domain: "minijob",
		status,
	};
}

function renderTab({ timeFormat = "24h" }: { timeFormat?: "24h" | "12h" } = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<UserPreferencesProvider timeFormat={timeFormat}>
			<QueryClientProvider client={client}>
				<ContractsStatutoryTab organizationId="org-1" />
			</QueryClientProvider>
		</UserPreferencesProvider>,
	);
}

describe("ContractsStatutoryTab (#1988)", () => {
	afterEach(cleanup);

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStatutorySettingsAction.mockResolvedValue({
			success: true,
			data: {
				today: "2026-11-23",
				preferences: {
					warningThresholdPercent: 80,
					criticalThresholdPercent: 95,
					blockJarbschgShiftPublish: false,
					applyJarbschgToMinorContractors: false,
					workingStudentDaytimeStartMinute: 360,
					workingStudentDaytimeEndMinute: 1080,
					arbzgDeviation: null,
					isDefault: true,
				},
				baselines: [
					baseline(
						"de_minijob_monthly_limit_cents",
						55_600,
						"cents",
						"2025-01-01",
						"2026-01-01",
						"past",
					),
					baseline(
						"de_minijob_monthly_limit_cents",
						60_300,
						"cents",
						"2026-01-01",
						"2027-01-01",
						"current",
					),
					baseline(
						"de_minijob_monthly_limit_cents",
						63_300,
						"cents",
						"2027-01-01",
						null,
						"upcoming",
					),
				],
			},
		});
		mocks.updateStatutoryPreferencesAction.mockResolvedValue({
			success: true,
			data: {
				warningThresholdPercent: 70,
				criticalThresholdPercent: 95,
				blockJarbschgShiftPublish: true,
				applyJarbschgToMinorContractors: false,
				workingStudentDaytimeStartMinute: 360,
				workingStudentDaytimeEndMinute: 1080,
				arbzgDeviation: null,
				isDefault: false,
			},
		});
	});

	it("lists current and upcoming baselines and reveals earlier ones on request", async () => {
		renderTab();

		expect(await screen.findByText("€603.00")).toBeTruthy();
		expect(screen.getByText("€633.00")).toBeTruthy();
		expect(screen.getByText("Upcoming")).toBeTruthy();
		expect(screen.queryByText("€556.00")).toBeNull();

		fireEvent.click(screen.getByRole("checkbox", { name: "Show earlier values" }));

		expect(screen.getByText("€556.00")).toBeTruthy();
	});

	it("saves the organization's warning settings", async () => {
		renderTab();
		const warning = await screen.findByLabelText("Warning at");

		fireEvent.change(warning, { target: { value: "70" } });
		fireEvent.click(screen.getByRole("switch", { name: /Block publishing/ }));
		fireEvent.click(screen.getByRole("button", { name: "Save warning settings" }));

		await waitFor(() =>
			expect(mocks.updateStatutoryPreferencesAction).toHaveBeenCalledWith({
				warningThresholdPercent: 70,
				criticalThresholdPercent: 95,
				blockJarbschgShiftPublish: true,
				applyJarbschgToMinorContractors: false,
				workingStudentDaytimeStartMinute: 360,
				workingStudentDaytimeEndMinute: 1080,
				arbzgDeviation: null,
			}),
		);
		await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
	});

	it("applies youth protection to minor contractors only when switched on (#2022)", async () => {
		renderTab();
		const minorContractors = await screen.findByRole("switch", {
			name: "Apply youth protection (JArbSchG) to minor contractors",
		});

		expect(minorContractors.getAttribute("aria-checked")).toBe("false");
		expect(screen.getByText(/§ 1 Abs. 1 Nr. 3 JArbSchG/)).toBeTruthy();

		fireEvent.click(minorContractors);
		fireEvent.click(screen.getByRole("button", { name: "Save warning settings" }));

		await waitFor(() =>
			expect(mocks.updateStatutoryPreferencesAction).toHaveBeenCalledWith(
				expect.objectContaining({
					blockJarbschgShiftPublish: false,
					applyJarbschgToMinorContractors: true,
				}),
			),
		);
	});

	it("shows the working-student daytime band and saves a changed one (#2017)", async () => {
		const user = userEvent.setup();
		renderTab();
		const from = await screen.findByRole("combobox", { name: "Counts from" });
		const until = screen.getByRole("combobox", { name: "Counts until" });

		expect(from.textContent).toContain("06:00");
		expect(until.textContent).toContain("18:00");
		expect(screen.getByText(/20-hour rule/)).toBeTruthy();
		expect(screen.getByText(/health insurer/)).toBeTruthy();

		await user.click(from);
		await user.click(await screen.findByRole("option", { name: "07:00" }));
		await user.click(until);
		await user.click(await screen.findByRole("option", { name: "24:00" }));
		await user.click(screen.getByRole("button", { name: "Save warning settings" }));

		await waitFor(() =>
			expect(mocks.updateStatutoryPreferencesAction).toHaveBeenCalledWith(
				expect.objectContaining({
					workingStudentDaytimeStartMinute: 420,
					workingStudentDaytimeEndMinute: 1440,
				}),
			),
		);
	});

	it("writes the daytime band in the reader's 12-hour time, the end of the day as midnight", async () => {
		const user = userEvent.setup();
		renderTab({ timeFormat: "12h" });
		const from = await screen.findByRole("combobox", { name: "Counts from" });
		const until = screen.getByRole("combobox", { name: "Counts until" });

		expect(from.textContent).toContain("6:00 AM");
		expect(until.textContent).toContain("6:00 PM");

		await user.click(until);
		await user.click(await screen.findByRole("option", { name: "12:00 AM" }));
		await user.click(screen.getByRole("button", { name: "Save warning settings" }));

		await waitFor(() =>
			expect(mocks.updateStatutoryPreferencesAction).toHaveBeenCalledWith(
				expect.objectContaining({
					workingStudentDaytimeStartMinute: 360,
					workingStudentDaytimeEndMinute: 1440,
				}),
			),
		);
	});

	it("keeps a daytime band that does not start before it ends from being saved", async () => {
		const user = userEvent.setup();
		renderTab();

		await user.click(await screen.findByRole("combobox", { name: "Counts from" }));
		await user.click(await screen.findByRole("option", { name: "18:00" }));
		await user.click(screen.getByRole("button", { name: "Save warning settings" }));

		expect(await screen.findByText("The daytime band must start before it ends.")).toBeTruthy();
		expect(mocks.updateStatutoryPreferencesAction).not.toHaveBeenCalled();
	});

	it("clears the daytime band's order error once the end moves after the start", async () => {
		const user = userEvent.setup();
		renderTab();

		await user.click(await screen.findByRole("combobox", { name: "Counts from" }));
		await user.click(await screen.findByRole("option", { name: "18:00" }));
		await user.click(screen.getByRole("button", { name: "Save warning settings" }));
		expect(await screen.findByText("The daytime band must start before it ends.")).toBeTruthy();

		await user.click(screen.getByRole("combobox", { name: "Counts until" }));
		await user.click(await screen.findByRole("option", { name: "22:00" }));

		await waitFor(() =>
			expect(screen.queryByText("The daytime band must start before it ends.")).toBeNull(),
		);
	});

	it("keeps a warning tier at or above the critical tier from being saved", async () => {
		renderTab();
		const warning = await screen.findByLabelText("Warning at");

		fireEvent.change(warning, { target: { value: "95" } });
		fireEvent.click(screen.getByRole("button", { name: "Save warning settings" }));

		expect(
			await screen.findByText("The warning percentage must be below the critical percentage."),
		).toBeTruthy();
		expect(mocks.updateStatutoryPreferencesAction).not.toHaveBeenCalled();
	});

	describe("§ 7 ArbZG averaging deviation (#2130)", () => {
		const metall = {
			agreementReference: "MTV Metall NRW, § 3 Nr. 2",
			standardWindowWeeks: 52,
			nightWorkerWindowWeeks: 8,
		};

		async function storedDeviation(arbzgDeviation: typeof metall | null) {
			const overview = await mocks.getStatutorySettingsAction();
			mocks.getStatutorySettingsAction.mockResolvedValue({
				...overview,
				data: {
					...overview.data,
					preferences: { ...overview.data.preferences, arbzgDeviation, isDefault: false },
				},
			});
		}

		it("records an agreement with both averaging windows", async () => {
			renderTab();
			const deviation = await screen.findByRole("switch", {
				name: "Apply a collective or works agreement (§ 7 ArbZG)",
			});
			expect(deviation.getAttribute("aria-checked")).toBe("false");
			expect(screen.queryByLabelText("Agreement and enabling clause")).toBeNull();

			fireEvent.click(deviation);
			fireEvent.change(screen.getByLabelText("Agreement and enabling clause"), {
				target: { value: metall.agreementReference },
			});
			fireEvent.change(screen.getByLabelText("Averaging window"), { target: { value: "52" } });
			fireEvent.change(screen.getByLabelText("Night workers"), { target: { value: "8" } });
			fireEvent.click(screen.getByRole("button", { name: "Save warning settings" }));

			await waitFor(() =>
				expect(mocks.updateStatutoryPreferencesAction).toHaveBeenCalledWith(
					expect.objectContaining({ arbzgDeviation: metall }),
				),
			);
		});

		it("starts a new deviation from the effective statutory windows", async () => {
			const overview = await mocks.getStatutorySettingsAction();
			const weeks = (key: string, value: number, status: "past" | "current" | "upcoming") =>
				baseline(key, value, "weeks", "2026-01-01", null, status);
			mocks.getStatutorySettingsAction.mockResolvedValue({
				...overview,
				data: {
					...overview.data,
					baselines: [
						weeks("de_arbzg_average_window_weeks", 24, "past"),
						weeks("de_arbzg_average_window_weeks", 26, "current"),
						weeks("de_arbzg_average_window_weeks", 16, "upcoming"),
						weeks("de_arbzg_night_worker_window_weeks", 5, "current"),
					],
				},
			});
			renderTab();
			fireEvent.click(
				await screen.findByRole("switch", {
					name: "Apply a collective or works agreement (§ 7 ArbZG)",
				}),
			);

			expect((screen.getByLabelText("Averaging window") as HTMLInputElement).value).toBe("26");
			expect((screen.getByLabelText("Night workers") as HTMLInputElement).value).toBe("5");
		});

		it("keeps a deviation without an agreement reference or outside 1–52 weeks from being saved", async () => {
			renderTab();
			fireEvent.click(
				await screen.findByRole("switch", {
					name: "Apply a collective or works agreement (§ 7 ArbZG)",
				}),
			);
			fireEvent.change(screen.getByLabelText("Agreement and enabling clause"), {
				target: { value: "   " },
			});
			fireEvent.change(screen.getByLabelText("Averaging window"), { target: { value: "53" } });
			fireEvent.change(screen.getByLabelText("Night workers"), { target: { value: "0" } });
			fireEvent.click(screen.getByRole("button", { name: "Save warning settings" }));

			expect(
				await screen.findByText("Name the collective or works agreement and its enabling clause."),
			).toBeTruthy();
			expect(screen.getAllByText("Enter whole weeks from 1 to 52.")).toHaveLength(2);
			expect(mocks.updateStatutoryPreferencesAction).not.toHaveBeenCalled();
		});

		it("shows a stored agreement and removes it when switched off", async () => {
			await storedDeviation(metall);
			renderTab();

			const reference = (await screen.findByLabelText(
				"Agreement and enabling clause",
			)) as HTMLInputElement;
			expect(reference.value).toBe(metall.agreementReference);
			expect((screen.getByLabelText("Averaging window") as HTMLInputElement).value).toBe("52");
			expect((screen.getByLabelText("Night workers") as HTMLInputElement).value).toBe("8");

			fireEvent.click(
				screen.getByRole("switch", { name: "Apply a collective or works agreement (§ 7 ArbZG)" }),
			);
			fireEvent.click(screen.getByRole("button", { name: "Save warning settings" }));

			await waitFor(() =>
				expect(mocks.updateStatutoryPreferencesAction).toHaveBeenCalledWith(
					expect.objectContaining({ arbzgDeviation: null }),
				),
			);
		});
	});
});
