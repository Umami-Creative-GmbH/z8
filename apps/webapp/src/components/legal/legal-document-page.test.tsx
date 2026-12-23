// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { LegalDocumentContent } from "./legal-document-page";

vi.mock("next/navigation", () => ({
	notFound: () => {
		throw new Error("not found");
	},
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@/navigation", () => ({
	Link: ({ children, href, locale }: ComponentProps<"a"> & { locale?: string }) => (
		<a href={`/${locale}${href}`}>{children}</a>
	),
}));

async function show(document: "imprint" | "privacy", locale: string) {
	render(await LegalDocumentContent({ document, params: Promise.resolve({ locale }) }));
}

describe("LegalDocumentPage", () => {
	it("shows the German imprint as a draft with its missing details marked", async () => {
		await show("imprint", "de");

		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Imprint");
		expect(screen.getByRole("article").getAttribute("lang")).toBe("de");
		expect(screen.getByRole("alert").textContent).toContain("Entwurf");
		expect(screen.getByText("Umami Creative GmbH")).toBeTruthy();
		expect(screen.getByText("[HRB-Nummer]").tagName).toBe("MARK");
	});

	it("marks the English text as English for readers of other languages", async () => {
		await show("privacy", "fr");

		expect(screen.getByRole("article").getAttribute("lang")).toBe("en");
		expect(screen.getByRole("alert").textContent).toContain("Draft");
		expect(screen.getByRole("heading", { level: 2, name: "1. Controller" })).toBeTruthy();
	});

	it("rejects an unknown locale", async () => {
		await expect(show("imprint", "xx")).rejects.toThrow("not found");
	});
});
