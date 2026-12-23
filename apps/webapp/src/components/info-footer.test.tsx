/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, defaultValue?: string) => defaultValue ?? _key }),
}));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

vi.mock("@/env", () => {
	throw new Error("client component imported server env");
});

describe("InfoFooter", () => {
	test("links the legal pages and licenses of this installation without importing server env", async () => {
		const { InfoFooter } = await import("./info-footer");

		render(<InfoFooter />);

		const links = screen
			.getAllByRole("link")
			.map((link) => [link.textContent, link.getAttribute("href")]);
		expect(links).toEqual([
			["Terms of Service", "/legal/terms"],
			["Privacy Policy", "/legal/privacy"],
			["Imprint", "/legal/imprint"],
			["AGB", "/legal/agb"],
			["Trust Center", "/legal/trust-center"],
			["Open Source Licenses", "/licenses"],
		]);
	});
});
