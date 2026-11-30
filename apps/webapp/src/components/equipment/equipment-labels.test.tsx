// @vitest-environment jsdom
/**
 * #2105: the label dialog. Staff pick the layout and, on an A4 sheet, where the
 * first label goes; the server renders the PDF for exactly the selected items.
 */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrintLabelsButton } from "./equipment-labels";
import { stubLayoutApis } from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	print: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	printEquipmentLabels: api.print,
}));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("./testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
vi.mock("sonner", () => ({ toast: api.toast }));

const laptop = { id: "21050000-0000-4000-8000-000000000011", identifier: "LAP-01" };
const phone = { id: "21050000-0000-4000-8000-000000000012", identifier: "PHONE-01" };
const printed = {
	success: true,
	data: {
		filename: "equipment-label-lap-01.pdf",
		pdf: Buffer.from("%PDF-1.3 labels").toString("base64"),
	},
};
const createObjectURL = vi.fn(() => "blob:labels");
const revokeObjectURL = vi.fn();

beforeAll(stubLayoutApis);
beforeEach(() => {
	Object.assign(URL, { createObjectURL, revokeObjectURL });
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("Equipment label dialog (#2105)", () => {
	it("prints one item's label on an A4 sheet from the chosen start position and offers the PDF", async () => {
		api.print.mockResolvedValue(printed);
		const user = userEvent.setup();
		render(<PrintLabelsButton items={[laptop]} />);

		await user.click(screen.getByRole("button", { name: "Print label" }));
		const panel = screen.getByRole("dialog", { name: "Print equipment labels" });
		expect(
			within(panel)
				.getByRole("radio", { name: /A4 sheet/ })
				.getAttribute("aria-checked"),
		).toBe("true");
		const positions = within(panel).getByRole("group", { name: "Start position" });
		expect(within(positions).getAllByRole("radio")).toHaveLength(24);
		expect(within(positions).getByRole("radio", { name: "Position 1" })).toHaveProperty(
			"checked",
			true,
		);
		await user.click(within(positions).getByRole("radio", { name: "Position 5" }));
		await user.click(within(panel).getByRole("button", { name: "Create PDF" }));

		expect(api.print).toHaveBeenCalledWith({
			itemIds: [laptop.id],
			layout: "sheet",
			startPosition: 5,
		});
		const download = await screen.findByRole("link", { name: "Download PDF" });
		expect(download.getAttribute("href")).toBe("blob:labels");
		expect(download.getAttribute("download")).toBe("equipment-label-lap-01.pdf");
		expect(screen.getByRole("link", { name: "Open to print" }).getAttribute("href")).toBe(
			"blob:labels",
		);
		const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
		expect(blob.type).toBe("application/pdf");
		expect(await blob.text()).toBe("%PDF-1.3 labels");
	});

	it("prints single labels for a label printer without asking for a start position", async () => {
		api.print.mockResolvedValue(printed);
		const user = userEvent.setup();
		render(<PrintLabelsButton items={[laptop, phone]} />);

		await user.click(screen.getByRole("button", { name: "Print labels (2)" }));
		const panel = screen.getByRole("dialog", { name: "Print equipment labels" });
		expect(within(panel).getByText("2 labels")).toBeTruthy();
		await user.click(within(panel).getByRole("radio", { name: /Single label/ }));
		expect(within(panel).queryByRole("group", { name: "Start position" })).toBeNull();
		await user.click(within(panel).getByRole("button", { name: "Create PDF" }));

		expect(api.print).toHaveBeenCalledWith({
			itemIds: [laptop.id, phone.id],
			layout: "single",
			startPosition: 1,
		});
	});

	it("drops labels still being created when the panel closes, so a new selection never offers them", async () => {
		let finishLaptop: (result: typeof printed) => void = () => {};
		api.print
			.mockReturnValueOnce(
				new Promise((resolve) => {
					finishLaptop = resolve;
				}),
			)
			.mockResolvedValueOnce({
				success: true,
				data: {
					filename: "equipment-label-phone-01.pdf",
					pdf: Buffer.from("%PDF-1.3 phone").toString("base64"),
				},
			});
		const user = userEvent.setup();
		const { rerender } = render(<PrintLabelsButton items={[laptop]} />);

		await user.click(screen.getByRole("button", { name: "Print label" }));
		await user.click(screen.getByRole("button", { name: "Create PDF" }));
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Print equipment labels" })).toBeNull(),
		);
		rerender(<PrintLabelsButton items={[phone]} />);
		await user.click(screen.getByRole("button", { name: "Print label" }));
		await act(async () => finishLaptop(printed));

		expect(screen.queryByRole("link", { name: "Download PDF" })).toBeNull();
		expect(createObjectURL).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Create PDF" }));
		expect(api.print).toHaveBeenLastCalledWith({
			itemIds: [phone.id],
			layout: "sheet",
			startPosition: 1,
		});
		const download = await screen.findByRole("link", { name: "Download PDF" });
		expect(download.getAttribute("download")).toBe("equipment-label-phone-01.pdf");
		const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
		expect(await blob.text()).toBe("%PDF-1.3 phone");
	});

	it("drops labels still being created when the page is left, so no object URL outlives it", async () => {
		let finish: (result: typeof printed) => void = () => {};
		api.print.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const user = userEvent.setup();
		const { unmount } = render(<PrintLabelsButton items={[laptop]} />);

		await user.click(screen.getByRole("button", { name: "Print label" }));
		await user.click(screen.getByRole("button", { name: "Create PDF" }));
		unmount();
		await act(async () => finish(printed));

		expect(createObjectURL).not.toHaveBeenCalled();
	});

	it("marks the sheet positions the labels will fill", async () => {
		const user = userEvent.setup();
		render(<PrintLabelsButton items={[laptop, phone]} />);

		await user.click(screen.getByRole("button", { name: "Print labels (2)" }));
		const positions = screen.getByRole("group", { name: "Start position" });
		await user.click(within(positions).getByRole("radio", { name: "Position 24" }));

		expect(
			screen.getByText("Prints at position 24 of this sheet and continues on a new sheet."),
		).toBeTruthy();
	});

	it("says so when the server refuses, and keeps the dialog open", async () => {
		api.print.mockResolvedValue({ success: false, code: "AuthorizationError", error: "no" });
		const user = userEvent.setup();
		render(<PrintLabelsButton items={[laptop]} />);

		await user.click(screen.getByRole("button", { name: "Print label" }));
		await user.click(screen.getByRole("button", { name: "Create PDF" }));

		expect(api.toast.error).toHaveBeenCalledWith(
			"Labels could not be printed. You may only print labels for items in your scope.",
		);
		expect(screen.getByRole("dialog", { name: "Print equipment labels" })).toBeTruthy();
		expect(screen.queryByRole("link", { name: "Download PDF" })).toBeNull();
	});

	it("names the limit and how many to deselect above 240 items, and cannot create the PDF", async () => {
		const many = Array.from({ length: 245 }, (_, index) => ({
			id: `21050000-0000-4000-8000-${String(index).padStart(12, "0")}`,
			identifier: `LAP-${index}`,
		}));
		const user = userEvent.setup();
		render(<PrintLabelsButton items={many} />);

		await user.click(screen.getByRole("button", { name: "Print labels (245)" }));
		const panel = screen.getByRole("dialog", { name: "Print equipment labels" });
		expect(
			within(panel).getByText("You can print up to 240 labels at a time. Deselect 5 items."),
		).toBeTruthy();
		expect(within(panel).getByRole("button", { name: "Create PDF" })).toHaveProperty(
			"disabled",
			true,
		);
		expect(api.print).not.toHaveBeenCalled();
	});

	it("names the limit when the server refuses too many labels", async () => {
		api.print.mockResolvedValue({
			success: false,
			code: "ValidationError",
			refusal: "too_many_labels",
			details: { max: 240 },
			error: "no",
		});
		const user = userEvent.setup();
		render(<PrintLabelsButton items={[laptop]} />);

		await user.click(screen.getByRole("button", { name: "Print label" }));
		await user.click(screen.getByRole("button", { name: "Create PDF" }));

		expect(api.toast.error).toHaveBeenCalledWith(
			"Labels could not be printed. You can print up to 240 labels at a time.",
		);
	});

	it("names the characters no label font can print", async () => {
		api.print.mockResolvedValue({
			success: false,
			code: "ValidationError",
			refusal: "unprintable_characters",
			details: { characters: ["U+1F600", "U+1F4BB"] },
			error: "no",
		});
		const user = userEvent.setup();
		render(<PrintLabelsButton items={[laptop]} />);

		await user.click(screen.getByRole("button", { name: "Print label" }));
		await user.click(screen.getByRole("button", { name: "Create PDF" }));

		expect(api.toast.error).toHaveBeenCalledWith(
			"Labels could not be printed. The label font cannot print 😀 (U+1F600), 💻 (U+1F4BB). Change the identifier, type or organization name and try again.",
		);
	});

	it("cannot be opened without a selection", () => {
		render(<PrintLabelsButton items={[]} />);
		expect(screen.getByRole("button", { name: "Print labels (0)" })).toHaveProperty(
			"disabled",
			true,
		);
	});
});
