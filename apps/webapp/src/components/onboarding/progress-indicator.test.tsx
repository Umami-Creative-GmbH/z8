/* @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback?: string, params?: Record<string, unknown>) =>
			(fallback ?? _key).replace(/\{(\w+)\}/g, (_match, name: string) =>
				String(params?.[name] ?? `{${name}}`),
			),
	}),
}));

import { ProgressIndicator } from "./progress-indicator";

afterEach(() => {
	cleanup();
});

describe("ProgressIndicator", () => {
	it("lays every step out in an equal-width column", () => {
		render(<ProgressIndicator currentStep="wellness" isAdmin />);

		const list = screen.getByRole("list");
		expect(screen.getAllByRole("listitem")).toHaveLength(8);
		// jsdom 31 serializes lengths like browsers do: `0` becomes `0px`.
		expect(list.style.gridTemplateColumns).toBe("repeat(8, minmax(0px, 1fr))");
	});

	it("runs the progress line from the first circle centre to the current one", () => {
		render(<ProgressIndicator currentStep="wellness" isAdmin />);

		// 8 columns: centres sit 1/16 in from each edge; wellness is step 6, five columns along.
		const line = screen.getByTestId("onboarding-progress-line");
		expect(Number.parseFloat(line.style.left)).toBeCloseTo(100 / 16);
		expect(Number.parseFloat(line.style.width)).toBeCloseTo((5 * 100) / 8);
	});

	it("draws no progress on the first step", () => {
		render(<ProgressIndicator currentStep="welcome" isAdmin={false} />);

		expect(screen.getByTestId("onboarding-progress-line").style.width).toBe("0%");
	});

	it("marks the current step and names it under the circles for phones", () => {
		render(<ProgressIndicator currentStep="profile" isAdmin={false} />);

		const current = screen.getByRole("listitem", { current: "step" });
		expect(current.textContent).toContain("Profile");
		expect(screen.getByText("Step 3 of 6")).toBeTruthy();
	});

	it("keeps step labels for screen readers while hiding them visually below sm", () => {
		render(<ProgressIndicator currentStep="profile" isAdmin={false} />);

		const label = screen.getByText("Notifications");
		expect(label.className).toContain("sr-only");
		expect(label.className).toContain("sm:not-sr-only");
		// A full-width hidden label makes phones scroll sideways (#2422).
		expect(label.classList.contains("w-full")).toBe(false);
	});

	it("does not guess admin status from admin-only step slugs when isAdmin and provider are omitted", () => {
		render(<ProgressIndicator currentStep="vacation_policy" />);

		expect(screen.getAllByRole("listitem")).toHaveLength(6);
		expect(screen.queryByText("Vacation")).toBeNull();
		expect(screen.queryByText("Templates")).toBeNull();
	});
});
