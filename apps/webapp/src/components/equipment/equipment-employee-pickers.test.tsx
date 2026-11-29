// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { EquipmentView } from "@/lib/organization/equipment/contracts";
import { DEFAULT_EQUIPMENT_LIST_QUERY } from "./equipment-list-state";
import { EmployeeEquipment, EquipmentOverview } from "./equipment-workspace";
import { heldAssignment, ids, stubLayoutApis, view } from "./testing/equipment-view.test-fixture";

vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipment: vi.fn(),
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
	Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("./testing/equipment-view.test-fixture");
	return {
		useTranslate: () => ({ t: translate }),
		useTolgee: () => ({ getLanguage: () => "en" }),
	};
});
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The avatar shows the uploaded image, else the one generated from the user id.
vi.mock("@/components/user-avatar", () => ({
	UserAvatar: ({ image, seed }: { image?: string | null; seed: string }) => (
		<span data-testid="avatar" data-image={image ?? ""} data-seed={seed} />
	),
}));
beforeAll(stubLayoutApis);
afterEach(cleanup);

/** Alex has an uploaded avatar; Sam has none and works in another team. */
const pickerView: EquipmentView = {
	...view,
	employees: [
		...view.employees,
		{
			id: ids.jamie,
			userId: "user-sam",
			name: "Sam Field",
			image: null,
			position: "Warehouse lead",
			role: "manager",
			team: { id: "team-logistics", name: "Logistics" },
			former: false,
		},
	],
};

function avatarOf(option: HTMLElement) {
	const avatar = within(option).getByTestId("avatar");
	return { image: avatar.dataset.image, seed: avatar.dataset.seed };
}

async function openIssuancePicker(user: ReturnType<typeof userEvent.setup>) {
	render(<EquipmentOverview data={pickerView} query={DEFAULT_EQUIPMENT_LIST_QUERY} />);
	await user.click(screen.getAllByRole("button", { name: "Issue equipment" })[0]);
	const panel = within(await screen.findByRole("dialog"));
	await user.click(panel.getByLabelText(/^Current employee/));
}

describe("Equipment employee pickers (#2102)", () => {
	it("shows each employee's own avatar, position and role in the issuance picker", async () => {
		const user = userEvent.setup();
		await openIssuancePicker(user);
		const alex = await screen.findByRole("option", { name: /Alex Current/ });
		expect(avatarOf(alex)).toEqual({
			image: "https://img.example.test/alex.png",
			seed: "user-alex",
		});
		expect(alex.textContent).toContain("Field technician");
		const sam = screen.getByRole("option", { name: /Sam Field/ });
		expect(avatarOf(sam)).toEqual({ image: "", seed: "user-sam" });
		expect(sam.textContent).toContain("Manager");
	});

	it("searches the issuance picker by position and team", async () => {
		const user = userEvent.setup();
		await openIssuancePicker(user);
		const search = await screen.findByPlaceholderText(/Search/i);
		await user.type(search, "warehouse");
		expect(screen.getByRole("option", { name: /Sam Field/ })).toBeTruthy();
		expect(screen.queryByRole("option", { name: /Alex Current/ })).toBeNull();
		await user.clear(search);
		await user.type(search, "operations");
		expect(screen.getByRole("option", { name: /Alex Current/ })).toBeTruthy();
		expect(screen.queryByRole("option", { name: /Sam Field/ })).toBeNull();
	});

	it("shows avatars and searches by team in the transfer target picker, still without the holder", async () => {
		const user = userEvent.setup();
		render(
			<EquipmentOverview
				data={{
					...pickerView,
					assignments: [
						{
							...heldAssignment,
							transfer: {
								expectedIssuanceRevision: 4,
								defaultReturnRequired: false,
							},
						},
					],
				}}
				query={DEFAULT_EQUIPMENT_LIST_QUERY}
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Actions for L-02" }));
		await user.click(await screen.findByRole("menuitem", { name: "Transfer" }));
		const issuance = within(
			within(await screen.findByRole("dialog")).getByRole("group", {
				name: "New issuance",
			}),
		);
		await user.click(issuance.getByLabelText(/^Current employee/));
		const sam = await screen.findByRole("option", { name: /Sam Field/ });
		expect(avatarOf(sam)).toEqual({ image: "", seed: "user-sam" });
		expect(screen.queryByRole("option", { name: /Alex Current/ })).toBeNull();
		await user.type(screen.getByPlaceholderText(/^Search by name/), "logistics");
		expect(screen.getByRole("option", { name: /Sam Field/ })).toBeTruthy();
	});

	it("shows avatars and searches by position in the holder filter, keeping former holders", async () => {
		const user = userEvent.setup();
		// The filter bar appears once there is an assignment to filter.
		render(
			<EquipmentOverview
				data={{ ...pickerView, assignments: [heldAssignment] }}
				query={DEFAULT_EQUIPMENT_LIST_QUERY}
			/>,
		);
		await user.click(screen.getByRole("combobox", { name: "Holder" }));
		const alex = await screen.findByRole("option", { name: /Alex Current/ });
		expect(avatarOf(alex)).toEqual({
			image: "https://img.example.test/alex.png",
			seed: "user-alex",
		});
		expect(avatarOf(screen.getByRole("option", { name: /Robin Former/ })).seed).toBe("user-robin");
		await user.type(screen.getByPlaceholderText("Search holders…"), "technician");
		expect(screen.getByRole("option", { name: /Alex Current/ })).toBeTruthy();
		expect(screen.queryByRole("option", { name: /Robin Former/ })).toBeNull();
	});

	it("offers covered former employees with their avatars when recording an existing holding", async () => {
		const user = userEvent.setup();
		render(<EmployeeEquipment data={pickerView} employeeId={ids.robin} variant="page" />);
		await user.click(screen.getByRole("button", { name: "Record existing holding" }));
		const panel = within(await screen.findByRole("dialog"));
		// Opened from Robin's page, the holder is fixed to them.
		const holder = panel.getByLabelText(/^Current or former employee/);
		expect(within(holder).getByTestId("avatar").dataset.seed).toBe("user-robin");
	});
});
