/* @vitest-environment jsdom */

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { expect, it, vi } from "vitest";
import { createTestTolgee, render } from "@/test/render-with-translations";
import { TimeInput } from "./time-input";

// time-input.test.tsx mocks the picker; this one checks that the real library keeps its AM/PM
// values when its labels are not AM and PM.
it("stores the right time from the real picker with Greek day periods", async () => {
	const handleChange = vi.fn();
	const tolgee = createTestTolgee("el");
	const { container } = render(
		<TolgeeProvider tolgee={tolgee}>
			<TimeInput aria-label="Start time" onChange={handleChange} timeFormat="12h" value="14:05" />
		</TolgeeProvider>,
	);
	const find = (selector: string) => {
		const element = container.querySelector<HTMLElement>(selector);
		if (!element) throw new Error(`No ${selector} in the picker`);
		return element;
	};

	act(() => screen.getByRole("button", { name: "Open time picker" }).click());
	await waitFor(() => expect(find(".tp-ui-pm").classList).toContain("active"));
	expect(find(".tp-ui-am").textContent).toBe("π.μ.");
	expect(find(".tp-ui-pm").textContent).toBe("μ.μ.");

	act(() => find(".tp-ui-am").click());
	act(() => find(".tp-ui-ok-btn").click());
	await waitFor(() => expect(handleChange).toHaveBeenCalledTimes(1));
	expect(handleChange.mock.calls[0]?.[0].target.value).toBe("02:05");
	expect(screen.getByRole("button", { name: "Switch to μ.μ." }).textContent).toBe("π.μ.");
});

const GERMAN = {
	"common.cancel": "Abbrechen",
	"common.timeInput.openTimePicker": "Zeitauswahl öffnen",
	"common.timeInput.title": "Zeit auswählen",
	"common.timeInput.hour": "Stunde",
	"common.timeInput.minute": "Minuten",
	"common.timeInput.confirm": "Übernehmen",
	"common.timeInput.timeFields": "Uhrzeit",
	"common.timeInput.period": "Tageshälfte",
	"common.timeInput.clock": "Zifferblatt",
	"common.timeInput.valueOfCount": "{value} von {count}",
	"common.timeInput.periodSelected": "{period} ausgewählt",
	"common.timeInput.invalidFormat": "Ungültige Uhrzeit",
};

async function openGermanPicker(typed?: string) {
	const tolgee = createTestTolgee("de", GERMAN);
	const { container } = render(
		<TolgeeProvider tolgee={tolgee}>
			<TimeInput aria-label="Start time" onChange={vi.fn()} timeFormat="12h" value="09:00" />
		</TolgeeProvider>,
	);
	if (typed) {
		fireEvent.change(screen.getByLabelText("Start time"), { target: { value: typed } });
	}
	act(() => screen.getByRole("button", { name: "Zeitauswahl öffnen" }).click());
	await waitFor(() => expect(container.querySelector(".tp-ui-modal.show")).toBeTruthy());
	return container;
}

it("shows, names and announces everything in the picker in the page language", async () => {
	const container = await openGermanPicker();
	const modal = container.querySelector<HTMLElement>(".tp-ui-modal");

	const words = Array.from(modal?.querySelectorAll("*") ?? [])
		.filter((element) => element.children.length === 0)
		.map((element) => element.textContent?.trim() ?? "")
		.filter((text) => /\p{L}/u.test(text));
	expect(new Set(words)).toEqual(
		new Set(["Zeit auswählen", "Stunde", "Minuten", "AM", "PM", "Abbrechen", "Übernehmen"]),
	);

	const names = Array.from(modal?.querySelectorAll("[aria-label]") ?? [], (element) =>
		element.getAttribute("aria-label"),
	);
	expect(new Set(names)).toEqual(
		new Set([
			"Uhrzeit",
			"Stunde",
			"Minuten",
			"Tageshälfte",
			"AM",
			"PM",
			"Zifferblatt",
			"Abbrechen",
			"Übernehmen",
		]),
	);
	expect(modal?.querySelector(".tp-ui-hour")?.getAttribute("aria-valuetext")).toBe("9 von 12");

	act(() => modal?.querySelector<HTMLElement>(".tp-ui-pm")?.click());
	await waitFor(() =>
		expect(modal?.querySelector(".timepicker-announcer")?.textContent).toBe("PM ausgewählt"),
	);
});

it("explains an unreadable time in the page language", async () => {
	await openGermanPicker("80:0");

	expect(screen.getByRole("alert").textContent).toBe("Ungültige Uhrzeit");
});
