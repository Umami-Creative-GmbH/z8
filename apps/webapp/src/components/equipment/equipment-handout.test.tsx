// @vitest-environment jsdom
/**
 * #2174: staff build one equipment handout for one employee: defaults set once,
 * overridden per line, accessory checklists, a review, then confirm. The draft
 * is client state only; a refused handout keeps it with the failing line marked.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { EquipmentView } from "@/lib/organization/equipment/contracts";
import { DEFAULT_EQUIPMENT_LIST_QUERY } from "./equipment-list-state";
import { EmployeeEquipment, EquipmentOverview } from "./equipment-workspace";
import {
	heldAssignment,
	ids,
	quantityType,
	stubLayoutApis,
	view,
} from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	change: vi.fn(),
	assignment: vi.fn(),
	refresh: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipment: api.change,
	getEquipmentAssignment: api.assignment,
	printEquipmentHandout: vi.fn(),
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: api.refresh, replace: vi.fn(), push: vi.fn() }),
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
vi.mock("@/components/user-avatar", () => ({
	UserAvatar: () => <span aria-hidden="true" />,
}));
beforeAll(stubLayoutApis);
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const tablet = "15370000-0000-4000-8000-000000000021";
const handoutView: EquipmentView = {
	...view,
	availableQuantityTypes: [quantityType],
	availableItems: [
		{
			...view.availableItems[0],
			accessories: [
				{ name: "Charger", quantity: 1 },
				{ name: "Bag", quantity: 1 },
			],
		} as EquipmentView["availableItems"][number],
		{
			id: tablet,
			typeId: ids.laptopType,
			typeName: "Tablet",
			identifier: "T-07",
			defaultReturnRequired: true,
			revision: 5,
			accessories: [],
		},
	],
};

async function openHandout(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "More ways to record equipment" }));
	await user.click(await screen.findByRole("menuitem", { name: "New equipment handout" }));
	return within(await screen.findByRole("dialog"));
}
async function add(
	user: ReturnType<typeof userEvent.setup>,
	panel: ReturnType<typeof within>,
	search: string,
	name: string,
) {
	const field = panel.getByRole("searchbox", { name: "Search available equipment" });
	await user.clear(field);
	await user.type(field, search);
	await user.click(panel.getByRole("button", { name: `Add ${name}` }));
}
const line = (panel: ReturnType<typeof within>, name: string) =>
	within(panel.getByRole("group", { name: new RegExp(`^Line \\d+: ${name}`) }));

it("resolves the handout defaults onto each line, keeps a line's own overrides and sends ticked accessories", async () => {
	api.change.mockResolvedValue({
		success: true,
		data: {
			ok: true,
			handoutId: "handout-1",
			assignments: [
				{ lineIndex: 0, assignmentId: ids.assignment, revision: 1 },
				{ lineIndex: 1, assignmentId: "a2", revision: 1 },
				{ lineIndex: 2, assignmentId: "a3", revision: 1 },
			],
		},
	});
	api.assignment.mockResolvedValue({
		success: true,
		data: { ...handoutView, assignments: [{ ...heldAssignment, handoutId: "handout-1" }] },
	});
	const user = userEvent.setup();
	render(<EmployeeEquipment data={handoutView} employeeId={ids.alex} variant="page" />);
	const panel = await openHandout(user);

	// The employee page presets its employee.
	expect(panel.getByText("Alex Current")).toBeTruthy();
	await user.type(panel.getByLabelText(/^Handout date/), "2026-11-04");
	const defaults = within(panel.getByRole("group", { name: "Defaults for every line" }));
	await user.selectOptions(defaults.getByLabelText("Condition"), "good");
	await user.selectOptions(defaults.getByLabelText("Return"), "required");
	await user.type(defaults.getByLabelText(/^Return deadline/), "2026-12-31");

	await add(user, panel, "l-0", "L-01 · Laptop");
	// Each line shows its photo; an item can be added once, quantity equipment again.
	expect(panel.queryByRole("button", { name: "Add L-01 · Laptop" })).toBeNull();
	await add(user, panel, "shirt", "Shirt size M");
	await add(user, panel, "T-07", "T-07 · Tablet");
	expect(panel.getAllByTestId("equipment-photo-placeholder").length).toBeGreaterThanOrEqual(3);

	const laptop = line(panel, "L-01");
	// Accessories start unticked: tick only what goes out.
	await user.click(laptop.getByRole("checkbox", { name: "Charger" }));
	const shirts = line(panel, "Shirt size M");
	await user.clear(shirts.getByLabelText(/^Quantity/));
	await user.type(shirts.getByLabelText(/^Quantity/), "3");
	// Override the shirts: kept, worn.
	await user.click(shirts.getByRole("checkbox", { name: "Use handout defaults" }));
	await user.selectOptions(shirts.getByLabelText("Return"), "keep");
	await user.selectOptions(shirts.getByLabelText("Condition"), "worn");

	await user.click(panel.getByRole("button", { name: "Review handout" }));
	const review = within(panel.getByRole("list", { name: "Handout lines" }));
	expect(review.getByText(/Charger/)).toBeTruthy();
	expect(api.change).not.toHaveBeenCalled();
	await user.click(panel.getByRole("button", { name: "Confirm handout" }));

	await waitFor(() => expect(api.change).toHaveBeenCalledTimes(1));
	expect(api.change).toHaveBeenCalledWith({
		kind: "issue_handout",
		requestId: expect.any(String),
		employeeId: ids.alex,
		handoutDate: "2026-11-04",
		lines: [
			{
				kind: "individual",
				itemId: ids.laptop,
				expectedRevision: 3,
				condition: "good",
				returnRequired: true,
				explicitDeadline: "2026-12-31",
				notes: "",
				accessories: [{ name: "Charger", quantity: 1 }],
			},
			{
				kind: "quantity",
				typeId: ids.shirtType,
				expectedTypeRevision: 2,
				quantity: 3,
				condition: "worn",
				returnRequired: false,
				explicitDeadline: null,
				notes: "",
			},
			{
				kind: "individual",
				itemId: tablet,
				expectedRevision: 5,
				condition: "good",
				returnRequired: true,
				explicitDeadline: "2026-12-31",
				notes: "",
				accessories: [],
			},
		],
	});
	// Confirmed: the handout PDF is offered right away.
	expect(await screen.findByRole("button", { name: "Create PDF" })).toBeTruthy();
});

it("keeps a refused draft and marks the failing line", async () => {
	api.change.mockResolvedValue({
		success: true,
		data: { ok: false, reason: "item_unavailable", lineIndex: 1 },
	});
	const user = userEvent.setup();
	render(<EquipmentOverview data={handoutView} query={DEFAULT_EQUIPMENT_LIST_QUERY} />);
	const panel = await openHandout(user);

	// The overview has no employee preset: it must be picked.
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	expect(await panel.findByText("Select a current employee.")).toBeTruthy();
	expect(panel.getByText("Add at least one item or quantity equipment.")).toBeTruthy();
	await user.click(panel.getByLabelText(/^Current employee/));
	await user.click(await screen.findByRole("option", { name: /Alex Current/ }));
	await waitFor(() => expect(screen.queryByRole("option", { name: /Alex Current/ })).toBeNull());
	await user.type(panel.getByLabelText(/^Handout date/), "2026-11-04");
	await add(user, panel, "L-01", "L-01 · Laptop");
	await add(user, panel, "T-07", "T-07 · Tablet");
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	await user.click(panel.getByRole("button", { name: "Confirm handout" }));

	// Back in the draft: both lines are still there, the tablet is marked.
	const tabletLine = await waitFor(() => line(panel, "T-07"));
	expect(tabletLine.getByText(/no longer available/i)).toBeTruthy();
	expect(panel.getByRole("group", { name: /^Line 2: T-07/ }).getAttribute("aria-invalid")).toBe(
		"true",
	);
	expect(
		panel.getByRole("group", { name: /^Line 1: L-01/ }).getAttribute("aria-invalid"),
	).toBeNull();
	expect(api.refresh).toHaveBeenCalled();
	// Removing the failing line clears its mark and the draft can be submitted again.
	await user.click(tabletLine.getByRole("button", { name: "Remove T-07" }));
	expect(panel.queryByText(/no longer available/i)).toBeNull();
	// A refusal concerning the whole handout names no line: it is shown for the handout.
	api.change.mockResolvedValue({
		success: true,
		data: { ok: false, reason: "employee_not_current" },
	});
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	await user.click(panel.getByRole("button", { name: "Confirm handout" }));
	await waitFor(() => expect(api.change).toHaveBeenCalledTimes(2));
	expect(api.change.mock.calls[1]?.[0].lines).toHaveLength(1);
	expect(await panel.findByText(/Only a current employee can receive/)).toBeTruthy();
	expect(
		panel.getByRole("group", { name: /^Line 1: L-01/ }).getAttribute("aria-invalid"),
	).toBeNull();
	// The draft is kept for another attempt.
	expect(panel.getByRole("button", { name: "Review handout" })).toBeTruthy();
});

/** An employee page with Alex preset and a handout date entered. */
async function startHandout(data: EquipmentView) {
	const user = userEvent.setup();
	const view = render(<EmployeeEquipment data={data} employeeId={ids.alex} variant="page" />);
	const panel = await openHandout(user);
	await user.type(panel.getByLabelText(/^Handout date/), "2026-11-04");
	return { user, panel, view };
}

it("always offers matching quantity equipment, however many items match first", async () => {
	const items = Array.from({ length: 12 }, (_, index) => ({
		...handoutView.availableItems[1],
		id: `15370000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
		identifier: `SH-${String(index).padStart(2, "0")}`,
		typeName: "Shirt holder",
	})) as EquipmentView["availableItems"];
	const { user, panel } = await startHandout({ ...handoutView, availableItems: items });

	await user.type(panel.getByRole("searchbox", { name: "Search available equipment" }), "sh");

	expect(panel.getByRole("button", { name: "Add Shirt size M" })).toBeTruthy();
	// Items are capped, with a hint to narrow the search.
	expect(panel.getAllByRole("button", { name: /^Add SH-/ }).length).toBeLessThan(12);
	expect(panel.getByText(/more match/)).toBeTruthy();
	// An exact identifier comes first.
	await user.clear(panel.getByRole("searchbox", { name: "Search available equipment" }));
	await user.type(panel.getByRole("searchbox", { name: "Search available equipment" }), "SH-11");
	expect(panel.getAllByRole("button", { name: /^Add SH-/ })[0]?.getAttribute("aria-label")).toBe(
		"Add SH-11 · Shirt holder",
	);
});

it("stops adding lines at the 100 a handout can hold", async () => {
	const { user, panel } = await startHandout(handoutView);
	await user.type(panel.getByRole("searchbox", { name: "Search available equipment" }), "shirt");
	const addShirts = panel.getByRole("button", { name: "Add Shirt size M" });
	for (let line = 0; line < 100; line++) fireEvent.click(addShirts);

	expect(panel.getAllByRole("group", { name: /^Line \d+: Shirt size M/ })).toHaveLength(100);
	expect(
		(panel.getByRole("button", { name: "Add Shirt size M" }) as HTMLButtonElement).disabled,
	).toBe(true);
	expect(panel.getByText("A handout holds at most 100 lines.")).toBeTruthy();
});

it("brings a line's accessory checklist in line with the item's list after a refresh", async () => {
	api.change.mockResolvedValue({
		success: true,
		data: { ok: false, reason: "accessory_mismatch", lineIndex: 0 },
	});
	const withAccessories = (accessories: { name: string; quantity: number }[]): EquipmentView => ({
		...handoutView,
		availableItems: handoutView.availableItems.map((item) =>
			item.id === ids.laptop ? { ...item, accessories } : item,
		),
	});
	const { user, panel, view } = await startHandout(
		withAccessories([
			{ name: "Charger", quantity: 2 },
			{ name: "Bag", quantity: 1 },
		]),
	);
	await add(user, panel, "L-01", "L-01 · Laptop");
	const laptop = line(panel, "L-01");
	await user.click(laptop.getByRole("checkbox", { name: "Charger" }));
	await user.click(laptop.getByRole("checkbox", { name: "Bag" }));
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	await user.click(panel.getByRole("button", { name: "Confirm handout" }));
	await waitFor(() => expect(api.refresh).toHaveBeenCalled());

	// The refreshed read: Charger now listed once, Bag gone, a mouse added.
	view.rerender(
		<EmployeeEquipment
			data={withAccessories([
				{ name: "charger", quantity: 1 },
				{ name: "Mouse", quantity: 1 },
			])}
			employeeId={ids.alex}
			variant="page"
		/>,
	);

	const refreshed = line(panel, "L-01");
	await waitFor(() => expect(refreshed.queryByRole("checkbox", { name: "Bag" })).toBeNull());
	const charger = refreshed.getByRole("checkbox", { name: "charger" }) as HTMLInputElement;
	expect(charger.checked).toBe(true);
	expect((refreshed.getByLabelText("Count of charger") as HTMLInputElement).value).toBe("1");
	expect((refreshed.getByRole("checkbox", { name: "Mouse" }) as HTMLInputElement).checked).toBe(
		false,
	);
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	await user.click(panel.getByRole("button", { name: "Confirm handout" }));
	await waitFor(() => expect(api.change).toHaveBeenCalledTimes(2));
	expect(api.change.mock.calls[1]?.[0].lines[0].accessories).toEqual([
		{ name: "charger", quantity: 1 },
	]);
});

it("does not review a draft whose equipment is no longer available", async () => {
	const { user, panel, view } = await startHandout(handoutView);
	await add(user, panel, "L-01", "L-01 · Laptop");
	await add(user, panel, "T-07", "T-07 · Tablet");
	// Someone else issued the tablet meanwhile.
	view.rerender(
		<EmployeeEquipment
			data={{
				...handoutView,
				availableItems: handoutView.availableItems.filter((item) => item.id !== tablet),
			}}
			employeeId={ids.alex}
			variant="page"
		/>,
	);

	await user.click(panel.getByRole("button", { name: "Review handout" }));

	expect(panel.queryByRole("button", { name: "Confirm handout" })).toBeNull();
	expect(
		panel.getByText("Remove the equipment that is no longer available before reviewing."),
	).toBeTruthy();
	expect(api.change).not.toHaveBeenCalled();
});

it("adds inline new-item lines to a handout with opt-in identifier generation, provisional preview, and manual entry (#2181)", async () => {
	const tonerTypeId = "21810000-0000-4000-8000-000000000091";
	const withRegTypes: EquipmentView = {
		...handoutView,
		registrationTypes: [
			{
				id: tonerTypeId,
				name: "Toner",
				defaultReturnRequired: false,
				identifierPrefix: "TONER",
				nextIdentifierPreview: "TONER-0007",
				accessories: [{ name: "Cap", quantity: 1 }],
			},
		],
	};
	api.change.mockResolvedValue({
		success: true,
		data: {
			ok: true,
			handoutId: "handout-new",
			assignments: [
				{ lineIndex: 0, assignmentId: "a1", revision: 1 },
				{ lineIndex: 1, assignmentId: "a2", revision: 1 },
			],
		},
	});
	api.assignment.mockResolvedValue({
		success: true,
		data: { ...withRegTypes, assignments: [{ ...heldAssignment, handoutId: "handout-new" }] },
	});

	const { user, panel } = await startHandout(withRegTypes);
	// Add two inline new-item lines: first generated, second manual.
	await user.click(panel.getByRole("button", { name: "Register new item" }));
	await user.click(panel.getByRole("button", { name: "Register new item" }));

	const firstLine = within(panel.getByRole("group", { name: /^Line 1:/ }));
	await user.selectOptions(firstLine.getByLabelText(/Equipment type/), tonerTypeId);
	await user.click(
		firstLine.getByRole("switch", { name: "Generate equipment identifier" }),
	);
	expect(firstLine.queryByLabelText(/Equipment identifier/)).toBeNull();
	expect(firstLine.getByText("TONER-0007")).toBeTruthy();
	expect(firstLine.getByText(/Provisional preview only/)).toBeTruthy();
	await user.type(
		firstLine.getByLabelText("Manufacturer serial number (optional)"),
		"SN-G1",
	);
	await user.click(firstLine.getByRole("checkbox", { name: "Cap" }));

	const secondLine = within(panel.getByRole("group", { name: /^Line 2:/ }));
	await user.selectOptions(secondLine.getByLabelText(/Equipment type/), tonerTypeId);
	await user.type(secondLine.getByLabelText(/Equipment identifier/), "TONER-MANUAL");

	await user.click(panel.getByRole("button", { name: "Review handout" }));
	const reviewList = within(panel.getByRole("list", { name: "Handout lines" }));
	expect(reviewList.getByText("New Toner · Generated identifier")).toBeTruthy();
	expect(reviewList.getByText("TONER-0007")).toBeTruthy();
	expect(reviewList.getByText("TONER-MANUAL")).toBeTruthy();

	await user.click(panel.getByRole("button", { name: "Confirm handout" }));
	await waitFor(() => expect(api.change).toHaveBeenCalledTimes(1));
	expect(api.change.mock.calls[0]?.[0]).toMatchObject({
		kind: "issue_handout",
		employeeId: ids.alex,
		handoutDate: "2026-11-04",
		lines: [
			{
				kind: "new_individual",
				typeId: tonerTypeId,
				identifierMode: "generate",
				serialNumber: "SN-G1",
				condition: "good",
				returnRequired: false,
				explicitDeadline: null,
				accessories: [{ name: "Cap", quantity: 1 }],
			},
			{
				kind: "new_individual",
				typeId: tonerTypeId,
				identifier: "TONER-MANUAL",
				condition: "good",
				returnRequired: false,
				explicitDeadline: null,
			},
		],
	});
	expect(api.change.mock.calls[0]?.[0].lines[0]).not.toHaveProperty("identifier");
});

it("shows distinct provisional previews for multiple generated lines sharing a custom prefix or the EQ fallback (#2181)", async () => {
	const tonerTypeId = "21810000-0000-4000-8000-000000000091";
	const laptopTypeId = "21810000-0000-4000-8000-000000000092";
	const phoneTypeId = "21810000-0000-4000-8000-000000000093";
	const multiTypes: EquipmentView = {
		...handoutView,
		registrationTypes: [
			{
				id: tonerTypeId,
				name: "Toner",
				defaultReturnRequired: false,
				identifierPrefix: "TONER",
				nextIdentifierPreview: "TONER-0007",
				accessories: [],
			},
			{
				id: laptopTypeId,
				name: "Laptop",
				defaultReturnRequired: true,
				identifierPrefix: null,
				nextIdentifierPreview: "EQ-0003",
				accessories: [],
			},
			{
				id: phoneTypeId,
				name: "Phone",
				defaultReturnRequired: true,
				identifierPrefix: null,
				nextIdentifierPreview: "EQ-0003",
				accessories: [],
			},
		],
	};

	const { user, panel } = await startHandout(multiTypes);
	for (let i = 0; i < 4; i++) {
		await user.click(panel.getByRole("button", { name: "Register new item" }));
	}

	const line1 = within(panel.getByRole("group", { name: /^Line 1:/ }));
	await user.selectOptions(line1.getByLabelText(/Equipment type/), tonerTypeId);
	await user.click(line1.getByRole("switch", { name: "Generate equipment identifier" }));

	const line2 = within(panel.getByRole("group", { name: /^Line 2:/ }));
	await user.selectOptions(line2.getByLabelText(/Equipment type/), tonerTypeId);
	await user.click(line2.getByRole("switch", { name: "Generate equipment identifier" }));

	const line3 = within(panel.getByRole("group", { name: /^Line 3:/ }));
	await user.selectOptions(line3.getByLabelText(/Equipment type/), laptopTypeId);
	await user.click(line3.getByRole("switch", { name: "Generate equipment identifier" }));

	const line4 = within(panel.getByRole("group", { name: /^Line 4:/ }));
	await user.selectOptions(line4.getByLabelText(/Equipment type/), phoneTypeId);
	await user.click(line4.getByRole("switch", { name: "Generate equipment identifier" }));

	// Distinct provisional previews in the line editor:
	expect(line1.getByText("TONER-0007")).toBeTruthy();
	expect(line2.getByText("TONER-0008")).toBeTruthy();
	expect(line3.getByText("EQ-0003")).toBeTruthy();
	expect(line4.getByText("EQ-0004")).toBeTruthy();

	// Distinct provisional previews carry through to the confirmation review step:
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	const reviewList = within(panel.getByRole("list", { name: "Handout lines" }));
	expect(reviewList.getByText("TONER-0007")).toBeTruthy();
	expect(reviewList.getByText("TONER-0008")).toBeTruthy();
	expect(reviewList.getByText("EQ-0003")).toBeTruthy();
	expect(reviewList.getByText("EQ-0004")).toBeTruthy();
});

it("prefills usable-until date from default lifespan on inline handout registration and submits it (#2182)", async () => {
	const helmetTypeId = "21820000-0000-4000-8000-000000000030";
	api.change.mockResolvedValue({
		success: true,
		data: {
			ok: true,
			handoutId: "21820000-0000-4000-8000-000000000031",
			assignments: [{ lineIndex: 0, assignmentId: "a1", revision: 1 }],
		},
	});
	const { user, panel } = await startHandout({
		...handoutView,
		registrationTypes: [
			{
				id: helmetTypeId,
				name: "Safety Helmet",
				defaultReturnRequired: true,
				identifierPrefix: "HLM",
				nextIdentifierPreview: "HLM-0001",
				defaultLifespan: { value: 6, unit: "months" },
				accessories: [],
			},
		],
	});
	await user.click(panel.getByRole("button", { name: "Register new item" }));
	const line = within(panel.getByRole("group", { name: /^Line 1:/ }));
	await user.selectOptions(line.getByLabelText(/Equipment type/), helmetTypeId);
	expect(line.getByLabelText("Usable until (optional)")).toHaveProperty(
		"value",
		"2027-05-05",
	);
	await user.click(line.getByRole("switch", { name: "Generate equipment identifier" }));
	await user.click(panel.getByRole("button", { name: "Review handout" }));
	expect(panel.getByText(/Usable until May 5, 2027/)).toBeTruthy();
	await user.click(panel.getByRole("button", { name: "Confirm handout" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "issue_handout",
				lines: [
					expect.objectContaining({
						kind: "new_individual",
						typeId: helmetTypeId,
						identifierMode: "generate",
						usableUntilDate: "2027-05-05",
					}),
				],
			}),
		),
	);
});
