// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type {
	EquipmentItemView,
	EquipmentSetupView,
	EquipmentTypeView,
} from "@/lib/organization/equipment/contracts";
import { EquipmentSettings } from "./equipment-settings";

vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipmentSetup: vi.fn(),
	getEquipmentSetup: vi.fn(),
	getEquipmentSetupDetail: vi.fn(),
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
	Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("@/components/equipment/testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
beforeAll(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const laptop: EquipmentTypeView = {
	id: "21660000-0000-4000-8000-000000000010",
	name: "Laptop",
	trackingMode: "individual",
	identifierPrefix: null,
	nextIdentifierPreview: "EQ-0001",
	accessories: [],
	defaultReturnRequired: true,
	used: true,
	archived: false,
	revision: 1,
	photo: null,
};
const item = (overrides: Partial<EquipmentItemView> = {}): EquipmentItemView => ({
	id: "21660000-0000-4000-8000-000000000020",
	typeId: laptop.id,
	identifier: "L-01",
	serialNumber: null,
	status: "available",
	inCustody: false,
	archived: false,
	typeFixed: false,
	accessories: [],
	revision: 1,
	photo: null,
	...overrides,
});
const setup = (...items: EquipmentItemView[]): EquipmentSetupView => ({
	policy: { retentionMonths: 24, revision: 1 },
	types: [laptop],
	selectableTypes: [laptop],
	items,
});

it("links each item row to the item's page, archived items included", async () => {
	const user = userEvent.setup();
	const archived = item({
		id: "21660000-0000-4000-8000-000000000021",
		identifier: "L-02",
		archived: true,
	});
	render(<EquipmentSettings initialData={setup(item(), archived)} />);
	await user.click(screen.getByRole("switch", { name: "Show archived records" }));
	expect(screen.getByRole("link", { name: "L-01" }).getAttribute("href")).toBe(
		"/equipment/items/21660000-0000-4000-8000-000000000020",
	);
	expect(screen.getByRole("link", { name: "L-02" }).getAttribute("href")).toBe(
		"/equipment/items/21660000-0000-4000-8000-000000000021",
	);
});

it.each([
	["an available", item()],
	["a retired", item({ status: "retired" })],
])("offers Manage photos for %s item, opening the gallery on its page", async (_name, row) => {
	const user = userEvent.setup();
	render(<EquipmentSettings initialData={setup(row)} />);
	await user.click(screen.getByRole("button", { name: "Actions for item L-01" }));
	const entry = await screen.findByRole("menuitem", { name: "Manage photos" });
	expect(entry.getAttribute("href")).toBe(
		"/equipment/items/21660000-0000-4000-8000-000000000020#photos",
	);
});

it("offers no photo changes for an archived item in settings", async () => {
	const user = userEvent.setup();
	render(<EquipmentSettings initialData={setup(item({ archived: true }))} />);
	await user.click(screen.getByRole("switch", { name: "Show archived records" }));
	const row = screen.getByRole("link", { name: "L-01" }).closest("tr") as HTMLElement;
	expect(within(row).queryByRole("button", { name: "Actions for item L-01" })).toBeNull();
});
