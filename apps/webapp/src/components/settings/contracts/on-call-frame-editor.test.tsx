/* @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

function translate(_key: string, fallback: string, params?: Record<string, unknown>) {
	return Object.entries(params ?? {}).reduce(
		(text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
		fallback,
	);
}

vi.mock("@tolgee/react", () => ({ useTranslate: () => ({ t: translate }) }));

const { OnCallFrameEditor, validateOnCallFrameRows } = await import("./on-call-frame-editor");

type Rows = Parameters<typeof OnCallFrameEditor>[0]["rows"];

function renderEditor(rows: Rows) {
	render(
		<OnCallFrameEditor
			variant="employee"
			rows={rows}
			onChange={() => {}}
			timezone="Europe/Berlin"
			error={validateOnCallFrameRows(rows, translate as never)}
		/>,
	);
	const alert = screen.queryByRole("alert");
	const isDescribedByError = (element: Element) =>
		alert !== null &&
		(element.getAttribute("aria-describedby") ?? "").split(" ").includes(alert.id);
	return {
		alert,
		/** Per row and field, whether it is marked invalid and described by the error. */
		marked: screen
			.getAllByRole("textbox")
			.map((input) => [input.getAttribute("aria-invalid") === "true", isDescribedByError(input)]),
		groupDescribed: isDescribedByError(screen.getByRole("group")),
	};
}

const YES = [true, true];
const NO = [false, false];

describe("OnCallFrameEditor", () => {
	afterEach(cleanup);

	it("marks and describes only the row with unusable times", () => {
		const { alert, marked, groupDescribed } = renderEditor([
			{ weekday: "1", start: "08:00", end: "12:00" },
			{ weekday: "2", start: "8", end: "12:00" },
		]);
		expect(alert?.textContent).toContain("Enter times as HH:MM");
		expect(marked).toEqual([NO, NO, YES, YES]);
		expect(groupDescribed).toBe(false);
	});

	it("marks both rows that overlap", () => {
		const { marked } = renderEditor([
			{ weekday: "1", start: "10:00", end: "14:00" },
			{ weekday: "2", start: "08:00", end: "12:00" },
			{ weekday: "1", start: "08:00", end: "12:00" },
		]);
		expect(marked).toEqual([YES, YES, NO, NO, YES, YES]);
	});

	it("describes the whole frame when no single row is at fault", () => {
		const { alert, marked, groupDescribed } = renderEditor(
			Array.from({ length: 71 }, (_, i) => ({
				weekday: String((i % 7) + 1),
				start: `${String(Math.floor(i / 7)).padStart(2, "0")}:00`,
				end: `${String(Math.floor(i / 7)).padStart(2, "0")}:30`,
			})),
		);
		expect(alert?.textContent).toContain("at most 70 slots");
		expect(marked.flat()).not.toContain(true);
		expect(groupDescribed).toBe(true);
	});

	it("labels each remove button with its own slot, and marks nothing in a valid frame", () => {
		const { alert, marked } = renderEditor([
			{ weekday: "1", start: "08:00", end: "12:00" },
			{ weekday: "1", start: "13:00", end: "17:00" },
			{ weekday: "7", start: "22:00", end: "24:00" },
		]);
		expect(alert).toBeNull();
		expect(marked.flat()).not.toContain(true);
		for (const name of [
			"Remove slot 1 (Monday)",
			"Remove slot 2 (Monday)",
			"Remove slot 3 (Sunday)",
		]) {
			expect(screen.getByRole("button", { name })).toBeTruthy();
		}
	});
});
