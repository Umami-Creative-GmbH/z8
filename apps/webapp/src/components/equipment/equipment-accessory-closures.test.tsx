// @vitest-environment jsdom
/**
 * #2171 (ADR 0016): closing owed accessories as lost or return waived, recovering them,
 * correcting accessory counts, and the accessory history on the assignment page.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { EquipmentAssignmentView } from "@/lib/organization/equipment/contracts";
import { historyEntries } from "./equipment-history-entries";
import { EquipmentAssignmentDetail } from "./equipment-workspace";
import { heldAssignment, stubLayoutApis, view } from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	change: vi.fn(),
	refresh: vi.fn(),
	replace: vi.fn(),
	push: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({ changeEquipment: api.change }));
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
const controller = "21710000-0000-4000-8000-0000000000a1";
const charger = "21710000-0000-4000-8000-0000000000a2";
const receiptId = "21710000-0000-4000-8000-0000000000b1";
const chargerLoss = "21710000-0000-4000-8000-0000000000c1";
/** The console came back with one controller: a controller and the charger stay owed. */
const owing: EquipmentAssignmentView = {
	...heldAssignment,
	held: false,
	canReceive: false,
	outstanding: true,
	outstandingQuantity: 0,
	receivableQuantity: 0,
	physicallyReceivedQuantity: 1,
	canCloseException: true,
	canReceiveAccessories: true,
	canCorrect: true,
	canCorrectReceipt: true,
	receipts: [
		{
			...heldAssignment.issue,
			id: receiptId,
			actualDate: "2026-11-03",
			recordedAt: "2026-11-03T09:00:00Z",
		},
	],
	accessories: [
		{
			id: controller,
			name: "Controller",
			issuedQuantity: 2,
			quantity: 2,
			receivedQuantity: 1,
			lostQuantity: 0,
			waivedQuantity: 0,
			outstandingQuantity: 1,
			receivableQuantity: 1,
		},
		{
			id: charger,
			name: "Charger",
			issuedQuantity: 1,
			quantity: 1,
			receivedQuantity: 0,
			lostQuantity: 0,
			waivedQuantity: 0,
			outstandingQuantity: 1,
			receivableQuantity: 1,
		},
	],
	accessoryReceipts: [
		{
			id: "21710000-0000-4000-8000-0000000000d1",
			accessoryId: controller,
			name: "Controller",
			quantity: 1,
			handoverId: receiptId,
			exceptionId: null,
			actualDate: "2026-11-03",
			condition: "good",
			notes: null,
			actorId: "owner",
			actorName: "Sam Owner",
			recordedAt: "2026-11-03T09:00:00Z",
		},
	],
};
/** The charger was then lost, and can be recovered. */
const chargerLost: EquipmentAssignmentView = {
	...owing,
	accessories: [
		owing.accessories[0],
		{ ...owing.accessories[1], lostQuantity: 1, outstandingQuantity: 0, receivableQuantity: 0 },
	],
	accessoryExceptions: [
		{
			id: chargerLoss,
			accessoryId: charger,
			name: "Charger",
			kind: "lost",
			quantity: 1,
			receivedQuantity: 0,
			receivableQuantity: 1,
			reason: "Lost on a business trip",
			actorId: "admin",
			actorName: "Sam Admin",
			recordedAt: "2026-11-04T09:00:00Z",
			canReceive: true,
		},
	],
};

function detail(assignment: EquipmentAssignmentView) {
	return render(
		<EquipmentAssignmentDetail
			data={{ ...view, canAdminister: true, assignments: [assignment] }}
			back="/equipment"
		/>,
	);
}

describe("Closing owed accessories", () => {
	it("closes only the ticked owed accessories when the item itself is settled", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		detail(owing);
		await user.click(screen.getByRole("button", { name: "Close return" }));
		const panel = within(await screen.findByRole("dialog"));
		// The item is back: only accessories can be closed.
		expect(panel.queryByRole("checkbox", { name: /Close the item/ })).toBeNull();
		const checklist = within(panel.getByRole("group", { name: "Owed accessories to close" }));
		expect(checklist.getAllByRole("listitem")[0].textContent).toContain("1 owed");
		await user.type(panel.getByLabelText(/^Reason/), "Not worth chasing");
		await user.click(panel.getByRole("button", { name: "Record closure" }));
		expect(
			await panel.findByText("Tick the item or at least one owed accessory to close."),
		).toBeTruthy();
		expect(api.change).not.toHaveBeenCalled();

		await user.click(checklist.getByRole("checkbox", { name: "Charger" }));
		await user.selectOptions(panel.getByRole("combobox", { name: "Outcome" }), "waived");
		await user.click(panel.getByRole("button", { name: "Record closure" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		const payload = api.change.mock.calls[0][0];
		expect(payload).toMatchObject({
			kind: "close_return",
			outcome: "waived",
			reason: "Not worth chasing",
			accessories: [{ accessoryId: charger, quantity: 1 }],
		});
		expect(payload).not.toHaveProperty("quantity");
	});

	it("closes the item with its owed accessories while it is still held", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		detail({
			...heldAssignment,
			canCloseException: true,
			accessories: owing.accessories.map((line) => ({
				...line,
				receivedQuantity: 0,
				outstandingQuantity: line.quantity,
				receivableQuantity: line.quantity,
			})),
		});
		await user.click(screen.getByRole("button", { name: "Close return" }));
		const panel = within(await screen.findByRole("dialog"));
		expect(
			(panel.getByRole("checkbox", { name: /Close the item/ }) as HTMLInputElement).checked,
		).toBe(true);
		const checklist = within(panel.getByRole("group", { name: "Owed accessories to close" }));
		await user.click(checklist.getByRole("checkbox", { name: "Controller" }));
		await user.type(panel.getByLabelText(/^Reason/), "Bag stolen");
		await user.click(panel.getByRole("button", { name: "Record closure" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			quantity: 1,
			accessories: [{ accessoryId: controller, quantity: 2 }],
		});
	});
});

describe("Accessory history", () => {
	it("merges accessory receipts and decisions into the handover history", () => {
		const later = {
			...owing.accessoryReceipts[0],
			id: "21710000-0000-4000-8000-0000000000d2",
			accessoryId: charger,
			name: "Charger",
			handoverId: null,
			exceptionId: chargerLoss,
			actualDate: "2026-11-05",
			recordedAt: "2026-11-05T09:00:00Z",
		};
		const entries = historyEntries(
			{ ...chargerLost, overdue: false, accessoryReceipts: [...owing.accessoryReceipts, later] },
			"Europe/Berlin",
		);
		expect(entries.map((entry) => [entry.kind, entry.date])).toEqual([
			["accessory_receipt", "2026-11-05"],
			["exception", "2026-11-04"],
			["receipt", "2026-11-03"],
			["issue", heldAssignment.issue.actualDate],
		]);
		// An accessory's decision is an exception entry that names its accessory (#2194).
		expect(entries[1]).toMatchObject({
			accessory: { id: charger, name: "Charger" },
			exception: { reason: "Lost on a business trip" },
		});
		// Accessories received with the item belong to its receipt.
		expect(entries[2]).toMatchObject({ accessories: [{ name: "Controller", quantity: 1 }] });
		expect(entries[0]).toMatchObject({
			receipt: { name: "Charger" },
			exception: { reason: "Lost on a business trip" },
		});
	});

	it("shows an accessory loss with its actor and records its recovery", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		detail(chargerLost);
		const history = within(
			screen
				.getByRole("heading", { name: "Handover history" })
				.closest("[data-slot=card]") as HTMLElement,
		);
		expect(history.getByText("Charger lost · Quantity: 1")).toBeTruthy();
		expect(history.getByText("Lost on a business trip")).toBeTruthy();
		expect(history.getAllByText(/Sam Admin/).length).toBeGreaterThan(0);
		expect(history.getByText(/Accessories received: Controller × 1/)).toBeTruthy();

		await user.click(history.getByRole("button", { name: "Record recovery" }));
		const panel = within(await screen.findByRole("dialog"));
		expect(panel.getByText(/Charger/)).toBeTruthy();
		await user.type(panel.getByLabelText(/^Actual handover date/), "2026-11-05");
		await user.click(panel.getByRole("button", { name: "Confirm recovery" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		const payload = api.change.mock.calls[0][0];
		expect(payload).toMatchObject({
			kind: "receive_exception",
			actualDate: "2026-11-05",
			accessories: [{ exceptionId: chargerLoss, quantity: 1 }],
		});
		expect(payload).not.toHaveProperty("exceptionId");
	});

	it("names accessory counts in correction history and shows corrected counts", async () => {
		const user = userEvent.setup();
		detail({
			...owing,
			accessories: [
				{ ...owing.accessories[0], quantity: 1, outstandingQuantity: 0 },
				owing.accessories[1],
			],
			corrections: [
				{
					id: "c",
					handoverId: owing.issue.id,
					exceptionId: null,
					expectedRevision: 3,
					reason: "Only one controller was in the box",
					before: { quantity: 1, accessories: { [controller]: { name: "Controller", quantity: 2 } } },
					after: { quantity: 1, accessories: { [controller]: { name: "Controller", quantity: 1 } } },
					actorId: "owner",
					actorName: "Sam Owner",
					recordedAt: "2026-11-12T12:00:00Z",
				},
			],
		});
		expect(screen.getByText("1 handed out (2 recorded at handout)")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: /Original records and amendments/ }));
		expect(
			await screen.findByRole("rowheader", { name: "Controller (accessory count)" }),
		).toBeTruthy();
	});
});

describe("Correcting accessory counts", () => {
	async function correct(user: ReturnType<typeof userEvent.setup>, target: string) {
		await user.click(screen.getByRole("button", { name: "Correct a record" }));
		await user.click(await screen.findByRole("menuitem", { name: target }));
		return within(await screen.findByRole("dialog"));
	}

	it("sends only the accessory counts changed on the issue", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		detail(owing);
		const panel = await correct(user, "Correct issuance");
		const counts = within(panel.getByRole("group", { name: "Accessories handed out" }));
		const count = counts.getByRole("textbox", { name: "Controller" });
		expect((count as HTMLInputElement).value).toBe("2");
		await user.clear(count);
		await user.type(count, "1");
		await user.type(panel.getByLabelText(/^Amendment reason/), "One controller only");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "correct_issue",
			accessories: [{ accessoryId: controller, quantity: 1 }],
		});
	});

	it("starts a receipt correction from the accessories received with it", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		detail(owing);
		const panel = await correct(user, "Correct receipt 1");
		const counts = within(panel.getByRole("group", { name: "Accessories received" }));
		expect(
			(counts.getByRole("textbox", { name: "Controller" }) as HTMLInputElement).value,
		).toBe("1");
		const chargerCount = counts.getByRole("textbox", { name: "Charger" });
		expect((chargerCount as HTMLInputElement).value).toBe("0");
		await user.clear(chargerCount);
		await user.type(chargerCount, "x");
		await user.type(panel.getByLabelText(/^Amendment reason/), "Charger was in the bag");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		expect(await panel.findByText("Enter a whole number from 0 to 1 for Charger.")).toBeTruthy();
		await user.clear(chargerCount);
		await user.type(chargerCount, "1");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		const payload = api.change.mock.calls[0][0];
		expect(payload).toMatchObject({
			kind: "correct_receipt",
			handoverId: receiptId,
			accessories: [{ accessoryId: charger, quantity: 1 }],
		});
	});
});

describe("Correcting accessories received on their own", () => {
	const laterId = "21710000-0000-4000-8000-0000000000d3";
	/** One controller came back by post on 4 November, after the console. */
	const later: EquipmentAssignmentView = {
		...owing,
		accessories: [
			{
				...owing.accessories[0],
				receivedQuantity: 2,
				outstandingQuantity: 0,
				receivableQuantity: 0,
			},
			owing.accessories[1],
		],
		accessoryReceipts: [
			...owing.accessoryReceipts,
			{
				id: laterId,
				accessoryId: controller,
				name: "Controller",
				quantity: 1,
				handoverId: null,
				exceptionId: null,
				actualDate: "2026-11-04",
				condition: "worn",
				notes: "Came by post",
				actorId: "owner",
				actorName: "Sam Owner",
				recordedAt: "2026-11-04T09:00:00Z",
			},
		],
		corrections: [
			{
				id: "c2",
				handoverId: null,
				exceptionId: null,
				accessoryReceiptId: laterId,
				expectedRevision: 5,
				reason: "Wrong day",
				before: { accessories: { [controller]: { name: "Controller", quantity: 1 } }, actualDate: "2026-11-03" },
				after: { accessories: { [controller]: { name: "Controller", quantity: 1 } }, actualDate: "2026-11-04" },
				actorId: "owner",
				actorName: "Sam Owner",
				recordedAt: "2026-11-04T12:00:00Z",
			},
		],
	};

	it("marks it amended in the history and corrects it with a reason", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		detail(later);
		const history = within(
			screen
				.getByRole("heading", { name: "Handover history" })
				.closest("[data-slot=card]") as HTMLElement,
		);
		expect(history.getByText("Controller × 1 · Worn")).toBeTruthy();
		expect(history.getAllByText("Amended").length).toBeGreaterThan(0);

		await user.click(screen.getByRole("button", { name: "Correct a record" }));
		await user.click(await screen.findByRole("menuitem", { name: "Correct accessory receipt 1" }));
		const panel = within(await screen.findByRole("dialog"));
		const quantity = panel.getByLabelText(/^Quantity/) as HTMLInputElement;
		expect(quantity.value).toBe("1");
		// One owed controller at most: what this receipt holds plus what is still owed.
		await user.clear(quantity);
		await user.type(quantity, "2");
		await user.type(panel.getByLabelText(/^Amendment reason/), "Only one came back");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		expect(await panel.findByText("Enter a whole number from 0 to 1 for Controller.")).toBeTruthy();
		await user.clear(quantity);
		await user.type(quantity, "0");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "correct_accessory_receipt",
			accessoryReceiptId: laterId,
			quantity: 0,
			actualDate: "2026-11-04",
			condition: "worn",
			notes: "Came by post",
			reason: "Only one came back",
		});
	});
});

describe("Review follow-ups (#2171)", () => {
	it("offers no item toggle when no accessory is owed", async () => {
		const user = userEvent.setup();
		detail({
			...heldAssignment,
			canCloseException: true,
			accessories: owing.accessories.map((line) => ({
				...line,
				receivedQuantity: line.quantity,
				outstandingQuantity: 0,
				receivableQuantity: 0,
			})),
		});
		await user.click(screen.getByRole("button", { name: "Close return" }));
		const panel = within(await screen.findByRole("dialog"));
		expect(panel.queryByRole("checkbox", { name: /Close the item/ })).toBeNull();
		expect(panel.queryByRole("group", { name: "Owed accessories to close" })).toBeNull();
	});

	it("corrects the accessories recovered with an item within their decision", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		const recoveryId = "21710000-0000-4000-8000-0000000000b2";
		const itemLoss = "21710000-0000-4000-8000-0000000000c2";
		detail({
			...chargerLost,
			exceptions: [
				{
					id: itemLoss,
					kind: "lost",
					quantity: 1,
					receivedQuantity: 1,
					receivableQuantity: 0,
					reason: "Left on the train",
					actorId: "admin",
					actorName: "Sam Admin",
					recordedAt: "2026-11-04T09:00:00Z",
					canReceive: false,
				},
			],
			receipts: [
				{ ...owing.receipts[0], id: recoveryId, exceptionId: itemLoss, actualDate: "2026-11-05" },
			],
			accessoryExceptions: [
				{ ...chargerLost.accessoryExceptions[0], receivedQuantity: 1, receivableQuantity: 0, canReceive: false },
			],
			accessoryReceipts: [
				{
					...owing.accessoryReceipts[0],
					id: "21710000-0000-4000-8000-0000000000d4",
					accessoryId: charger,
					name: "Charger",
					handoverId: recoveryId,
					exceptionId: chargerLoss,
					actualDate: "2026-11-05",
				},
			],
		});
		await user.click(screen.getByRole("button", { name: "Correct a record" }));
		await user.click(await screen.findByRole("menuitem", { name: "Correct receipt 1" }));
		const panel = within(await screen.findByRole("dialog"));
		const counts = within(panel.getByRole("group", { name: "Accessories received" }));
		// Only the recovered charger, named after and bounded by its decision.
		expect(counts.queryByRole("textbox", { name: "Controller" })).toBeNull();
		const chargerCount = counts.getByRole("textbox", {
			name: /^Charger \(recovered after loss, .+: Lost on a business trip\)$/,
		});
		expect((chargerCount as HTMLInputElement).value).toBe("1");
		await user.clear(chargerCount);
		await user.type(chargerCount, "2");
		await user.type(panel.getByLabelText(/^Amendment reason/), "Charger was not in the bag");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		expect(
			await panel.findByText(/^Enter a whole number from 0 to 1 for Charger \(recovered after loss/),
		).toBeTruthy();
		await user.clear(chargerCount);
		await user.type(chargerCount, "0");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "correct_receipt",
			handoverId: recoveryId,
			accessories: [{ accessoryId: charger, exceptionId: chargerLoss, quantity: 0 }],
		});
	});
});

describe("Removed accessory receipts in correction history", () => {
	it("still names who originally recorded a receipt a correction brought to zero", async () => {
		const user = userEvent.setup();
		detail({
			...owing,
			corrections: [
				{
					id: "c3",
					handoverId: null,
					exceptionId: null,
					accessoryReceiptId: "21710000-0000-4000-8000-0000000000d9",
					expectedRevision: 6,
					reason: "Another console's controller",
					before: {
						accessories: {
							[controller]: {
								name: "Controller",
								quantity: 1,
								recordedBy: "Robin Receiver",
								recordedAt: "2026-11-04T09:00:00Z",
							},
						},
					},
					after: { accessories: { [controller]: { name: "Controller", quantity: 0 } } },
					actorId: "owner",
					actorName: "Sam Owner",
					recordedAt: "2026-11-05T09:00:00Z",
				},
			],
		});
		await user.click(screen.getByRole("button", { name: /Original records and amendments/ }));
		const row = (
			await screen.findByRole("rowheader", { name: "Controller: originally recorded by" })
		).closest("tr") as HTMLElement;
		expect(within(row).getByText("Robin Receiver")).toBeTruthy();
		expect(screen.getByRole("rowheader", { name: "Controller: originally entered at" })).toBeTruthy();
	});
});

describe("Two recoveries of one accessory line (#2171 re-review)", () => {
	it("shows one count per recovery, named after its decision, and sends the decision", async () => {
		api.change.mockResolvedValue(recorded);
		const user = userEvent.setup();
		const recoveryId = "21710000-0000-4000-8000-0000000000b3";
		const itemLoss = "21710000-0000-4000-8000-0000000000c3";
		const controllerLoss = "21710000-0000-4000-8000-0000000000c4";
		const controllerWaiver = "21710000-0000-4000-8000-0000000000c5";
		const decision = {
			accessoryId: controller,
			name: "Controller",
			quantity: 1,
			receivedQuantity: 1,
			receivableQuantity: 0,
			actorId: "admin",
			actorName: "Sam Admin",
			recordedAt: "2026-11-04T09:00:00Z",
			canReceive: false,
		};
		const recovered = {
			...owing.accessoryReceipts[0],
			accessoryId: controller,
			name: "Controller",
			handoverId: recoveryId,
			actualDate: "2026-11-05",
		};
		detail({
			...owing,
			exceptions: [
				{
					id: itemLoss,
					kind: "lost",
					quantity: 1,
					receivedQuantity: 1,
					receivableQuantity: 0,
					reason: "Bag stolen",
					actorId: "admin",
					actorName: "Sam Admin",
					recordedAt: "2026-11-04T09:00:00Z",
					canReceive: false,
				},
			],
			receipts: [
				{ ...owing.receipts[0], id: recoveryId, exceptionId: itemLoss, actualDate: "2026-11-05" },
			],
			accessoryExceptions: [
				{ ...decision, id: controllerLoss, kind: "lost", reason: "Bag stolen" },
				{ ...decision, id: controllerWaiver, kind: "waived", reason: "Spare" },
			],
			accessoryReceipts: [
				{ ...recovered, id: "21710000-0000-4000-8000-0000000000d5", exceptionId: controllerLoss },
				{ ...recovered, id: "21710000-0000-4000-8000-0000000000d6", exceptionId: controllerWaiver },
			],
		});
		await user.click(screen.getByRole("button", { name: "Correct a record" }));
		await user.click(await screen.findByRole("menuitem", { name: "Correct receipt 1" }));
		const panel = within(await screen.findByRole("dialog"));
		const counts = within(panel.getByRole("group", { name: "Accessories received" }));
		expect(counts.getAllByRole("textbox")).toHaveLength(2);
		const waived = counts.getByRole("textbox", { name: /^Controller \(recovered after waiver, .+: Spare\)$/ });
		expect(
			counts.getByRole("textbox", { name: /^Controller \(recovered after loss, .+: Bag stolen\)$/ }),
		).toBeTruthy();
		await user.clear(waived);
		await user.type(waived, "0");
		await user.type(panel.getByLabelText(/^Amendment reason/), "The spare was not in the bag");
		await user.click(panel.getByRole("button", { name: "Save amendment" }));
		await waitFor(() => expect(api.change).toHaveBeenCalled());
		expect(api.change.mock.calls[0][0]).toMatchObject({
			kind: "correct_receipt",
			accessories: [{ accessoryId: controller, exceptionId: controllerWaiver, quantity: 0 }],
		});
	});
});

describe("Two losses of one accessory line (#2171 re-review 2)", () => {
	it("tells the recoveries apart by decision date and reason", async () => {
		const user = userEvent.setup();
		const recoveryId = "21710000-0000-4000-8000-0000000000b4";
		const itemLoss = "21710000-0000-4000-8000-0000000000c6";
		const first = "21710000-0000-4000-8000-0000000000c7";
		const second = "21710000-0000-4000-8000-0000000000c8";
		const decision = {
			accessoryId: controller,
			name: "Controller",
			kind: "lost" as const,
			quantity: 1,
			receivedQuantity: 1,
			receivableQuantity: 0,
			actorId: "admin",
			actorName: "Sam Admin",
			canReceive: false,
		};
		const recovered = {
			...owing.accessoryReceipts[0],
			accessoryId: controller,
			name: "Controller",
			handoverId: recoveryId,
			actualDate: "2026-11-05",
		};
		detail({
			...owing,
			exceptions: [
				{
					id: itemLoss,
					kind: "lost",
					quantity: 1,
					receivedQuantity: 1,
					receivableQuantity: 0,
					reason: "Bag stolen",
					actorId: "admin",
					actorName: "Sam Admin",
					recordedAt: "2026-11-03T09:00:00Z",
					canReceive: false,
				},
			],
			receipts: [
				{ ...owing.receipts[0], id: recoveryId, exceptionId: itemLoss, actualDate: "2026-11-05" },
			],
			accessoryExceptions: [
				{ ...decision, id: first, reason: "Left at the client", recordedAt: "2026-11-03T09:00:00Z" },
				{ ...decision, id: second, reason: "Fell out of the bag", recordedAt: "2026-11-04T09:00:00Z" },
			],
			accessoryReceipts: [
				{ ...recovered, id: "21710000-0000-4000-8000-0000000000d7", exceptionId: first },
				{ ...recovered, id: "21710000-0000-4000-8000-0000000000d8", exceptionId: second },
			],
		});
		await user.click(screen.getByRole("button", { name: "Correct a record" }));
		await user.click(await screen.findByRole("menuitem", { name: "Correct receipt 1" }));
		const panel = within(await screen.findByRole("dialog"));
		const names = within(panel.getByRole("group", { name: "Accessories received" }))
			.getAllByRole("textbox")
			.map((input) => input.getAttribute("id"))
			.map((id) => panel.getByText((_, element) => element?.getAttribute("for") === id).textContent);
		expect(new Set(names).size).toBe(2);
		expect(names[0]).toMatch(/Nov 3, 2026: Left at the client/);
		expect(names[1]).toMatch(/Nov 4, 2026: Fell out of the bag/);
	});
});