/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateBrandingAction } from "@/app/[locale]/(app)/settings/enterprise/actions";
import { BrandingForm } from "./branding-form";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/[locale]/(app)/settings/enterprise/actions", () => ({
	updateBrandingAction: vi.fn(),
}));
vi.mock("@/hooks/use-image-upload", () => ({
	useImageUpload: () => ({
		addFile: vi.fn(),
		isUploading: false,
		previewUrl: null,
		progress: 0,
	}),
}));

describe("BrandingForm", () => {
	beforeEach(() => vi.clearAllMocks());

	it("re-enables save and uses the existing error toast when saving rejects", async () => {
		const user = userEvent.setup();
		vi.mocked(updateBrandingAction).mockRejectedValue(
			new Error("Network failed"),
		);
		render(
			<BrandingForm
				organizationId="org_1"
				initialBranding={{
					logoUrl: null,
					backgroundImageUrl: null,
					appName: null,
					primaryColor: null,
					accentColor: null,
				}}
			/>,
		);

		await user.click(
			screen.getByRole("button", { name: "Save Branding Settings" }),
		);

		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Save Branding Settings" }),
			).toHaveProperty("disabled", false),
		);
		expect(toast.error).toHaveBeenCalledWith(
			"Failed to save branding settings",
		);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it("previews saved images straight from storage", () => {
		const logoUrl = "https://files.acme.test/logo.webp";
		const backgroundImageUrl = "https://files.acme.test/background.webp";
		render(
			<BrandingForm
				organizationId="org_1"
				initialBranding={{
					logoUrl,
					backgroundImageUrl,
					appName: null,
					primaryColor: null,
					accentColor: null,
				}}
			/>,
		);
		expect(screen.getByAltText("Logo preview").getAttribute("src")).toBe(logoUrl);
		expect(screen.getByAltText("Background preview").getAttribute("src")).toBe(backgroundImageUrl);
	});

	it("updates pristine branding on refresh and retains edited branding", async () => {
		const branding = {
			logoUrl: null,
			backgroundImageUrl: null,
			appName: "Before",
			primaryColor: null,
			accentColor: null,
		};
		const { rerender } = render(<BrandingForm organizationId="org_1" initialBranding={branding} />);
		rerender(
			<BrandingForm organizationId="org_1" initialBranding={{ ...branding, appName: "Fresh" }} />,
		);
		await waitFor(() => expect(screen.getByLabelText("App Name")).toHaveProperty("value", "Fresh"));
		fireEvent.change(screen.getByLabelText("App Name"), { target: { value: "Unsaved" } });
		rerender(
			<BrandingForm organizationId="org_1" initialBranding={{ ...branding, appName: "Newer" }} />,
		);
		expect(screen.getByLabelText("App Name")).toHaveProperty("value", "Unsaved");
	});

	it("flags an invalid stored color at once and saves only after a reset", async () => {
		const user = userEvent.setup();
		vi.mocked(updateBrandingAction).mockResolvedValue({ success: true, data: undefined });
		render(
			<BrandingForm
				organizationId="org_1"
				initialBranding={{
					logoUrl: null,
					backgroundImageUrl: null,
					appName: null,
					primaryColor: "blue",
					accentColor: null,
				}}
			/>,
		);
		const hexInput = screen.getByLabelText("Primary color hex value");
		expect(screen.getByRole("alert").textContent).toContain("Enter a hex color");
		expect(hexInput.getAttribute("aria-invalid")).toBe("true");
		expect(screen.getByLabelText("Primary Color")).toHaveProperty("value", "#3b82f6");

		await user.click(screen.getByRole("button", { name: "Save Branding Settings" }));
		expect(updateBrandingAction).not.toHaveBeenCalled();

		await user.click(screen.getByRole("button", { name: "Reset" }));
		expect(screen.queryByRole("alert")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Save Branding Settings" }));
		await waitFor(() =>
			expect(updateBrandingAction).toHaveBeenCalledWith(
				expect.objectContaining({ primaryColor: null }),
			),
		);
	});

	it("blocks saving while a typed color is not a hex color", async () => {
		const user = userEvent.setup();
		vi.mocked(updateBrandingAction).mockResolvedValue({ success: true, data: undefined });
		render(
			<BrandingForm
				organizationId="org_1"
				initialBranding={{
					logoUrl: null,
					backgroundImageUrl: null,
					appName: null,
					primaryColor: null,
					accentColor: null,
				}}
			/>,
		);
		const hexInput = screen.getByLabelText("Accent color hex value");
		await user.type(hexInput, "#f0");
		await user.click(screen.getByRole("button", { name: "Save Branding Settings" }));
		expect(screen.getByRole("alert")).toBeTruthy();
		expect(updateBrandingAction).not.toHaveBeenCalled();

		await user.type(hexInput, "0");
		await user.click(screen.getByRole("button", { name: "Save Branding Settings" }));
		await waitFor(() =>
			expect(updateBrandingAction).toHaveBeenCalledWith(
				expect.objectContaining({ accentColor: "#f00" }),
			),
		);
	});
});
