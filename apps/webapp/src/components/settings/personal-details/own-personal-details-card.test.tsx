/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	OwnPersonalDetailsRequest,
	PersonalDetailsView,
} from "@/lib/organization/personal-details/types";
import { OwnPersonalDetailsCard } from "./own-personal-details-card";

const {
	requestOwnBankAccountChange,
	requestOwnHealthInsuranceChange,
	requestOwnHomeAddressChange,
	withdrawOwnPersonalDetailsRequest,
	refresh,
} = vi.hoisted(() => ({
	requestOwnBankAccountChange: vi.fn(),
	requestOwnHealthInsuranceChange: vi.fn(),
	requestOwnHomeAddressChange: vi.fn(),
	withdrawOwnPersonalDetailsRequest: vi.fn(),
	refresh: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/employees/personal-details-actions", () => ({
	changeEmployeeBankAccount: vi.fn(),
	changeEmployeeHealthInsurance: vi.fn(),
	changeEmployeeHomeAddress: vi.fn(),
	requestOwnBankAccountChange,
	requestOwnHealthInsuranceChange,
	requestOwnHomeAddressChange,
	withdrawOwnPersonalDetailsRequest,
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ refresh }),
}));

vi.mock("@/navigation", () => ({
	Link: ({
		href,
		children,
		className,
	}: {
		href: string;
		children: unknown;
		className?: string;
	}) => (
		<a href={href} className={className}>
			{children as never}
		</a>
	),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string>) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => params?.[name] ?? `{${name}}`),
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

const ERIKA_IBAN = "DE89370400440532013000";

const view: PersonalDetailsView = {
	employeeId: "0b9f7c1e-5d0a-4f3e-9b8c-2a1d3e4f5a6b",
	on: "2026-11-28",
	viewer: { own: true, mayChange: false, revealed: true },
	bankAccount: { current: null, history: [] },
	healthInsurance: null,
	homeAddress: { current: null, history: [] },
	children: null,
};

/** The card's section for one part, by its heading. */
const section = (name: string) => screen.getByRole("region", { name });
const bankAccountSection = () => section("Bank account");

function ownRequest(overrides: Partial<OwnPersonalDetailsRequest>): OwnPersonalDetailsRequest {
	return {
		id: "5b2c8f0e-2f3a-4d8b-9c1e-7a6b5c4d3e2f",
		part: "bank_account",
		status: "open",
		validFrom: "2026-12-01",
		proposed: {
			accountHolder: "Erika Mustermann",
			iban: ERIKA_IBAN,
			ibanLastFour: "3000",
			bic: null,
		},
		reason: "New bank",
		decisionReason: null,
		selfApproved: false,
		submittedAt: "2026-11-28T10:00:00Z",
		decidedAt: null,
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});
afterEach(cleanup);

describe("OwnPersonalDetailsCard requests", () => {
	it("shows the open request with what was asked and withdraws it", async () => {
		withdrawOwnPersonalDetailsRequest.mockResolvedValueOnce({
			success: true,
			data: { status: "withdrawn" },
		});
		render(<OwnPersonalDetailsCard view={view} requests={[ownRequest({})]} />);

		expect(screen.getByRole("region", { name: "Open bank account request" }).textContent).toContain(
			"DE89 3704 0044 0532 0130 00",
		);
		expect(screen.getByText("Your note: New bank")).toBeTruthy();
		expect(
			within(bankAccountSection()).queryByRole("button", { name: "Request a change" }),
		).toBeNull();

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Withdraw request" }));
		});

		expect(withdrawOwnPersonalDetailsRequest).toHaveBeenCalledWith({
			requestId: "5b2c8f0e-2f3a-4d8b-9c1e-7a6b5c4d3e2f",
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("requests a change from today or later with an optional note", async () => {
		requestOwnBankAccountChange.mockResolvedValueOnce({ success: true, data: { status: "open" } });
		render(<OwnPersonalDetailsCard view={view} requests={[]} />);

		fireEvent.click(within(bankAccountSection()).getByRole("button", { name: "Request a change" }));
		fireEvent.change(screen.getByRole("textbox", { name: /Account holder/ }), {
			target: { value: "Erika Mustermann" },
		});
		fireEvent.change(screen.getByRole("textbox", { name: /IBAN/ }), {
			target: { value: "DE89 3704 0044 0532 0130 00" },
		});
		const validFrom = screen.getByLabelText(/Valid from/) as HTMLInputElement;
		expect(validFrom.min).toBe("2026-11-28");
		fireEvent.change(validFrom, { target: { value: "2026-11-27" } });
		expect(await screen.findByText("A request can take effect today or later.")).toBeTruthy();
		fireEvent.change(validFrom, { target: { value: "2026-12-01" } });
		fireEvent.change(screen.getByRole("textbox", { name: /Note/ }), {
			target: { value: "Switching banks" },
		});

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Send request" }));
		});

		expect(requestOwnBankAccountChange).toHaveBeenCalledWith({
			validFrom: "2026-12-01",
			accountHolder: "Erika Mustermann",
			iban: "DE89 3704 0044 0532 0130 00",
			bic: "",
			reason: "Switching banks",
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("shows why the last request was rejected until the next one", () => {
		render(
			<OwnPersonalDetailsCard
				view={view}
				requests={[ownRequest({ status: "rejected", decisionReason: "Not your account" })]}
			/>,
		);

		expect(screen.getByText("Not your account")).toBeTruthy();
		expect(
			within(bankAccountSection()).getByRole("button", { name: "Request a change" }),
		).toBeTruthy();
	});

	it("words a refused request, such as a second open one", async () => {
		requestOwnBankAccountChange.mockResolvedValueOnce({
			success: false,
			error: "An open request for this part waits for its decision",
			code: "ValidationError",
			refusal: "request_open",
		});
		render(<OwnPersonalDetailsCard view={view} requests={[]} />);
		fireEvent.click(within(bankAccountSection()).getByRole("button", { name: "Request a change" }));
		fireEvent.change(screen.getByRole("textbox", { name: /Account holder/ }), {
			target: { value: "Erika Mustermann" },
		});
		fireEvent.change(screen.getByRole("textbox", { name: /IBAN/ }), {
			target: { value: ERIKA_IBAN },
		});

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Send request" }));
		});

		expect((await screen.findByRole("alert")).textContent).toContain(
			"You already have an open request for this.",
		);
	});
});

describe("OwnPersonalDetailsCard health insurance requests (#2073)", () => {
	const insured: PersonalDetailsView = {
		...view,
		healthInsurance: {
			current: {
				validFrom: "2026-01-01",
				value: { kind: "statutory", insurerName: "BARMER", betriebsnummer: "42938966" },
			},
			history: [
				{
					validFrom: "2026-01-01",
					value: { kind: "statutory", insurerName: "BARMER", betriebsnummer: "42938966" },
				},
			],
		},
	};

	function healthInsuranceRequest(
		overrides: Partial<OwnPersonalDetailsRequest> = {},
	): OwnPersonalDetailsRequest {
		return {
			...ownRequest({}),
			id: "7d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a",
			part: "health_insurance",
			proposed: {
				kind: "statutory",
				insurerName: "Techniker Krankenkasse",
				betriebsnummer: "15027365",
			},
			reason: "Switched to TK",
			...overrides,
		} as OwnPersonalDetailsRequest;
	}

	it("shows an open health insurance request with the asked insurer and withdraws it, next to a bank account request form", async () => {
		withdrawOwnPersonalDetailsRequest.mockResolvedValueOnce({
			success: true,
			data: { status: "withdrawn" },
		});
		render(<OwnPersonalDetailsCard view={insured} requests={[healthInsuranceRequest()]} />);

		const open = section("Open health insurance request");
		expect(open.textContent).toContain("Techniker Krankenkasse");
		expect(open.textContent).toContain("Your note: Switched to TK");
		expect(
			within(section("Bank account")).getByRole("button", { name: "Request a change" }),
		).toBeTruthy();

		await act(async () => {
			fireEvent.click(within(open).getByRole("button", { name: "Withdraw request" }));
		});
		expect(withdrawOwnPersonalDetailsRequest).toHaveBeenCalledWith({
			requestId: "7d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a",
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("shows both parts' open requests at once", () => {
		render(
			<OwnPersonalDetailsCard
				view={insured}
				requests={[healthInsuranceRequest(), ownRequest({})]}
			/>,
		);

		expect(section("Open health insurance request")).toBeTruthy();
		expect(section("Open bank account request")).toBeTruthy();
		for (const part of ["Bank account", "Health insurance"]) {
			expect(within(section(part)).queryByRole("button", { name: "Request a change" })).toBeNull();
		}
	});

	it("requests a private insurer from today or later with an optional note", async () => {
		requestOwnHealthInsuranceChange.mockResolvedValueOnce({
			success: true,
			data: { status: "open" },
		});
		render(<OwnPersonalDetailsCard view={insured} requests={[]} />);
		const insurance = section("Health insurance");

		fireEvent.click(within(insurance).getByRole("button", { name: "Request a change" }));
		const form = screen.getByRole("form", { name: "Request a health insurance change" });
		fireEvent.click(within(form).getByRole("radio", { name: "Private" }));
		fireEvent.change(within(form).getByRole("textbox", { name: /Insurer name/ }), {
			target: { value: "Allianz Private" },
		});
		const validFrom = within(form).getByLabelText(/Valid from/) as HTMLInputElement;
		expect(validFrom.min).toBe("2026-11-28");
		fireEvent.change(validFrom, { target: { value: "2026-11-27" } });
		expect(await within(form).findByText("A request can take effect today or later.")).toBeTruthy();
		fireEvent.change(validFrom, { target: { value: "2027-01-01" } });
		fireEvent.change(within(form).getByRole("textbox", { name: /Note/ }), {
			target: { value: "New job benefits" },
		});

		await act(async () => {
			fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
		});

		expect(requestOwnHealthInsuranceChange).toHaveBeenCalledWith({
			validFrom: "2027-01-01",
			kind: "private",
			betriebsnummer: null,
			insurerName: "Allianz Private",
			reason: "New job benefits",
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("offers no health insurance request to an External Contractor", () => {
		render(<OwnPersonalDetailsCard view={view} requests={[]} />);

		expect(screen.queryByRole("region", { name: "Health insurance" })).toBeNull();
		// The bank account and the home address.
		expect(screen.getAllByRole("button", { name: "Request a change" })).toHaveLength(2);
	});

	it("lets an employee who became an External Contractor withdraw their open request, without its values or note", async () => {
		withdrawOwnPersonalDetailsRequest.mockResolvedValueOnce({
			success: true,
			data: { status: "withdrawn" },
		});
		render(
			<OwnPersonalDetailsCard
				view={view}
				requests={[
					// As the read model hands it over while they are a contractor (#2127).
					healthInsuranceRequest({ proposed: null, reason: null }),
					ownRequest({ status: "approved" }),
				]}
			/>,
		);

		const open = section("Open health insurance request");
		expect(open.textContent).toContain("Change requested from");
		expect(open.textContent).not.toContain("Your note");
		expect(open.textContent).not.toContain("Switched to TK");
		expect(
			within(section("Health insurance")).queryByRole("button", { name: "Request a change" }),
		).toBeNull();
		expect(screen.queryByRole("form", { name: "Request a health insurance change" })).toBeNull();

		await act(async () => {
			fireEvent.click(within(open).getByRole("button", { name: "Withdraw request" }));
		});
		expect(withdrawOwnPersonalDetailsRequest).toHaveBeenCalledWith({
			requestId: "7d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a",
		});
	});

	it("names health insurance in the description only for someone who holds it", () => {
		const { rerender } = render(<OwnPersonalDetailsCard view={view} requests={[]} />);
		expect(
			screen.getByText(
				"The bank account and home address your organization has on file for you. You're told by email whenever they change.",
			),
		).toBeTruthy();

		rerender(
			<OwnPersonalDetailsCard
				view={{ ...view, healthInsurance: { current: null, history: [] } }}
				requests={[]}
			/>,
		);
		expect(
			screen.getByText(
				"The bank account, health insurance, home address and children your organization has on file for you. You're told by email whenever they change.",
			),
		).toBeTruthy();
	});

	it("shows an External Contractor no health insurance section once nothing is open", () => {
		render(
			<OwnPersonalDetailsCard
				view={view}
				requests={[
					healthInsuranceRequest({ proposed: null, status: "rejected", decisionReason: "No" }),
				]}
			/>,
		);

		expect(screen.queryByRole("region", { name: "Health insurance" })).toBeNull();
	});
});

describe("OwnPersonalDetailsCard home address (#2108)", () => {
	const BERLIN = {
		street: "Hauptstraße 12",
		additionalLine: null,
		postalCode: "10115",
		city: "Berlin",
		country: "DE",
	};
	const STRASBOURG = {
		street: "12 Rue du Dôme",
		additionalLine: null,
		postalCode: "67000",
		city: "Strasbourg",
		country: "FR",
	};
	const housed: PersonalDetailsView = {
		...view,
		homeAddress: {
			current: { validFrom: "2026-01-01", value: BERLIN },
			history: [{ validFrom: "2026-01-01", value: BERLIN }],
		},
	};

	function homeAddressRequest(
		overrides: Partial<OwnPersonalDetailsRequest> = {},
	): OwnPersonalDetailsRequest {
		return {
			...ownRequest({}),
			id: "9e8d7c6b-5a49-4382-8170-6f5e4d3c2b1a",
			part: "home_address",
			proposed: STRASBOURG,
			reason: "Moving to France",
			...overrides,
		} as OwnPersonalDetailsRequest;
	}

	it("shows the employee their address in full, an External Contractor too", () => {
		render(<OwnPersonalDetailsCard view={housed} requests={[]} />);

		const address = section("Home address");
		expect(address.textContent).toContain("Hauptstraße 12");
		expect(address.textContent).toContain("10115 Berlin");
		expect(address.textContent).toContain("Germany");
		expect(within(address).getByRole("button", { name: "Request a change" })).toBeTruthy();
	});

	it("shows an open home address request with the asked address and withdraws it", async () => {
		withdrawOwnPersonalDetailsRequest.mockResolvedValueOnce({
			success: true,
			data: { status: "withdrawn" },
		});
		render(<OwnPersonalDetailsCard view={housed} requests={[homeAddressRequest()]} />);

		const open = section("Open home address request");
		expect(open.textContent).toContain("12 Rue du Dôme");
		expect(open.textContent).toContain("67000 Strasbourg");
		expect(open.textContent).toContain("France");
		expect(open.textContent).toContain("Your note: Moving to France");
		expect(
			within(bankAccountSection()).getByRole("button", { name: "Request a change" }),
		).toBeTruthy();

		await act(async () => {
			fireEvent.click(within(open).getByRole("button", { name: "Withdraw request" }));
		});
		expect(withdrawOwnPersonalDetailsRequest).toHaveBeenCalledWith({
			requestId: "9e8d7c6b-5a49-4382-8170-6f5e4d3c2b1a",
		});
	});

	it("requests a move from today or later, the whole address at once", async () => {
		requestOwnHomeAddressChange.mockResolvedValueOnce({ success: true, data: { status: "open" } });
		render(<OwnPersonalDetailsCard view={housed} requests={[]} />);

		fireEvent.click(
			within(section("Home address")).getByRole("button", { name: "Request a change" }),
		);
		const form = screen.getByRole("form", { name: "Request a home address change" });
		fireEvent.change(within(form).getByRole("textbox", { name: /Street and house number/ }), {
			target: { value: "12 Rue du Dôme" },
		});
		fireEvent.change(within(form).getByRole("textbox", { name: /Postal code/ }), {
			target: { value: "67000" },
		});
		fireEvent.change(within(form).getByRole("textbox", { name: /City/ }), {
			target: { value: "Strasbourg" },
		});
		fireEvent.change(within(form).getByRole("combobox", { name: /Country/ }), {
			target: { value: "FR" },
		});
		const validFrom = within(form).getByLabelText(/Valid from/) as HTMLInputElement;
		expect(validFrom.min).toBe("2026-11-28");
		fireEvent.change(validFrom, { target: { value: "2026-11-27" } });
		expect(await within(form).findByText("A request can take effect today or later.")).toBeTruthy();
		fireEvent.change(validFrom, { target: { value: "2027-01-01" } });
		fireEvent.change(within(form).getByRole("textbox", { name: /Note/ }), {
			target: { value: "Moving to France" },
		});

		await act(async () => {
			fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
		});

		expect(requestOwnHomeAddressChange).toHaveBeenCalledWith({
			validFrom: "2027-01-01",
			street: "12 Rue du Dôme",
			additionalLine: "",
			postalCode: "67000",
			city: "Strasbourg",
			country: "FR",
			reason: "Moving to France",
		});
		expect(refresh).toHaveBeenCalled();
	});
});
