/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ChildView,
	OwnChildRequest,
	OwnPersonalDetailsRequest,
} from "@/lib/organization/personal-details/types";
import { EmployeeChildrenSection, OwnChildrenSection } from "./children-section";

const {
	addEmployeeChild,
	correctEmployeeChild,
	removeEmployeeChild,
	requestOwnChildChange,
	withdrawOwnPersonalDetailsRequest,
	refresh,
} = vi.hoisted(() => ({
	addEmployeeChild: vi.fn(),
	correctEmployeeChild: vi.fn(),
	removeEmployeeChild: vi.fn(),
	requestOwnChildChange: vi.fn(),
	withdrawOwnPersonalDetailsRequest: vi.fn(),
	refresh: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/employees/personal-details-actions", () => ({
	addEmployeeChild,
	correctEmployeeChild,
	removeEmployeeChild,
	requestOwnChildChange,
	withdrawOwnPersonalDetailsRequest,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string>) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => params?.[name] ?? `{${name}}`),
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

const EMPLOYEE_ID = "0b9f7c1e-5d0a-4f3e-9b8c-2a1d3e4f5a6b";
const LENA: ChildView = {
	id: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
	firstName: "Lena",
	lastName: "Mustermann",
	dateOfBirth: "2019-04-03",
	gender: "female",
};
const BEN: ChildView = {
	id: "8d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f5a",
	firstName: "Ben",
	lastName: null,
	dateOfBirth: "2023-08-15",
	gender: null,
};

function childRequest(
	overrides: Partial<OwnChildRequest> & { id?: string; status?: "open" | "rejected" },
): OwnPersonalDetailsRequest {
	return {
		id: "5b2c8f0e-2f3a-4d8b-9c1e-7a6b5c4d3e2f",
		status: "open",
		reason: null,
		decisionReason: null,
		selfApproved: false,
		submittedAt: "2026-11-28T10:00:00Z",
		decidedAt: null,
		part: "child",
		validFrom: null,
		action: "add",
		childId: null,
		child: null,
		proposed: { firstName: "Max", lastName: null, dateOfBirth: "2026-11-01", gender: null },
		externalContractor: false,
		...overrides,
	} as OwnPersonalDetailsRequest;
}

const textbox = (name: RegExp) => screen.getByRole("textbox", { name });

beforeEach(() => {
	vi.clearAllMocks();
});
afterEach(cleanup);

describe("EmployeeChildrenSection", () => {
	function renderSection(mayChange = true, children = [LENA, BEN]) {
		render(
			<EmployeeChildrenSection
				employeeId={EMPLOYEE_ID}
				recordedChildren={children}
				today="2026-11-28"
				mayChange={mayChange}
				busy={false}
				onChanged={refresh}
			/>,
		);
	}

	it("lists every child in full", () => {
		renderSection();
		const list = screen.getByRole("list");
		expect(list.textContent).toContain("Lena Mustermann");
		expect(list.textContent).toContain("Born Apr 3, 2019 · Female");
		expect(list.textContent).toContain("Ben");
	});

	it("adds a child with a first name and a date of birth, refusing a future one as it is entered", async () => {
		addEmployeeChild.mockResolvedValueOnce({ success: true, data: { childId: BEN.id } });
		renderSection(true, []);
		expect(screen.getByText("No children on file.")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Add child" }));
		fireEvent.change(textbox(/First name/), { target: { value: "Mia" } });
		fireEvent.change(screen.getByLabelText(/Date of birth/), { target: { value: "2026-11-29" } });
		expect(await screen.findByText("The date of birth can't be in the future.")).toBeTruthy();
		fireEvent.change(screen.getByLabelText(/Date of birth/), { target: { value: "2026-11-28" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Save child" }));
		});

		expect(addEmployeeChild).toHaveBeenCalledWith({
			employeeId: EMPLOYEE_ID,
			firstName: "Mia",
			lastName: "",
			dateOfBirth: "2026-11-28",
			gender: null,
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("corrects one child, starting from its recorded values and sending only the fields changed", async () => {
		correctEmployeeChild.mockResolvedValueOnce({ success: true, data: {} });
		renderSection();

		const lena = within(screen.getAllByRole("listitem")[0] as HTMLElement);
		fireEvent.click(lena.getByRole("button", { name: "Correct child" }));
		expect((textbox(/First name/) as HTMLInputElement).value).toBe("Lena");
		fireEvent.change(textbox(/First name/), { target: { value: "Lenna" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Save child" }));
		});

		// Only the first name: a field changed by someone else since the form opened stays theirs.
		expect(correctEmployeeChild).toHaveBeenCalledWith({
			employeeId: EMPLOYEE_ID,
			childId: LENA.id,
			firstName: "Lenna",
		});
	});

	it("removes a child only with a reason", async () => {
		removeEmployeeChild.mockResolvedValueOnce({ success: true, data: {} });
		renderSection();

		const ben = within(screen.getAllByRole("listitem")[1] as HTMLElement);
		fireEvent.click(ben.getByRole("button", { name: "Remove child" }));
		const form = screen.getByRole("form", { name: "Remove Ben" });
		await act(async () => {
			fireEvent.click(within(form).getByRole("button", { name: "Remove child" }));
		});
		expect(removeEmployeeChild).not.toHaveBeenCalled();
		expect(screen.getByText("Give a reason.")).toBeTruthy();

		fireEvent.change(within(form).getByRole("combobox", { name: /Reason/ }), {
			target: { value: "duplicate" },
		});
		await act(async () => {
			fireEvent.click(within(form).getByRole("button", { name: "Remove child" }));
		});
		expect(removeEmployeeChild).toHaveBeenCalledWith({
			employeeId: EMPLOYEE_ID,
			childId: BEN.id,
			reason: "duplicate",
		});
	});

	it("offers no change to a viewer who may only see", () => {
		renderSection(false);
		expect(screen.queryByRole("button")).toBeNull();
	});
});

describe("OwnChildrenSection", () => {
	it("requests to add a child, with an optional note, while another addition is open", async () => {
		requestOwnChildChange.mockResolvedValueOnce({ success: true, data: { status: "open" } });
		render(
			<OwnChildrenSection recordedChildren={[]} today="2026-11-28" requests={[childRequest({})]} />,
		);
		expect(
			screen.getByRole("group", { name: "Request to add a child, waiting for approval" })
				.textContent,
		).toContain("Max");

		fireEvent.click(screen.getByRole("button", { name: "Request to add a child" }));
		fireEvent.change(textbox(/First name/), { target: { value: "Moritz" } });
		fireEvent.change(screen.getByLabelText(/Date of birth/), { target: { value: "2026-11-01" } });
		fireEvent.change(textbox(/Note/), { target: { value: "Twins" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Send request" }));
		});

		expect(requestOwnChildChange).toHaveBeenCalledWith({
			action: "add",
			firstName: "Moritz",
			lastName: "",
			dateOfBirth: "2026-11-01",
			gender: null,
			reason: "Twins",
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("shows a child's open request with withdraw instead of new requests for it, and requests its sibling's removal with a reason", async () => {
		withdrawOwnPersonalDetailsRequest.mockResolvedValueOnce({
			success: true,
			data: { status: "withdrawn" },
		});
		requestOwnChildChange.mockResolvedValueOnce({ success: true, data: { status: "open" } });
		const correction = childRequest({
			id: "6c3d9a1f-3a4b-4e9c-8d2f-8b7c6d5e4f3a",
			action: "correct",
			childId: LENA.id,
			child: LENA,
			proposed: { ...LENA, firstName: "Lenna" },
		});
		render(
			<OwnChildrenSection
				recordedChildren={[LENA, BEN]}
				today="2026-11-28"
				requests={[correction]}
			/>,
		);

		const [lena, ben] = screen.getAllByRole("listitem") as HTMLElement[];
		expect(
			within(lena as HTMLElement).queryByRole("button", { name: "Request a correction" }),
		).toBeNull();
		expect(within(lena as HTMLElement).getByRole("group").textContent).toContain("Lenna");
		await act(async () => {
			fireEvent.click(
				within(lena as HTMLElement).getByRole("button", { name: "Withdraw request" }),
			);
		});
		expect(withdrawOwnPersonalDetailsRequest).toHaveBeenCalledWith({ requestId: correction.id });

		fireEvent.click(within(ben as HTMLElement).getByRole("button", { name: "Request removal" }));
		const form = screen.getByRole("form", { name: "Request to remove Ben" });
		await act(async () => {
			fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
		});
		expect(requestOwnChildChange).not.toHaveBeenCalled();
		fireEvent.change(within(form).getByRole("textbox", { name: /Reason/ }), {
			target: { value: "Recorded twice" },
		});
		await act(async () => {
			fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
		});
		expect(requestOwnChildChange).toHaveBeenCalledWith({
			action: "remove",
			childId: BEN.id,
			reason: "Recorded twice",
		});
	});

	it("requests a correction of a child with only the fields changed and an optional note", async () => {
		requestOwnChildChange.mockResolvedValueOnce({ success: true, data: { status: "open" } });
		render(<OwnChildrenSection recordedChildren={[LENA, BEN]} today="2026-11-28" requests={[]} />);

		const [lena] = screen.getAllByRole("listitem") as HTMLElement[];
		fireEvent.click(
			within(lena as HTMLElement).getByRole("button", { name: "Request a correction" }),
		);
		fireEvent.change(textbox(/First name/), { target: { value: "Lenna" } });
		fireEvent.change(screen.getByRole("combobox", { name: /Gender/ }), { target: { value: "" } });
		fireEvent.change(textbox(/Note/), { target: { value: "Typo" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Send request" }));
		});

		expect(requestOwnChildChange).toHaveBeenCalledWith({
			action: "correct",
			childId: LENA.id,
			firstName: "Lenna",
			gender: null,
			reason: "Typo",
		});
	});

	it("shows why the last child request was rejected", () => {
		render(
			<OwnChildrenSection
				recordedChildren={[LENA]}
				today="2026-11-28"
				requests={[
					childRequest({
						status: "rejected",
						decisionReason: "Send the birth certificate",
					} as never),
				]}
			/>,
		);
		expect(screen.getByText("Your request to add a child was rejected")).toBeTruthy();
		expect(screen.getByText("Send the birth certificate")).toBeTruthy();
	});

	it("shows an External Contractor no children, only an open request to withdraw without its values", () => {
		const { container } = render(
			<OwnChildrenSection recordedChildren={null} today="2026-11-28" requests={[]} />,
		);
		expect(container.textContent).toBe("");
		cleanup();

		render(
			<OwnChildrenSection
				recordedChildren={null}
				today="2026-11-28"
				requests={[childRequest({ proposed: null, externalContractor: true })]}
			/>,
		);
		expect(screen.getByText(/You're now an External Contractor/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Withdraw request" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Request to add a child" })).toBeNull();
	});
});
