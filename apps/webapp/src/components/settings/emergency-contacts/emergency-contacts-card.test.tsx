/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmergencyContactsView } from "@/lib/organization/emergency-contacts/types";
import { EmergencyContactsCard } from "./emergency-contacts-card";

const { saveEmployeeEmergencyContacts, refresh } = vi.hoisted(() => ({
	saveEmployeeEmergencyContacts: vi.fn(),
	refresh: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/employees/emergency-contacts-actions", () => ({
	saveEmployeeEmergencyContacts,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

const EMPLOYEE_ID = "0b9f7c1e-5d0a-4f3e-9b8c-2a1d3e4f5a6b";

function viewOf(viewer: EmergencyContactsView["viewer"]): EmergencyContactsView {
	return {
		employeeId: EMPLOYEE_ID,
		viewer,
		emergencyContacts: [
			{
				id: "c1",
				name: "Erika Mustermann",
				relationship: "partner",
				phoneNumber: "+49 171 2345678",
			},
		],
		privatePhoneNumber: "030 1234567",
	};
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("EmergencyContactsCard", () => {
	it("shows a manager or team lead the contacts and private phone number, with no way to change them", () => {
		render(<EmergencyContactsCard view={viewOf({ own: false, mayChange: false })} />);

		expect(screen.getByText("Erika Mustermann")).toBeTruthy();
		expect(screen.getByText("partner")).toBeTruthy();
		expect(screen.getByRole("link", { name: "+49 171 2345678" }).getAttribute("href")).toBe(
			"tel:+491712345678",
		);
		expect(screen.getByText("030 1234567")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
	});

	it("lets the employee add a second contact and save, then refreshes", async () => {
		saveEmployeeEmergencyContacts.mockResolvedValue({ success: true, data: undefined });
		render(<EmergencyContactsCard view={viewOf({ own: true, mayChange: true })} />);

		fireEvent.click(screen.getByRole("button", { name: "Change" }));
		fireEvent.click(screen.getByRole("button", { name: "Add emergency contact" }));
		expect(screen.queryByRole("button", { name: "Add emergency contact" })).toBeNull();
		expect(
			screen.getByText("Two emergency contacts is the most that can be recorded."),
		).toBeTruthy();

		const names = screen.getAllByRole("textbox", { name: /Name/ });
		const relationships = screen.getAllByRole("textbox", { name: /Relationship/ });
		const phones = screen.getAllByRole("textbox", { name: /Phone number/ });
		fireEvent.change(names[1]!, { target: { value: "Max Mustermann" } });
		fireEvent.change(relationships[1]!, { target: { value: "father" } });
		fireEvent.change(phones[1]!, { target: { value: "0171 9876543" } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Save emergency contacts" }));
		});

		expect(saveEmployeeEmergencyContacts).toHaveBeenCalledWith({
			employeeId: EMPLOYEE_ID,
			emergencyContacts: [
				{ name: "Erika Mustermann", relationship: "partner", phoneNumber: "+49 171 2345678" },
				{ name: "Max Mustermann", relationship: "father", phoneNumber: "0171 9876543" },
			],
			privatePhoneNumber: "030 1234567",
		});
		expect(refresh).toHaveBeenCalled();
	});

	it("words a phone number with other characters next to its field, as typed", async () => {
		render(<EmergencyContactsCard view={viewOf({ own: false, mayChange: true })} />);
		fireEvent.click(screen.getByRole("button", { name: "Change" }));

		fireEvent.change(screen.getByRole("textbox", { name: /Phone number/ }), {
			target: { value: "0171 CALL ME" },
		});

		expect(
			await screen.findByText("Use only digits, spaces, +, -, / and parentheses."),
		).toBeTruthy();
	});

	it("shows the server's refusal", async () => {
		saveEmployeeEmergencyContacts.mockResolvedValue({
			success: false,
			error: "At most two emergency contacts",
			code: "ValidationError",
			refusal: "too_many_contacts",
		});
		render(<EmergencyContactsCard view={viewOf({ own: false, mayChange: true })} />);
		fireEvent.click(screen.getByRole("button", { name: "Change" }));
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Save emergency contacts" }));
		});

		expect(screen.getByRole("alert").textContent).toBe(
			"An employee can have at most two emergency contacts.",
		);
	});
});
