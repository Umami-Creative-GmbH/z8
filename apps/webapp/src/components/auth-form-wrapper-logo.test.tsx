/* @vitest-environment jsdom */

import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { render } from "@/test/render-with-translations";
import { AuthFormWrapper } from "./auth-form-wrapper";

vi.mock("@/navigation", () => ({ Link: () => null }));

// Uses the real next/image: it rejects or proxies remote images unless they bypass the optimizer.
it("requests the organization logo straight from storage", () => {
	const logoUrl = "https://files.acme.test/logo.webp";
	render(
		<AuthFormWrapper
			title="Sign in"
			branding={{
				appName: "Acme Time",
				logoUrl,
				backgroundImageUrl: null,
				primaryColor: null,
				accentColor: null,
			}}
		>
			<div />
		</AuthFormWrapper>,
	);
	const logo = screen.getByAltText("Acme Time logo");
	expect(logo.getAttribute("src")).toBe(logoUrl);
	expect(logo.getAttribute("srcset")).toBeNull();
});
