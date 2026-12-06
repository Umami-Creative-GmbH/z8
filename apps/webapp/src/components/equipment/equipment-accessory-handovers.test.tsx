// @vitest-environment jsdom
/** #2170 (ADR 0016): accessory checklists on the issue and receipt forms, and owed accessories in views. */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
	EquipmentAssignmentView,
	EquipmentView,
} from "@/lib/organization/equipment/contracts";
import { DEFAULT_EQUIPMENT_LIST_QUERY } from "./equipment-list-state";
import {
	EquipmentAssignmentDetail,
	EquipmentItemDetail,
	EquipmentOverview,
} from "./equipment-workspace";
import {
	heldAssignment,
	ids,
	pickerEmployee,
	stubLayoutApis,
	view,
} from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	change: vi.fn(),
	assignment: vi.fn(async () => ({ success: false, code: "AuthorizationError" })),
	refresh: vi.fn(),
	replace: vi.fn(),
	push: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipment: api.change,
	getEquipmentAssignment: api.assignment,
	updateEquipmentItem: vi.fn(),
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: api.refresh, replace: api.replace, push: api.push }),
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
vi.mock("sonner", () => ({ toast: api.toast }));
vi.mock("@/components/user-avatar", () => ({ UserAvatar: () => <span aria-hidden="true" /> }));
beforeAll(stubLayoutApis);
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const recorded = { success: true, data: { ok: true, id: heldAssignment.id, revision: 8 } };
const withConsole: EquipmentView = {
	...view,
	availableItems: [
		{
			...view.availableItems[0],
			accessories: [
				{ name: "Controller", quantity: 2 },
				{ name: "Charger", quantity: 1 },
			],
		},
	],
};
const controller = "21700000-0000-4000-8000-0000000000a1";
const charger = "21700000-0000-4000-8000-0000000000a2";
/**
 * A legacy record: the charger came back on its own while the laptop is still held. Since
 * #2192 a standalone accessory receipt waits for the item, but the rule is forward-only, so
 * receipts recorded before it stay and the receipt checklist must still show them as done.
 */
const withAccessories: EquipmentAssignmentView = {
	...heldAssignment,
	accessories: [
		{
			id: controller,
			name: "Controller",
			issuedQuantity: 2,
			quantity: 2,
			receivedQuantity: 0,
			lostQuantity: 0,
			waivedQuantity: 0,
			outstandingQuantity: 2,
			receivableQuantity: 2,
		},
		{
			id: charger,
			name: "Charger",
			issuedQuantity: 1,
			quantity: 1,
			receivedQuantity: 1,
			lostQuantity: 0,
			waivedQuantity: 0,
			outstandingQuantity: 0,
			receivableQuantity: 0,
		},
	],
};
/** The laptop came back without one controller, which the holder still owes. */
const owingOnly: EquipmentAssignmentView = {
	...withAccessories,
	held: false,
	canReceive: false,
	outstandingQuantity: 0,
	receivableQuantity: 0,
	physicallyReceivedQuantity: 1,
	canReceiveAccessories: true,
	accessories: [
		{
			...withAccessories.accessories[0],
			receivedQuantity: 1,
			outstandingQuantity: 1,
			receivableQuantity: 1,
		},
		withAccessories.accessories[1],
	],
};

function overview(data: EquipmentView) {
	return render(<EquipmentOverview data={data} query={DEFAULT_EQUIPMENT_LIST_QUERY} />);
}
async function openRowAction(user: ReturnType<typeof userEvent.setup>, action: string) {
	await user.click(screen.getByRole("button", { name: "Actions for L-02" }));
	await user.click(await screen.findByRole("menuitem", { name: action }));
	return within(await screen.findByRole("dialog"));
}

describe("Accessory checklist at issue", () => {
	it("offers the chosen item's accessories unticked and sends only what is ticked, capped by the list", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		overview(withConsole);
		await user.click(screen.getAllByRole("button", { name: "Issue equipment" })[0]);
		const panel = within(await screen.findByRole("dialog"));
		expect(panel.queryByRole("group", { name: "Accessories handed out" })).toBeNull();
		await user.selectOptions(panel.getByLabelText(/^Equipment item/), ids.laptop);
		const checklist = within(panel.getByRole("group", { name: "Accessories handed out" }));
		const tick = (name: string) => checklist.getByRole("checkbox", { name });
		expect((tick("Controller") as HTMLInputElement).checked).toBe(false);
		expect((tick("Charger") as HTMLInputElement).checked).toBe(false);
		expect(checklist.getByText("of 2 listed")).toBeTruthy();

		await user.click(panel.getByLabelText(/^Current employee/));
		await user.click(await screen.findByRole("option", { name: /Alex Current/ }));
		await waitFor(() => expect(screen.queryByRole("option", { name: /Alex Current/ })).toBeNull());
		await user.type(panel.getByLabelText(/^Actual handover date/), "2026-11-04");
		await user.click(tick("Controller"));
		const count = checklist.getByRole("textbox", { name: "Count of Controller" });
		await user.clear(count);
		await user.type(count, "3");
		await user.click(panel.getByRole("button", { name: "Record issuance" }));
		expect(
			await checklist.findByText("Enter a whole number from 1 to 2 for Controller."),
		).toBeTruthy();
		expect(api.change).not.toHaveBeenCalled();

		await user.clear(count);
		await user.type(count, "1");
		await user.click(panel.getByRole("button", { name: "Record issuance" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "issue_individual",
			itemId: ids.laptop,
			accessories: [{ name: "Controller", quantity: 1 }],
		});
	});

	it("sends no accessories when none are ticked", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		overview(withConsole);
		await user.click(screen.getAllByRole("button", { name: "Issue equipment" })[0]);
		const panel = within(await screen.findByRole("dialog"));
		await user.selectOptions(panel.getByLabelText(/^Equipment item/), ids.laptop);
		await user.click(panel.getByLabelText(/^Current employee/));
		await user.click(await screen.findByRole("option", { name: /Alex Current/ }));
		await waitFor(() => expect(screen.queryByRole("option", { name: /Alex Current/ })).toBeNull());
		await user.type(panel.getByLabelText(/^Actual handover date/), "2026-11-04");
		await user.click(panel.getByRole("button", { name: "Record issuance" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).not.toHaveProperty("accessories");
	});
});

describe("Accessory checklist at receipt", () => {
	it("lists every accessory with its counts and records the ticked ones with the item", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		overview({ ...view, assignments: [withAccessories] });
		const panel = await openRowAction(user, "Record receipt");
		const checklist = within(panel.getByRole("group", { name: "Accessories received" }));
		expect(checklist.getAllByRole("checkbox")).toHaveLength(2);
		// The charger is already back: shown with its counts, but nothing left to tick.
		expect(
			(checklist.getByRole("checkbox", { name: "Charger" }) as HTMLInputElement).disabled,
		).toBe(true);
		const lines = checklist.getAllByRole("listitem");
		expect(lines[0].textContent).toContain("2 handed out");
		expect(lines[0].textContent).toContain("0 received");
		expect(lines[0].textContent).toContain("2 owed");
		expect(lines[1].textContent).toContain("1 handed out");
		expect(lines[1].textContent).toContain("1 received");
		expect(lines[1].textContent).not.toContain("owed");
		expect(lines[1].textContent).toContain("all received");
		expect(lines[0].textContent).not.toContain("all received");
		expect(
			(checklist.getByRole("checkbox", { name: "Controller" }) as HTMLInputElement).checked,
		).toBe(false);
		// The help speaks only about accessories still to come back, not the charger already returned.
		expect(
			panel.getByText(
				/accessory still to come back that you leave unticked stays owed by Alex Current/,
			),
		).toBeTruthy();
		await user.type(panel.getByLabelText(/^Actual handover date/), "2026-11-04");
		await user.click(checklist.getByRole("checkbox", { name: "Controller" }));
		const count = checklist.getByRole("textbox", { name: "Count of Controller" });
		await user.clear(count);
		await user.type(count, "1");
		await user.click(panel.getByRole("button", { name: "Record receipt" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "receive_individual",
			assignmentId: heldAssignment.id,
			accessories: [{ accessoryId: controller, quantity: 1 }],
		});
	});

	it("receives owed accessories on their own after the item is back", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		overview({ ...view, assignments: [owingOnly] });
		expect(screen.getByText("1 accessory owed")).toBeTruthy();
		const panel = await openRowAction(user, "Receive accessories");
		await user.type(panel.getByLabelText(/^Actual handover date/), "2026-11-04");
		await user.click(panel.getByRole("button", { name: "Record accessory receipt" }));
		expect(await panel.findByText("Tick at least one accessory that came back.")).toBeTruthy();
		await user.click(panel.getByRole("checkbox", { name: "Controller" }));
		await user.click(panel.getByRole("button", { name: "Record accessory receipt" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "receive_accessories",
			assignmentId: heldAssignment.id,
			expectedRevision: heldAssignment.revision,
			actualDate: "2026-11-04",
			accessories: [{ accessoryId: controller, quantity: 1 }],
		});
	});

	it("words an issued-to-keep receipt without anything owed", async () => {
		const user = userEvent.setup();
		const kept = (line: EquipmentAssignmentView["accessories"][number]) => ({
			...line,
			outstandingQuantity: 0,
			receivableQuantity: line.issuedQuantity - line.receivedQuantity,
		});
		render(
			<EquipmentAssignmentDetail
				data={{
					...view,
					assignments: [
						{
							...withAccessories,
							returnRequired: false,
							outstanding: false,
							overdue: false,
							explicitDeadline: null,
							effectiveDeadline: null,
							accessories: withAccessories.accessories.map(kept),
						},
					],
				}}
				back="/equipment"
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Record receipt" }));
		const panel = within(await screen.findByRole("dialog"));
		expect(panel.queryByText(/owed/)).toBeNull();
		expect(panel.queryByText(/outstanding/)).toBeNull();
		expect(panel.getByText(/Issued to keep/)).toBeTruthy();
		const checklist = within(panel.getByRole("group", { name: "Accessories received" }));
		expect(checklist.getAllByRole("listitem")[0].textContent).toContain("2 kept");
		expect(checklist.getAllByRole("listitem")[1].textContent).toContain("all received");
		expect(
			panel.getByText(
				/accessory still to come back that you leave unticked stays with Alex Current/,
			),
		).toBeTruthy();
	});
});

describe("Accessory checklist when registering during issue", () => {
	it("restores the chosen type's accessories and return terms when returning to registration", async () => {
		const user = userEvent.setup();
		const consoleType = "21700000-0000-4000-8000-0000000000c1";
		overview({
			...withConsole,
			availableItems: [
				{ ...withConsole.availableItems[0], accessories: [{ name: "Charger", quantity: 1 }] },
			],
			registrationTypes: [
				{
					id: consoleType,
					name: "Console",
					defaultReturnRequired: true,
					identifierPrefix: null,
					nextIdentifierPreview: "EQ-0001",
					accessories: [{ name: "Controller", quantity: 2 }],
				},
			],
		});
		await user.click(screen.getAllByRole("button", { name: "Issue equipment" })[0]);
		const panel = within(await screen.findByRole("dialog"));
		const choice = panel.getByLabelText(/^Equipment item/);
		const checklist = () => within(panel.getByRole("group", { name: "Accessories handed out" }));
		await user.selectOptions(choice, "new");
		await user.selectOptions(panel.getByLabelText(/^Equipment type/), consoleType);
		expect(checklist().getByRole("checkbox", { name: "Controller" })).toBeTruthy();
		const returnRequired = () =>
			(panel.getByLabelText("Return required") as HTMLInputElement).checked;
		expect(returnRequired()).toBe(true);
		// The laptop is issued to keep by default.
		await user.selectOptions(choice, ids.laptop);
		expect(checklist().getByRole("checkbox", { name: "Charger" })).toBeTruthy();
		expect(returnRequired()).toBe(false);
		await user.selectOptions(choice, "new");
		expect(returnRequired()).toBe(true);
		expect((panel.getByLabelText(/^Equipment type/) as HTMLSelectElement).value).toBe(consoleType);
		expect(checklist().getByRole("checkbox", { name: "Controller" })).toBeTruthy();
		expect(checklist().queryByRole("checkbox", { name: "Charger" })).toBeNull();
	});
});

describe("Owed accessories on the assignment page", () => {
	it("shows what was handed out, received and is still owed", () => {
		render(
			<EquipmentAssignmentDetail
				data={{
					...view,
					employees: [...view.employees, pickerEmployee(ids.jamie, "Jamie New", false)],
					assignments: [owingOnly],
				}}
				back="/equipment"
			/>,
		);
		const section = within(screen.getByRole("region", { name: "Accessories handed out" }));
		const [controllerLine, chargerLine] = section.getAllByRole("listitem");
		expect(controllerLine.textContent).toContain("2 handed out");
		expect(controllerLine.textContent).toContain("1 received");
		expect(controllerLine.textContent).toContain("1 owed");
		expect(chargerLine.textContent).not.toContain("owed");
		expect(screen.getByRole("button", { name: "Receive accessories" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Record receipt" })).toBeNull();
	});

	it("offers only Record receipt while the item is still held, whose checklist covers accessories (#2192)", () => {
		render(
			<EquipmentAssignmentDetail
				data={{ ...view, assignments: [{ ...withAccessories, canReceiveAccessories: false }] }}
				back="/equipment"
			/>,
		);
		expect(screen.getByRole("button", { name: "Record receipt" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Receive accessories" })).toBeNull();
	});
});

describe("Accessory status and the item page", () => {
	it("labels a returned item with an overdue accessory as overdue, not received", () => {
		render(
			<EquipmentAssignmentDetail
				data={{ ...view, assignments: [{ ...owingOnly, overdue: true }] }}
				back="/equipment"
			/>,
		);
		expect(screen.getAllByText("Overdue").length).toBeGreaterThan(0);
		expect(screen.queryByText("Physically received")).toBeNull();
	});

	it("lists each earlier assignment's accessories with their counts, also once all are back", () => {
		const earlier = (
			id: string,
			holderName: string,
			accessories: EquipmentAssignmentView["accessories"],
		) => ({
			...owingOnly,
			id,
			holderName,
			itemId: ids.laptop,
			identifier: "L-01",
			outstanding: accessories.some((line) => line.outstandingQuantity > 0),
			overdue: false,
			canReceiveAccessories: false,
			accessories,
		});
		render(
			<EquipmentItemDetail
				item={{
					id: ids.laptop,
					typeId: ids.laptopType,
					typeName: "Laptop",
					identifier: "L-01",
					serialNumber: null,
					accessories: [],
					status: "available",
					inCustody: false,
					archived: false,
					typeArchived: false,
					typeFixed: true,
					revision: 4,
					canClear: false,
					canMarkUnavailable: false,
					canRetire: false,
					history: [],
				}}
				data={{
					...view,
					assignments: [
						earlier("21700000-0000-4000-8000-0000000000e1", "Robin Former", owingOnly.accessories),
						earlier("21700000-0000-4000-8000-0000000000e2", "Sam Earlier", [
							{ ...withAccessories.accessories[1] },
						]),
					],
				}}
			/>,
		);
		const region = within(screen.getByRole("region", { name: "Earlier assignments" }));
		const robin = within(region.getByRole("list", { name: "Accessories with Robin Former" }));
		expect(robin.getAllByRole("listitem")[0].textContent).toContain("Controller");
		expect(robin.getAllByRole("listitem")[0].textContent).toContain("1 owed");
		const sam = within(region.getByRole("list", { name: "Accessories with Sam Earlier" }));
		expect(sam.getByRole("listitem").textContent).toContain("Charger");
		expect(sam.getByRole("listitem").textContent).toContain("1 received");
	});
});
