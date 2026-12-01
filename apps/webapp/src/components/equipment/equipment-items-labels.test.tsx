// @vitest-environment jsdom
/**
 * #2105: on /equipment → Items, staff select several items and print their
 * labels together.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { EquipmentReadinessItemView } from "@/lib/organization/equipment/contracts";
import { EquipmentReadiness } from "./equipment-readiness";
import { stubLayoutApis } from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	print: vi.fn(),
	change: vi.fn(),
	push: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipment: api.change,
	printEquipmentLabels: api.print,
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: api.push }),
	Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("./testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("sonner", () => ({ toast: api.toast }));
beforeAll(stubLayoutApis);
beforeEach(() => {
	Object.assign(URL, { createObjectURL: vi.fn(() => "blob:labels"), revokeObjectURL: vi.fn() });
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const item = (n: number, identifier: string, status: EquipmentReadinessItemView["status"]) =>
	({
		id: `21050000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
		typeId: "21050000-0000-4000-8000-000000000200",
		typeName: "Laptop",
		identifier,
		serialNumber: null,
		status,
		inCustody: false,
		archived: false,
		typeFixed: false,
		accessories: [],
		typeArchived: false,
		revision: 1,
		canClear: false,
		canMarkUnavailable: true,
		canRetire: true,
		history: [],
	}) satisfies EquipmentReadinessItemView;
const items = [
	item(1, "LAP-01", "available"),
	item(2, "LAP-02", "available"),
	item(3, "LAP-03", "retired"),
];

function itemsTab(view: "all" | "available" = "all") {
	return render(
		<EquipmentReadiness
			items={items}
			today="2026-11-29"
			timezone="Europe/Berlin"
			view={view}
			onViewChange={vi.fn()}
		/>,
	);
}

it("prints the labels of the selected items together, without opening them", async () => {
	api.print.mockResolvedValue({
		success: true,
		data: { filename: "equipment-labels.pdf", pdf: "" },
	});
	const user = userEvent.setup();
	itemsTab();

	expect(screen.getByRole("button", { name: "Print labels (0)" })).toHaveProperty("disabled", true);
	await user.click(screen.getByRole("checkbox", { name: "Select LAP-03" }));
	await user.click(screen.getByRole("checkbox", { name: "Select LAP-01" }));
	expect(api.push).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: "Print labels (2)" }));
	const panel = screen.getByRole("dialog", { name: "Print equipment labels" });
	expect(within(panel).getByText("2 labels")).toBeTruthy();
	await user.click(within(panel).getByRole("button", { name: "Create PDF" }));

	// In the order the list shows them.
	expect(api.print).toHaveBeenCalledWith({
		itemIds: [items[0]?.id, items[2]?.id],
		layout: "sheet",
		startPosition: 1,
	});
});

it("selects every shown item at once and clears the selection again", async () => {
	const user = userEvent.setup();
	itemsTab("available");

	await user.click(screen.getByRole("checkbox", { name: "Select all shown items" }));
	expect(screen.getByRole("button", { name: "Print labels (2)" })).toHaveProperty(
		"disabled",
		false,
	);
	await user.click(screen.getByRole("checkbox", { name: "Select all shown items" }));
	expect(screen.getByRole("button", { name: "Print labels (0)" })).toHaveProperty("disabled", true);
});

it("prints only shown items: a view change drops selected items it hides", async () => {
	api.print.mockResolvedValue({
		success: true,
		data: { filename: "equipment-labels.pdf", pdf: "" },
	});
	const user = userEvent.setup();
	const tab = itemsTab("all");
	await user.click(screen.getByRole("checkbox", { name: "Select LAP-03" }));
	await user.click(screen.getByRole("checkbox", { name: "Select LAP-01" }));

	const show = (view: "all" | "available") =>
		tab.rerender(
			<EquipmentReadiness
				items={items}
				today="2026-11-29"
				timezone="Europe/Berlin"
				view={view}
				onViewChange={vi.fn()}
			/>,
		);
	// The retired LAP-03 leaves the view and the selection.
	show("available");
	expect(screen.getByRole("button", { name: "Print label" })).toBeTruthy();
	await user.click(screen.getByRole("checkbox", { name: "Select all shown items" }));
	await user.click(screen.getByRole("button", { name: "Print labels (2)" }));
	await user.click(
		within(screen.getByRole("dialog", { name: "Print equipment labels" })).getByRole("button", {
			name: "Create PDF",
		}),
	);
	expect(api.print).toHaveBeenCalledWith({
		itemIds: [items[0]?.id, items[1]?.id],
		layout: "sheet",
		startPosition: 1,
	});

	// Showing it again does not bring the dropped item back (the print panel is still open).
	show("all");
	expect(
		screen
			.getByRole("checkbox", { name: "Select LAP-03", hidden: true })
			.getAttribute("aria-checked"),
	).toBe("false");
});
