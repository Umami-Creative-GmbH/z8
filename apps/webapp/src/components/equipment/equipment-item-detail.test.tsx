// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
	EquipmentAssignmentView,
	EquipmentReadinessItemView,
	EquipmentView,
} from "@/lib/organization/equipment/contracts";
import { EquipmentItemDetail } from "./equipment-workspace";
import {
	heldAssignment,
	ids,
	issue,
	stubLayoutApis,
	view,
} from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	change: vi.fn(),
	update: vi.fn(),
	print: vi.fn(),
	refresh: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipment: api.change,
	updateEquipmentItem: api.update,
	printEquipmentHandout: api.print,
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

/** L-01 in stock, ready to issue. */
const item: EquipmentReadinessItemView = {
	id: ids.laptop,
	typeId: ids.laptopType,
	typeName: "Laptop",
	identifier: "L-01",
	serialNumber: "C02XK1",
	accessories: [{ name: "Charger", quantity: 1 }],
	status: "available",
	inCustody: false,
	archived: false,
	typeArchived: false,
	typeFixed: false,
	revision: 3,
	canClear: false,
	canMarkUnavailable: true,
	canRetire: true,
	history: [],
};
const held: EquipmentAssignmentView = {
	...heldAssignment,
	identifier: "L-01",
	itemId: ids.laptop,
};
const earlier: EquipmentAssignmentView = {
	...heldAssignment,
	id: "15370000-0000-4000-8000-000000000031",
	identifier: "L-01",
	itemId: ids.laptop,
	employeeId: ids.robin,
	holderName: "Robin Former",
	former: true,
	held: false,
	outstanding: false,
	overdue: false,
	canReceive: false,
	physicallyReceivedQuantity: 1,
	outstandingQuantity: 0,
	receivableQuantity: 0,
	issue: { ...issue, actualDate: "2026-10-01" },
	receipt: { ...issue, id: "receipt", actualDate: "2026-10-20" },
	receipts: [{ ...issue, id: "receipt", actualDate: "2026-10-20" }],
};

function page(
	current: Partial<EquipmentReadinessItemView> = {},
	data: Partial<EquipmentView> = {},
	slots: {
		photos?: React.ReactNode;
		labelAction?: React.ReactNode;
		typeOptions?: { id: string; name: string }[];
	} = {},
) {
	const shown = { ...item, ...current };
	return render(
		<EquipmentItemDetail
			item={shown}
			data={{ ...view, readinessItems: [shown], ...data }}
			{...slots}
		/>,
	);
}

describe("Item page (#2103)", () => {
	it("puts the facts and actions before the photos, so many photos never push them down", () => {
		page({}, { availableItems: view.availableItems }, { photos: <p>Photo gallery</p> });
		const follows = (earlier: Element, later: Element) =>
			Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
		const facts = screen.getByRole("region", { name: "Item details" });
		const edit = screen.getByRole("button", { name: "Edit details" });
		const photos = screen.getByText("Photo gallery");
		const accessories = screen.getByRole("region", { name: "Accessories" });

		expect(follows(facts, edit)).toBe(true);
		expect(follows(edit, photos)).toBe(true);
		expect(follows(photos, accessories)).toBe(true);
	});

	it("heads the page with the item and states its facts", () => {
		page({}, { availableItems: view.availableItems });
		expect(screen.getByRole("heading", { level: 1, name: "L-01" })).toBeTruthy();
		const facts = within(screen.getByRole("region", { name: "Item details" }));
		expect(facts.getByText("C02XK1")).toBeTruthy();
		expect(facts.getByText("Laptop")).toBeTruthy();
		expect(facts.getAllByText("Available").length).toBeGreaterThan(0);
		expect(facts.getByText("In stock")).toBeTruthy();
		expect(facts.getByText("Active")).toBeTruthy();
		expect(screen.getByRole("link", { name: "Back to equipment" }).getAttribute("href")).toBe(
			"/equipment",
		);
	});

	it("offers issue for an available item, preselecting it", async () => {
		const user = userEvent.setup();
		page({}, { availableItems: view.availableItems });
		expect(screen.queryByRole("button", { name: "Record receipt" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Issue equipment" }));
		const dialog = within(await screen.findByRole("dialog"));
		expect(
			(dialog.getByRole("combobox", { name: "Equipment item" }) as HTMLSelectElement).value,
		).toBe(ids.laptop);
	});

	it("names the current holder with a link to their assignment and offers receipt", async () => {
		const user = userEvent.setup();
		page({ inCustody: true }, { availableItems: [], assignments: [held, earlier] });
		const holder = within(screen.getByRole("region", { name: "Current holder" }));
		const link = holder.getByRole("link", { name: "Open assignment" });
		const href = new URL(link.getAttribute("href") ?? "", "https://z8.test");
		expect(href.pathname).toBe(`/equipment/assignments/${held.id}`);
		expect(href.searchParams.get("back")).toBe(`/equipment/items/${ids.laptop}`);
		expect(holder.getByText("Alex Current")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Issue equipment" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Record receipt" }));
		expect(await screen.findByRole("dialog")).toBeTruthy();
	});

	it("offers recovery of a lost item and receipt after a waiver, opening the exception's receipt panel", async () => {
		const user = userEvent.setup();
		const exception = {
			id: "15400000-0000-4000-8000-000000000097",
			kind: "lost" as const,
			quantity: 1,
			receivedQuantity: 0,
			receivableQuantity: 1,
			reason: "Left on the train",
			actorId: "owner",
			actorName: "Pat Owner",
			recordedAt: "2026-11-04T12:00:00Z",
			canReceive: true,
		};
		const lost: EquipmentAssignmentView = {
			...held,
			canReceive: false,
			outstanding: false,
			overdue: false,
			outstandingQuantity: 0,
			receivableQuantity: 0,
			lostQuantity: 1,
			exceptions: [exception],
		};
		page({ inCustody: true, status: "lost" }, { availableItems: [], assignments: [lost] });
		expect(screen.queryByRole("button", { name: "Record receipt" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Record recovery" }));
		const panel = within(await screen.findByRole("dialog"));
		expect(panel.getByRole("button", { name: "Confirm recovery" })).toBeTruthy();
		cleanup();

		page(
			{ inCustody: true },
			{
				availableItems: [],
				assignments: [
					{
						...lost,
						lostQuantity: 0,
						waivedQuantity: 1,
						exceptions: [{ ...exception, kind: "waived" }],
					},
				],
			},
		);
		expect(screen.queryByRole("button", { name: "Record recovery" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Record waived receipt" }));
		expect(
			within(await screen.findByRole("dialog")).getByRole("heading", {
				name: "Receive waived equipment",
			}),
		).toBeTruthy();
	});

	it("offers no exception receipt to a reader who cannot manage equipment", () => {
		page(
			{ inCustody: true },
			{
				canManage: false,
				availableItems: [],
				assignments: [
					{
						...held,
						canReceive: false,
						exceptions: [
							{
								id: "15400000-0000-4000-8000-000000000097",
								kind: "lost",
								quantity: 1,
								receivedQuantity: 0,
								receivableQuantity: 1,
								reason: "Left on the train",
								actorId: "owner",
								actorName: "Pat Owner",
								recordedAt: "2026-11-04T12:00:00Z",
								canReceive: true,
							},
						],
					},
				],
			},
		);
		expect(screen.queryByRole("button", { name: "Record recovery" })).toBeNull();
	});

	it("lists retained earlier assignments, each opening its page", () => {
		page({ inCustody: true }, { availableItems: [], assignments: [held, earlier] });
		const history = within(screen.getByRole("region", { name: "Earlier assignments" }));
		expect(history.getByText("Robin Former")).toBeTruthy();
		expect(history.queryByText("Alex Current")).toBeNull();
		expect(
			new URL(
				history.getByRole("link", { name: /Robin Former/ }).getAttribute("href") ?? "",
				"https://z8.test",
			).pathname,
		).toBe(`/equipment/assignments/${earlier.id}`);
	});

	it("prints the handout of an earlier assignment from the item page", async () => {
		const user = userEvent.setup();
		const handoutId = "21680000-0000-4000-8000-000000000031";
		api.print.mockResolvedValue({ success: false, code: "AuthorizationError" });
		page(
			{ inCustody: true },
			{
				availableItems: [],
				assignments: [
					held,
					{ ...earlier, handoutId, handoutLanguage: "de" },
					{
						...earlier,
						id: "15370000-0000-4000-8000-000000000032",
						holderName: "No Handout",
						handoutId: null,
					},
				],
			},
		);
		const history = within(screen.getByRole("region", { name: "Earlier assignments" }));
		expect(history.queryByRole("button", { name: "Print handout PDF for No Handout" })).toBeNull();

		await user.click(history.getByRole("button", { name: "Print handout PDF for Robin Former" }));
		const panel = within(await screen.findByRole("dialog", { name: "Print handout PDF" }));
		expect(panel.getByRole("radio", { name: "Deutsch" }).getAttribute("aria-checked")).toBe("true");
		await user.click(panel.getByRole("button", { name: "Create PDF" }));
		expect(api.print).toHaveBeenCalledWith({ handoutId, language: "de" });
	});

	it("orders earlier assignments newest first by date, not by assignment ID", () => {
		const ended = (
			id: string,
			holderName: string,
			issued: string,
			received: string | null,
			recordedAt = "2026-11-02T12:00:00Z",
		): EquipmentAssignmentView => ({
			...earlier,
			id,
			holderName,
			issue: { ...issue, actualDate: issued, recordedAt },
			receipt: received
				? { ...issue, id: `receipt-${id}`, actualDate: received, recordedAt }
				: null,
		});
		// Assignment IDs sort the opposite way to the dates.
		const newest = ended(
			"15370000-0000-4000-8000-000000000001",
			"Newest",
			"2026-09-01",
			"2026-10-20",
		);
		const sameDayLater = ended(
			"15370000-0000-4000-8000-000000000002",
			"Same day, recorded later",
			"2026-07-01",
			"2026-08-15",
			"2026-08-15T16:00:00Z",
		);
		const sameDayEarlier = ended(
			"15370000-0000-4000-8000-000000000003",
			"Same day, recorded earlier",
			"2026-07-01",
			"2026-08-15",
			"2026-08-15T09:00:00Z",
		);
		const unreceived = ended(
			"15370000-0000-4000-8000-000000000004",
			"Issue date only",
			"2026-08-01",
			null,
		);
		const oldest = ended(
			"15370000-0000-4000-8000-000000000005",
			"Oldest",
			"2026-01-05",
			"2026-02-10",
		);
		page(
			{ inCustody: false },
			{
				availableItems: [],
				assignments: [newest, sameDayLater, sameDayEarlier, unreceived, oldest],
			},
		);
		const history = within(screen.getByRole("region", { name: "Earlier assignments" }));
		const names = [
			"Newest",
			"Same day, recorded later",
			"Same day, recorded earlier",
			"Issue date only",
			"Oldest",
		];
		expect(
			history
				.getAllByRole("link")
				.map((link) => names.find((name) => link.textContent?.startsWith(name))),
		).toEqual(names);
	});

	it("says when cleanup removed personal history, in the existing wording", () => {
		page({ inCustody: true, personalHistoryCleaned: true }, { availableItems: [] });
		expect(screen.getAllByText(/Expired personal history was removed\./).length).toBeGreaterThan(0);
		expect(
			within(screen.getByRole("region", { name: "Current holder" })).getByText(
				"The holder's personal history was removed.",
			),
		).toBeTruthy();
	});

	it("confirms availability decisions through the existing command", async () => {
		const user = userEvent.setup();
		api.change.mockResolvedValue({
			success: true,
			data: { ok: true, id: ids.laptop, revision: 4 },
		});
		page();
		expect(screen.queryByRole("button", { name: "Clear for issue" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Mark unavailable" }));
		await user.click(await screen.findByRole("button", { name: "Confirm unavailable" }));
		expect(api.change).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "mark_item_unavailable",
				itemId: ids.laptop,
				expectedRevision: 3,
			}),
		);
		expect(api.refresh).toHaveBeenCalled();
	});

	it("keeps a retired, archived item reachable with no actions left", () => {
		page(
			{
				status: "retired",
				archived: true,
				canClear: false,
				canMarkUnavailable: false,
				canRetire: false,
			},
			{ availableItems: [] },
		);
		expect(screen.getByRole("heading", { level: 1, name: "L-01" })).toBeTruthy();
		for (const name of [
			"Issue equipment",
			"Record receipt",
			"Clear for issue",
			"Mark unavailable",
			"Retire item",
		])
			expect(screen.queryByRole("button", { name })).toBeNull();
		const facts = within(screen.getByRole("region", { name: "Item details" }));
		expect(facts.getAllByText("Retired").length).toBeGreaterThan(0);
		expect(facts.getAllByText("Archived").length).toBeGreaterThan(0);
	});

	it("leaves a place for photos and the label", () => {
		page(
			{},
			{},
			{
				photos: <p>Photos go here</p>,
				labelAction: <button type="button">Print label</button>,
			},
		);
		expect(screen.getByText("Photos go here")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Print label" })).toBeTruthy();
	});
});

describe("Item correction (#2167)", () => {
	it("edits the item's details from its page and refreshes it", async () => {
		const user = userEvent.setup();
		api.update.mockResolvedValue({ success: true, data: { ok: true, id: ids.laptop, revision: 4 } });
		page({}, {}, { typeOptions: [{ id: ids.laptopType, name: "Laptop" }] });

		await user.click(screen.getByRole("button", { name: "Edit details" }));
		const panel = await screen.findByRole("dialog", { name: "Edit item details" });
		expect(within(panel).getByLabelText("Equipment identifier")).toHaveProperty("value", "L-01");
		await user.click(within(panel).getByRole("button", { name: "Save details" }));

		expect(api.update).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "update_item", itemId: ids.laptop, expectedRevision: 3 }),
		);
		expect(api.refresh).toHaveBeenCalled();
	});

	it("offers no edit for an archived item", () => {
		page({ archived: true, canMarkUnavailable: false, canRetire: false });
		expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();
	});
});

describe("Item accessories (#2169)", () => {
	it("shows the item's accessory list and edits it from the item page", async () => {
		const user = userEvent.setup();
		api.update.mockResolvedValue({
			success: true,
			data: { ok: true, id: ids.laptop, revision: 4 },
		});
		page();
		const accessories = within(screen.getByRole("region", { name: "Accessories" }));
		expect(accessories.getByText("Charger × 1")).toBeTruthy();

		await user.click(accessories.getByRole("button", { name: "Edit accessories" }));
		const panel = await screen.findByRole("dialog", { name: "Edit accessories" });
		expect(within(panel).getByLabelText("Name of accessory 1")).toHaveProperty("value", "Charger");
		await user.click(within(panel).getByRole("button", { name: "Save accessories" }));
		expect(api.update).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "set_item_accessories",
				itemId: ids.laptop,
				expectedRevision: 3,
				accessories: [{ name: "Charger", quantity: 1 }],
			}),
		);
		expect(api.refresh).toHaveBeenCalled();
	});

	it("shows an active item's list read-only while its type is archived", () => {
		page({ typeArchived: true });
		const accessories = within(screen.getByRole("region", { name: "Accessories" }));
		expect(accessories.getByText("Charger × 1")).toBeTruthy();
		expect(accessories.queryByRole("button", { name: "Edit accessories" })).toBeNull();
		expect(
			accessories.getByText("This item's type is archived, so its accessories can no longer change."),
		).toBeTruthy();
	});

	it("shows an archived item's list read-only", () => {
		page({ archived: true, canMarkUnavailable: false, canRetire: false });
		const accessories = within(screen.getByRole("region", { name: "Accessories" }));
		expect(accessories.getByText("Charger × 1")).toBeTruthy();
		expect(accessories.queryByRole("button", { name: "Edit accessories" })).toBeNull();
	});

	it("displays usable-until date read-only and flags past usable-until items (#2182)", () => {
		page(
			{ usableUntilDate: "2026-11-01", pastUsableUntil: true },
			{ availableItems: [] },
		);
		const facts = within(screen.getByRole("region", { name: "Item details" }));
		expect(facts.getByText("Usable until")).toBeTruthy();
		expect(facts.getByText("Nov 1, 2026")).toBeTruthy();
		expect(screen.getByText("Past usable-until date")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Issue equipment" })).toBeNull();
	});
});
