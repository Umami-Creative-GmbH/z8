// @vitest-environment jsdom
/**
 * #2168: printing a handout PDF. Staff and the employee choose German or
 * English, preselected in the employee's language, and get the receipt to sign.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrintHandoutButton } from "./equipment-handout-print";
import { stubLayoutApis } from "./testing/equipment-view.test-fixture";

const api = vi.hoisted(() => ({
	print: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	printEquipmentHandout: api.print,
}));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("./testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
vi.mock("sonner", () => ({ toast: api.toast }));

const handoutId = "21680000-0000-4000-8000-000000000021";
const printed = {
	success: true,
	data: {
		filename: "equipment-handout-21680000.pdf",
		pdf: Buffer.from("%PDF-1.3 handout").toString("base64"),
	},
};
const createObjectURL = vi.fn(() => "blob:handout");
const revokeObjectURL = vi.fn();

beforeAll(stubLayoutApis);
beforeEach(() => {
	Object.assign(URL, { createObjectURL, revokeObjectURL });
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("Equipment handout PDF (#2168)", () => {
	it("prints the handout in the employee's language and offers the PDF", async () => {
		api.print.mockResolvedValue(printed);
		const user = userEvent.setup();
		render(<PrintHandoutButton handoutId={handoutId} defaultLanguage="de" />);

		await user.click(screen.getByRole("button", { name: "Print handout PDF" }));
		const panel = screen.getByRole("dialog", { name: "Print handout PDF" });
		expect(within(panel).getByRole("radio", { name: "Deutsch" }).getAttribute("aria-checked")).toBe(
			"true",
		);
		await user.click(within(panel).getByRole("button", { name: "Create PDF" }));

		expect(api.print).toHaveBeenCalledWith({ handoutId, language: "de" });
		const download = await screen.findByRole("link", { name: "Download PDF" });
		expect(download.getAttribute("href")).toBe("blob:handout");
		expect(download.getAttribute("download")).toBe("equipment-handout-21680000.pdf");
		const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
		expect(blob.type).toBe("application/pdf");
	});

	it("switches the language before printing", async () => {
		api.print.mockResolvedValue(printed);
		const user = userEvent.setup();
		render(<PrintHandoutButton handoutId={handoutId} defaultLanguage="de" />);

		await user.click(screen.getByRole("button", { name: "Print handout PDF" }));
		const panel = screen.getByRole("dialog", { name: "Print handout PDF" });
		await user.click(within(panel).getByRole("radio", { name: "English" }));
		await user.click(within(panel).getByRole("button", { name: "Create PDF" }));

		expect(api.print).toHaveBeenCalledWith({ handoutId, language: "en" });
	});

	it("names a character the PDF cannot print", async () => {
		api.print.mockResolvedValue({
			success: false,
			code: "ValidationError",
			refusal: "unprintable_characters",
			details: { characters: ["U+1F600"] },
		});
		const user = userEvent.setup();
		render(<PrintHandoutButton handoutId={handoutId} defaultLanguage="en" />);

		await user.click(screen.getByRole("button", { name: "Print handout PDF" }));
		await user.click(screen.getByRole("button", { name: "Create PDF" }));

		expect(api.toast.error).toHaveBeenCalledWith(expect.stringContaining("😀 (U+1F600)"));
		// The PDF prints the handout as recorded, so editing the item or type cannot help.
		const [message] = api.toast.error.mock.calls[0] as unknown as [string];
		expect(message).toContain("recorded handout");
		expect(message).toContain("support");
		expect(message).not.toMatch(/change|try again/i);
		expect(screen.queryByRole("link", { name: "Download PDF" })).toBeNull();
	});
});
