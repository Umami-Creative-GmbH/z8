// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCookieConsentScript } from "@/lib/platform-settings";
import { getCookieConsentScriptAction } from "./actions";
import { ConsentSettingsCard } from "./consent-settings-card";

const fixture = vi.hoisted(() => ({
	findFirst: vi.fn(),
	insertValues: vi.fn(),
	getRequestSession: vi.fn(),
}));

vi.mock("@/db", () => ({
	db: {
		query: { systemConfig: { findFirst: fixture.findFirst } },
		insert: () => ({ values: fixture.insertValues }),
	},
}));
vi.mock("@/lib/auth/request-session", () => ({ getRequestSession: fixture.getRequestSession }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

describe("platform consent configuration", () => {
	beforeEach(() => {
		fixture.findFirst.mockReset();
		fixture.insertValues.mockReset().mockResolvedValue(undefined);
		fixture.getRequestSession.mockReset().mockResolvedValue({ user: { role: "admin" } });
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("offers Retry on a database failure while the public reader falls back", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		fixture.findFirst.mockRejectedValue(new Error("Fixture database unavailable"));

		await expect(getCookieConsentScript()).resolves.toBeNull();
		render(<ConsentSettingsCard scope="admin:session" />);

		const retry = await screen.findByRole("button", { name: "Retry consent configuration" });
		expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" }).disabled).toBe(
			true,
		);
		expect(screen.queryByText("Saved configuration: disabled")).toBeNull();
		expect(screen.queryByRole("textbox", { name: "Script Content" })).toBeNull();

		fixture.findFirst.mockResolvedValue({ value: "configured fixture" });
		fireEvent.click(retry);
		const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
			name: "Script Content",
		});
		expect(input.value).toBe("configured fixture");
		expect(screen.getByText("Saved configuration: script configured")).toBeTruthy();
		expect(fixture.insertValues).not.toHaveBeenCalled();
	});

	it.each([
		["missing", undefined, null],
		["empty", { value: "" }, ""],
	])("preserves the confirmed %s setting", async (_state, row, data) => {
		fixture.findFirst.mockResolvedValue(row);

		await expect(getCookieConsentScriptAction()).resolves.toEqual({ success: true, data });
	});

	it("preserves the draft and blocks a repeat write until an authoritative readback", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const draft = "new consent fixture";
		fixture.findFirst
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error("Fixture readback unavailable"))
			.mockResolvedValueOnce({ value: draft });
		render(<ConsentSettingsCard scope="admin:session" />);
		const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
			name: "Script Content",
		});
		const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" });
		expect(screen.getByText("Saved configuration: disabled")).toBeTruthy();

		fireEvent.change(input, { target: { value: draft } });
		fireEvent.click(save);
		const retry = await screen.findByRole("button", { name: "Retry consent configuration" });
		expect(input.value).toBe(draft);
		expect(save.disabled).toBe(true);
		expect(screen.queryByText("Cookie consent script saved successfully")).toBeNull();
		expect(screen.queryByText("Saved configuration: disabled")).toBeNull();
		expect(fixture.insertValues).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ value: draft }),
		);

		await act(async () =>
			fireEvent.submit(screen.getByRole("form", { name: "Cookie Consent Script" })),
		);
		expect(fixture.insertValues).toHaveBeenCalledTimes(1);
		fireEvent.click(retry);

		await screen.findByText("Saved configuration: script configured");
		expect(input.value).toBe(draft);
		expect(save.disabled).toBe(false);
		expect(screen.queryByText(/Save completed, but the saved configuration/)).toBeNull();
		expect(fixture.insertValues).toHaveBeenCalledTimes(1);
	});
});
