/* @vitest-environment jsdom */

import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TolgeeProvider } from "@tolgee/react";
import { StrictMode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestTolgee, render } from "@/test/render-with-translations";

const { createMock, destroyMock, instances } = vi.hoisted(() => ({
	createMock: vi.fn(),
	destroyMock: vi.fn(),
	instances: [] as Array<{
		input: HTMLInputElement;
		options: {
			clock?: {
				type?: "12h" | "24h";
			};
			ui?: {
				appendModalSelector?: string;
				editable?: boolean;
			};
			labels?: { am?: string; pm?: string; clockTitle?: string; valueText?: string };
			callbacks?: {
				onConfirm?: (data: {
					hour?: string | null;
					minutes?: string | null;
					type?: string | null;
				}) => void;
			};
		};
		open: ReturnType<typeof vi.fn>;
	}>,
}));

vi.mock("timepicker-ui", () => ({
	TimepickerUI: vi
		.fn()
		.mockImplementation(function TimepickerUIMock(input, options) {
			const open = vi.fn();
			input.addEventListener("click", open);
			instances.push({ input, options, open });
			return {
				create: createMock,
				destroy: destroyMock,
			};
		}),
}));

import { UserPreferencesProvider } from "@/components/providers/user-preferences-provider";
import { TimeInput } from "./time-input";

function ControlledTimeInput({
	timeFormat = "24h",
}: {
	timeFormat?: "12h" | "24h";
}) {
	const [value, setValue] = useState("14:30");
	return (
		<>
			<TimeInput
				aria-label="Start time"
				timeFormat={timeFormat}
				value={value}
				onChange={(event) => setValue(event.target.value)}
			/>
			<output aria-label="Submitted time">{value}</output>
			<button type="button" onClick={() => setValue("09:00")}>
				Reset time
			</button>
		</>
	);
}

describe("TimeInput", () => {
	beforeEach(() => {
		createMock.mockClear();
		destroyMock.mockClear();
		instances.length = 0;
	});

	it("uses a masked text input and a separate picker anchor", () => {
		render(
			<TimeInput aria-label="Start time" value="09:00" onChange={vi.fn()} />,
		);

		const input = screen.getByLabelText("Start time");
		const button = screen.getByRole("button", { name: "Open time picker" });

		expect(input.getAttribute("type")).toBe("text");
		expect(input.hasAttribute("readonly")).toBe(false);
		expect(button.getAttribute("type")).toBe("button");
		expect(createMock).toHaveBeenCalledTimes(1);
		expect(instances[0]?.input).not.toBe(input);
		expect(instances[0]?.input.getAttribute("aria-hidden")).toBe("true");
		expect(instances[0]?.options.clock?.type).toBe("24h");
		expect(instances[0]?.options.ui?.editable).toBe(false);
	});

	it("keeps the picker anchor value synchronized with the displayed time", () => {
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="12h"
				value="14:05"
				onChange={vi.fn()}
			/>,
		);

		expect(screen.getByLabelText<HTMLInputElement>("Start time").value).toBe(
			"02:05",
		);
		expect(instances[0]?.input.value).toBe("02:05 PM");

		fireEvent.click(screen.getByRole("button", { name: "Switch to AM" }));
		expect(instances[0]?.input.value).toBe("02:05 AM");

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({
				hour: "9",
				minutes: "30",
				type: "AM",
			});
		});
		expect(instances[0]?.input.value).toBe("09:30 AM");

		fireEvent.change(screen.getByLabelText("Start time"), {
			target: { value: "10:45" },
		});
		expect(instances[0]?.input.value).toBe("10:45 AM");
	});

	it("opens the picker only from the connected button", () => {
		render(
			<TimeInput aria-label="Start time" value="09:00" onChange={vi.fn()} />,
		);

		const input = screen.getByLabelText("Start time");
		const button = screen.getByRole("button", { name: "Open time picker" });

		fireEvent.focus(input);
		fireEvent.click(input);
		expect(instances[0]?.open).not.toHaveBeenCalled();

		fireEvent.click(button);
		expect(instances[0]?.open).toHaveBeenCalledTimes(1);
	});

	it("disables the input and picker trigger together", () => {
		render(
			<TimeInput
				aria-label="Start time"
				value="09:00"
				onChange={vi.fn()}
				disabled
			/>,
		);

		expect(screen.getByLabelText<HTMLInputElement>("Start time").disabled).toBe(
			true,
		);
		expect(
			screen.getByRole<HTMLButtonElement>("button", {
				name: "Open time picker",
			}).disabled,
		).toBe(true);
	});

	it("passes the 12-hour preference to timepicker-ui", () => {
		render(
			<TimeInput
				aria-label="Start time"
				onChange={vi.fn()}
				timeFormat="12h"
				value="09:00"
			/>,
		);

		expect(instances[0]?.options.clock?.type).toBe("12h");
	});

	it("displays controlled values with the 12-hour preference", () => {
		render(
			<TimeInput
				aria-label="Start time"
				onChange={vi.fn()}
				timeFormat="12h"
				value="14:05"
			/>,
		);

		expect(screen.getByLabelText<HTMLInputElement>("Start time").value).toBe(
			"02:05",
		);
		expect(
			screen.getByRole("button", { name: "Switch to AM" }).textContent,
		).toBe("PM");
	});

	it.each([
		{ language: "en", am: "AM", pm: "PM" },
		{ language: "el", am: "π.μ.", pm: "μ.μ." },
		{ language: "tr", am: "ÖÖ", pm: "ÖS" },
	])("shows the day period in the page language ($language)", ({ language, am, pm }) => {
		const handleChange = vi.fn();
		const tolgee = createTestTolgee(language);
		render(
			<TolgeeProvider tolgee={tolgee}>
				<TimeInput
					aria-label="Start time"
					onChange={handleChange}
					timeFormat="12h"
					value="09:00"
				/>
			</TolgeeProvider>,
		);
		const emitted = () => handleChange.mock.lastCall?.[0].target.value;

		expect(instances).toHaveLength(1);
		expect(instances[0]?.options.labels).toMatchObject({ am, pm });
		// The picker parses its anchor, so that value stays English.
		expect(instances[0]?.input.value).toBe("09:00 AM");

		const toggle = screen.getByRole("button", { name: `Switch to ${pm}` });
		expect(toggle.textContent).toBe(am);
		fireEvent.click(toggle);
		expect(toggle.textContent).toBe(pm);
		expect(emitted()).toBe("21:00");

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({ hour: "12", minutes: "00", type: "PM" });
		});
		expect(emitted()).toBe("12:00");
		expect(toggle.textContent).toBe(pm);

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({ hour: "12", minutes: "00", type: "AM" });
		});
		expect(emitted()).toBe("00:00");
		expect(toggle.textContent).toBe(am);
	});

	it("recreates the picker when its texts change, not on every render", () => {
		const german = createTestTolgee("de", { "common.timeInput.title": "Zeit auswählen" });
		const field = (tolgee: ReturnType<typeof createTestTolgee>, value: string) => (
			<TolgeeProvider tolgee={tolgee}>
				<TimeInput aria-label="Start time" onChange={vi.fn()} value={value} />
			</TolgeeProvider>
		);
		const english = createTestTolgee("en");
		const { rerender } = render(field(english, "09:00"));
		rerender(field(english, "10:00"));
		expect(instances).toHaveLength(1);
		expect(instances[0]?.options.labels).toMatchObject({
			clockTitle: "Select time",
			valueText: "{value} of {count}",
		});

		rerender(field(german, "10:00"));
		expect(instances).toHaveLength(2);
		expect(instances[1]?.options.labels).toMatchObject({ clockTitle: "Zeit auswählen" });
	});

	it("displays controlled values with the 24-hour preference", () => {
		render(
			<TimeInput
				aria-label="Start time"
				onChange={vi.fn()}
				timeFormat="24h"
				value="14:05"
			/>,
		);

		expect(screen.getByLabelText<HTMLInputElement>("Start time").value).toBe(
			"14:05",
		);
	});

	it("uses the provider time format when no explicit time format is passed", () => {
		render(
			<UserPreferencesProvider timeFormat="12h" weekStartDay="sunday">
				<TimeInput aria-label="Start time" onChange={vi.fn()} value="09:00" />
			</UserPreferencesProvider>,
		);

		expect(instances[0]?.options.clock?.type).toBe("12h");
	});

	it("uses an explicit time format over the provider time format", () => {
		render(
			<UserPreferencesProvider timeFormat="12h" weekStartDay="sunday">
				<TimeInput
					aria-label="Start time"
					onChange={vi.fn()}
					timeFormat="24h"
					value="09:00"
				/>
			</UserPreferencesProvider>,
		);

		expect(instances[0]?.options.clock?.type).toBe("24h");
	});

	it("emits standard change events when a 24-hour time is confirmed", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				value="09:00"
				onChange={handleChange}
			/>,
		);

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({
				hour: "14",
				minutes: "30",
			});
		});

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("14:30");
		expect(handleChange.mock.calls[0]?.[0].currentTarget.value).toBe("14:30");
		expect(handleChange.mock.calls[0]?.[0].type).toBe("change");
	});

	it("converts confirmed PM times to stored 24-hour values in 12-hour mode", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="12h"
				value="09:00"
				onChange={handleChange}
			/>,
		);

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({
				hour: "2",
				minutes: "05",
				type: "PM",
			});
		});

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("14:05");
		expect(handleChange.mock.calls[0]?.[0].currentTarget.value).toBe("14:05");
		expect(handleChange.mock.calls[0]?.[0].type).toBe("change");
		expect(screen.getByLabelText<HTMLInputElement>("Start time").value).toBe(
			"02:05",
		);
		expect(
			screen.getByRole("button", { name: "Switch to AM" }).textContent,
		).toBe("PM");
	});

	it("converts confirmed AM midnight to stored 24-hour values in 12-hour mode", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="12h"
				value="09:00"
				onChange={handleChange}
			/>,
		);

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({
				hour: "12",
				minutes: "00",
				type: "AM",
			});
		});

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("00:00");
	});

	it("treats unknown marker types as 24-hour values", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="12h"
				value="09:00"
				onChange={handleChange}
			/>,
		);

		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({
				hour: "12",
				minutes: "00",
				type: "unknown",
			});
		});

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("12:00");
	});

	it("preserves the input value when recreating the picker", () => {
		const { rerender } = render(
			<TimeInput aria-label="Start time" timeFormat="24h" value="09:00" />,
		);

		rerender(
			<TimeInput aria-label="Start time" timeFormat="12h" value="09:00" />,
		);

		expect(destroyMock).toHaveBeenCalledWith({ keepInputValue: true });
	});

	it("emits normalized values from valid 24-hour typing", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="24h"
				value=""
				onChange={handleChange}
			/>,
		);

		fireEvent.change(screen.getByLabelText("Start time"), {
			target: { value: "14:30" },
		});

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("14:30");
		expect(handleChange.mock.calls[0]?.[0].currentTarget.value).toBe("14:30");
	});

	it("formats typed digits into an HH:mm display value", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="24h"
				value=""
				onChange={handleChange}
			/>,
		);

		const input = screen.getByLabelText<HTMLInputElement>("Start time");
		fireEvent.change(input, { target: { value: "1430" } });

		expect(input.value).toBe("14:30");
		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("14:30");
	});

	it("ignores non-digits and limits typed time input to four digits", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="24h"
				value=""
				onChange={handleChange}
			/>,
		);

		const input = screen.getByLabelText<HTMLInputElement>("Start time");
		fireEvent.change(input, { target: { value: "ab12345cd" } });

		expect(input.value).toBe("12:34");
		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("12:34");
	});

	it("emits an empty submitted value for incomplete typed text", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="24h"
				value=""
				onChange={handleChange}
			/>,
		);

		fireEvent.change(screen.getByLabelText("Start time"), {
			target: { value: "14:" },
		});

		expect(handleChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				target: expect.objectContaining({ value: "" }),
			}),
		);
	});

	it.each(["14:", "14:3", "25:30", "14:60"])(
		"invalidates %s immediately without erasing the controlled draft",
		(draft) => {
			vi.useFakeTimers();
			try {
				render(<ControlledTimeInput />);
				act(() => vi.runAllTimers());
				const input = screen.getByLabelText<HTMLInputElement>("Start time");
				fireEvent.change(input, { target: { value: draft } });
				expect(screen.getByLabelText("Submitted time").textContent).toBe("");
				act(() => vi.runAllTimers());
				expect(input.value).toBe(draft);

				fireEvent.change(input, { target: { value: "1430" } });
				expect(screen.getByLabelText("Submitted time").textContent).toBe(
					"14:30",
				);
				expect(input.value).toBe("14:30");

				fireEvent.click(screen.getByRole("button", { name: "Reset time" }));
				act(() => vi.runAllTimers());
				expect(input.value).toBe("09:00");
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it("preserves PM while a controlled invalid draft is completed", () => {
		vi.useFakeTimers();
		try {
			render(<ControlledTimeInput timeFormat="12h" />);
			act(() => vi.runAllTimers());
			const input = screen.getByLabelText<HTMLInputElement>("Start time");
			fireEvent.change(input, { target: { value: "02:3" } });
			expect(screen.getByLabelText("Submitted time").textContent).toBe("");
			act(() => vi.runAllTimers());
			expect(input.value).toBe("02:3");
			expect(
				screen.getByRole("button", { name: "Switch to AM" }).textContent,
			).toBe("PM");
			fireEvent.change(input, { target: { value: "02:30" } });
			expect(screen.getByLabelText("Submitted time").textContent).toBe("14:30");
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a partial time invalid while toggling its period", () => {
		render(<ControlledTimeInput timeFormat="12h" />);
		const input = screen.getByLabelText<HTMLInputElement>("Start time");
		fireEvent.change(input, { target: { value: "02:" } });
		fireEvent.click(screen.getByRole("button", { name: "Switch to AM" }));
		expect(screen.getByLabelText("Submitted time").textContent).toBe("");
		expect(input.value).toBe("02:");
		fireEvent.change(input, { target: { value: "02:30" } });
		expect(screen.getByLabelText("Submitted time").textContent).toBe("02:30");
	});

	it("replaces an invalid controlled draft when the picker confirms a time", () => {
		render(<ControlledTimeInput />);
		const input = screen.getByLabelText<HTMLInputElement>("Start time");
		fireEvent.change(input, { target: { value: "14:" } });
		expect(screen.getByLabelText("Submitted time").textContent).toBe("");
		act(() => {
			instances[0]?.options.callbacks?.onConfirm?.({
				hour: "14",
				minutes: "30",
			});
		});
		expect(input.value).toBe("14:30");
		expect(screen.getByLabelText("Submitted time").textContent).toBe("14:30");
	});

	it.each([
		{ timeFormat: "12h", text: "05:30 PM", shown: "05:30", stored: "17:30" },
		{ timeFormat: "24h", text: "5:30 PM", shown: "17:30", stored: "17:30" },
		{ timeFormat: "12h", text: "17:30", shown: "05:30", stored: "17:30" },
		{ timeFormat: "12h", text: "8:00", shown: "08:00", stored: "08:00" },
	] as const)(
		"replaces the field with a pasted $text in the $timeFormat setting",
		({ timeFormat, text, shown, stored }) => {
			const handleChange = vi.fn();
			render(
				<TimeInput
					aria-label="Start time"
					onChange={handleChange}
					timeFormat={timeFormat}
					value="09:00"
				/>,
			);
			const input = screen.getByLabelText<HTMLInputElement>("Start time");

			const notPrevented = fireEvent.paste(input, { clipboardData: { getData: () => text } });

			expect(notPrevented).toBe(false);
			expect(input.value).toBe(shown);
			expect(handleChange).toHaveBeenCalledTimes(1);
			expect(handleChange.mock.calls[0]?.[0].target.value).toBe(stored);
			if (timeFormat === "12h") {
				const period = stored === "17:30" ? "PM" : "AM";
				expect(screen.getByText(period)).toBeTruthy();
			}
		},
	);

	it("leaves a pasted text that is no time to the browser and the mask", () => {
		const handleChange = vi.fn();
		render(<TimeInput aria-label="Start time" onChange={handleChange} value="09:00" />);
		const input = screen.getByLabelText<HTMLInputElement>("Start time");

		const notPrevented = fireEvent.paste(input, { clipboardData: { getData: () => "14:3" } });

		expect(notPrevented).toBe(true);
		expect(input.value).toBe("09:00");
		expect(handleChange).not.toHaveBeenCalled();
	});

	it("does not take a pasted time while disabled", () => {
		const handleChange = vi.fn();
		render(<TimeInput aria-label="Start time" disabled onChange={handleChange} value="09:00" />);

		fireEvent.paste(screen.getByLabelText("Start time"), {
			clipboardData: { getData: () => "5:30 PM" },
		});

		expect(handleChange).not.toHaveBeenCalled();
	});

	describe("typing key by key", () => {
		function TypedTimeInput({
			start,
			timeFormat,
			onBlur,
		}: {
			start: string;
			timeFormat: "12h" | "24h";
			onBlur?: () => void;
		}) {
			const [value, setValue] = useState(start);
			return (
				<>
					<TimeInput
						aria-label="Start time"
						onBlur={onBlur}
						onChange={(event) => setValue(event.target.value)}
						timeFormat={timeFormat}
						value={value}
					/>
					<output aria-label="Submitted time">{value}</output>
				</>
			);
		}
		const field = () => screen.getByLabelText<HTMLInputElement>("Start time");
		const submitted = () => screen.getByLabelText("Submitted time").textContent;

		it.each([
			{ timeFormat: "24h", keys: "8:00", typed: "8:00", left: "08:00", stored: "08:00" },
			{ timeFormat: "24h", keys: "9:30", typed: "9:30", left: "09:30", stored: "09:30" },
			{ timeFormat: "12h", keys: "8:00", typed: "8:00", left: "08:00", stored: "08:00" },
			{ timeFormat: "24h", keys: "0800", typed: "08:00", left: "08:00", stored: "08:00" },
			{ timeFormat: "24h", keys: "17:30", typed: "17:30", left: "17:30", stored: "17:30" },
			{ timeFormat: "24h", keys: "800", typed: "80:0", left: "80:0", stored: "" },
			{ timeFormat: "24h", keys: "8:75", typed: "8:75", left: "8:75", stored: "" },
			{ timeFormat: "24h", keys: "8:", typed: "8:", left: "8:", stored: "" },
			{ timeFormat: "24h", keys: ":", typed: "", left: "", stored: "" },
		] as const)(
			"reads $keys in the $timeFormat setting",
			async ({ timeFormat, keys, typed, left, stored }) => {
				const user = userEvent.setup();
				const handleBlur = vi.fn();
				render(<TypedTimeInput onBlur={handleBlur} start="" timeFormat={timeFormat} />);

				await user.type(field(), keys);
				expect(field().value).toBe(typed);
				expect(submitted()).toBe(stored);

				await user.tab();
				expect(field().value).toBe(left);
				expect(submitted()).toBe(stored);
				expect(handleBlur).toHaveBeenCalledTimes(1);
			},
		);

		it("follows the AM/PM button for a one-digit hour and gives the picker two digits", async () => {
			const user = userEvent.setup();
			render(<TypedTimeInput start="14:00" timeFormat="12h" />);

			await user.clear(field());
			await user.type(field(), "8:00");

			expect(submitted()).toBe("20:00");
			expect(field().value).toBe("8:00");
			expect(instances[0]?.input.value).toBe("08:00 PM");
		});

		it("lets the hour be replaced digit by digit", async () => {
			const user = userEvent.setup();
			render(<TypedTimeInput start="08:00" timeFormat="24h" />);

			await user.click(field());
			field().setSelectionRange(0, 0);
			await user.keyboard("{Delete}");
			expect(field().value).toBe("8:00");
			await user.keyboard("1");
			expect(field().value).toBe("18:00");
			expect(submitted()).toBe("18:00");

			field().setSelectionRange(0, 0);
			await user.keyboard("{Delete}{Delete}");
			expect(field().value).toBe(":00");
			expect(submitted()).toBe("");
			await user.keyboard("07");
			expect(field().value).toBe("07:00");
			expect(submitted()).toBe("07:00");
		});
	});

	describe("text that is not one whole time", () => {
		function DraftTimeInput({
			start,
			timeFormat,
			language,
		}: {
			start: string;
			timeFormat: "12h" | "24h";
			language: string;
		}) {
			const [value, setValue] = useState(start);
			const [tolgee] = useState(() => createTestTolgee(language));
			return (
				<TolgeeProvider tolgee={tolgee}>
					<TimeInput
						aria-label="Start time"
						onChange={(event) => setValue(event.target.value)}
						timeFormat={timeFormat}
						value={value}
					/>
					<output aria-label="Submitted time">{value}</output>
				</TolgeeProvider>
			);
		}
		const field = () => screen.getByLabelText<HTMLInputElement>("Start time");
		const submitted = () => screen.getByLabelText("Submitted time").textContent;
		/** The parent's echo is applied in a timeout, so wait before reading the field. */
		const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));
		const paste = (text: string) =>
			fireEvent.paste(field(), { clipboardData: { getData: () => text } });

		it.each([
			{ timeFormat: "24h", language: "en", keys: "5:30 PM", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "5:30 am", shown: "05:30", stored: "05:30" },
			{ timeFormat: "24h", language: "en", keys: "5:30 p.m.", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "0530 PM", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "12:00 AM", shown: "00:00", stored: "00:00" },
			{ timeFormat: "24h", language: "tr", keys: "5:30 ÖS", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "tr", keys: "5:30 pm", shown: "17:30", stored: "17:30" },
			{ timeFormat: "12h", language: "en", keys: "5:30 PM", shown: "05:30", stored: "17:30" },
			{ timeFormat: "12h", language: "tr", keys: "5:30 ÖS", shown: "05:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "5:30 P", shown: "5:30P", stored: "" },
			{ timeFormat: "12h", language: "en", keys: "5:30 P", shown: "5:30P", stored: "" },
			{ timeFormat: "24h", language: "tr", keys: "5:30 Ö", shown: "5:30Ö", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "5:30 PMx", shown: "17:30x", stored: "" },
			{ timeFormat: "12h", language: "en", keys: "5:30 PMx", shown: "05:30x", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "5:30 amx", shown: "05:30x", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "17:30 PM", shown: "17:30PM", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "x5b:3c0", shown: "5:30", stored: "05:30" },
			{ timeFormat: "24h", language: "en", keys: "PM 5:30", shown: "17:30", stored: "17:30" },
			{ timeFormat: "12h", language: "en", keys: "PM 5:30", shown: "05:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "am 5:30", shown: "05:30", stored: "05:30" },
			{ timeFormat: "24h", language: "en", keys: "p.m. 0530", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "tr", keys: "ÖS 5:30", shown: "17:30", stored: "17:30" },
			{ timeFormat: "12h", language: "tr", keys: "ÖS 5:30", shown: "05:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "PM 5:3", shown: "PM 5:3", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "PM 17:30", shown: "PM 17:30", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "8:00 - 17:00", shown: "8:00- 17:00", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "08:00–17:00", shown: "08:00–17:00", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "2026-12-25 17:30", shown: "20:26-12-25 17:30", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "08 - 17", shown: "08- 17", stored: "" },
			{ timeFormat: "24h", language: "en", keys: "12/25/2026", shown: "12/25/2026", stored: "" },
			{ timeFormat: "12h", language: "en", keys: "8-10", shown: "8-10", stored: "" },
			{ timeFormat: "24h", language: "de", keys: "08,30", shown: "08:30", stored: "08:30" },
			{ timeFormat: "24h", language: "de", keys: "17.30", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "en", keys: "8:00:45", shown: "8:00", stored: "08:00" },
			{ timeFormat: "24h", language: "de", keys: "17:30 Uhr", shown: "17:30", stored: "17:30" },
			{ timeFormat: "24h", language: "de", keys: "8:00 Uhr", shown: "08:00", stored: "08:00" },
		] as const)(
			"reads typed $keys in the $timeFormat setting ($language)",
			async ({ timeFormat, language, keys, shown, stored }) => {
				const user = userEvent.setup();
				render(<DraftTimeInput language={language} start="" timeFormat={timeFormat} />);

				await user.type(field(), keys);
				await settle();

				expect(field().value).toBe(shown);
				expect(submitted()).toBe(stored);
				if (timeFormat === "12h" && stored === "17:30") {
					expect(screen.getByText(language === "tr" ? "ÖS" : "PM")).toBeTruthy();
				}
			},
		);

		it("never reads a time from a pasted date whose first digit is deleted", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="de" start="09:00" timeFormat="24h" />);
			paste("1.5.26");
			await settle();

			await user.type(field(), "{Delete}", { initialSelectionStart: 0, initialSelectionEnd: 0 });
			await settle();

			expect(field().value).toBe(".5.26");
			expect(submitted()).toBe("");
		});

		it("keeps a draft when the time format changes, until the parent sets a time", async () => {
			const view = (timeFormat: "12h" | "24h", value: string) => (
				<TimeInput aria-label="Start time" onChange={() => {}} timeFormat={timeFormat} value={value} />
			);
			const { rerender } = render(view("24h", "09:00"));
			paste("5:30 PM CET");
			rerender(view("24h", ""));
			await settle();

			rerender(view("12h", ""));
			await settle();
			expect(field().value).toBe("5:30 PM CET");

			rerender(view("12h", "17:30"));
			await settle();
			expect(field().value).toBe("05:30");
		});

		it.each([
			{ typed: "14:3", from: "24h", to: "12h", shown: "14:3" },
			{ typed: "14:", from: "12h", to: "24h", shown: "14:" },
			// Valid in the new format only: shown but not stored, it would look like a saved time.
			{ typed: "14:30", from: "12h", to: "24h", shown: "" },
		] as const)(
			"shows $shown after $typed when the format changes from $from to $to",
			async ({ typed, from, to, shown }) => {
				const user = userEvent.setup();
				const onChange = vi.fn();
				const view = (timeFormat: "12h" | "24h") => (
					<TimeInput aria-label="Start time" onChange={onChange} timeFormat={timeFormat} value="" />
				);
				const { rerender } = render(view(from));
				await user.type(field(), typed);
				await settle();
				expect(field().value).toBe(typed);

				rerender(view(to));
				await settle();

				expect(field().value).toBe(shown);
			},
		);

		it("reads a period typed in front of the shown time", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="en" start="05:30" timeFormat="24h" />);

			await user.type(field(), "PM ", { initialSelectionStart: 0, initialSelectionEnd: 0 });
			await settle();

			expect(submitted()).toBe("17:30");
		});

		it("stores the time again once the added letters are deleted", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="en" start="" timeFormat="24h" />);

			await user.type(field(), "5:30 PMx");
			expect(submitted()).toBe("");
			await user.keyboard("{Backspace}");
			await settle();

			expect(field().value).toBe("17:30");
			expect(submitted()).toBe("17:30");
		});

		it("keeps an unfinished period after leaving the field and gives the picker no text", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="en" start="" timeFormat="12h" />);

			await user.type(field(), "5:30 P");
			await user.tab();
			await settle();

			expect(field().value).toBe("5:30P");
			expect(submitted()).toBe("");
			expect(instances[0]?.input.value).toBe("");
		});

		it.each([
			{ text: "5:30 PM CET", draft: "5:30 PM CET" },
			{ text: "05:30 PM CET", draft: "05:30 PM CET" },
			{ text: "5:30 PM - 6:00 PM", draft: "5:30 PM - 6:00 PM" },
			{ text: "8:00 - 17:00", draft: "8:00 - 17:00" },
			{ text: "08 - 17", draft: "08 - 17" },
			{ text: "1.5.26", draft: "1.5.26" },
			{ text: "5.12.", draft: "5.12." },
			{ text: "2026-12-25 17:30", draft: "2026-12-25 17:30" },
			{ text: " 5:30\n6:00\n", draft: "5:30 6:00" },
			{ text: "noon", draft: "noon" },
		])("shows a pasted $text and stores nothing", async ({ text, draft }) => {
			for (const timeFormat of ["24h", "12h"] as const) {
				for (const language of ["en", "tr"]) {
					const { unmount } = render(
						<DraftTimeInput language={language} start="09:00" timeFormat={timeFormat} />,
					);

					expect(paste(text)).toBe(false);
					await settle();

					expect(field().value).toBe(draft);
					expect(submitted()).toBe("");
					unmount();
				}
			}
		});

		it.each([
			{ timeFormat: "24h", shown: "17:30" },
			{ timeFormat: "12h", shown: "05:30" },
		] as const)(
			"stores a pasted time in the $timeFormat setting after the rest is deleted",
			async ({ timeFormat, shown }) => {
				const user = userEvent.setup();
				render(<DraftTimeInput language="en" start="09:00" timeFormat={timeFormat} />);
				paste("5:30 PM CET");
				await settle();

				await user.type(field(), "{Backspace}{Backspace}");
				expect(field().value).toBe("5:30 PM C");
				expect(submitted()).toBe("");
				await user.keyboard("{Backspace}");

				expect(field().value).toBe(shown);
				expect(submitted()).toBe("17:30");
			},
		);

		it.each([
			{ text: "17:30 CET", removed: 3, shown: "05:30", stored: "17:30" },
			{ text: "8.15 CET", removed: 3, shown: "08:15", stored: "08:15" },
		])(
			"reads $text without its last letters like a pasted time in the 12h setting",
			async ({ text, removed, shown, stored }) => {
				const user = userEvent.setup();
				render(<DraftTimeInput language="en" start="09:00" timeFormat="12h" />);
				paste(text);
				await user.type(field(), "{Backspace}".repeat(removed));
				await settle();

				expect(field().value).toBe(shown);
				expect(submitted()).toBe(stored);
			},
		);
		it("never reads part of a pasted date as the time while it is edited", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="en" start="09:00" timeFormat="24h" />);
			paste("2026-12-25 17:30");
			await settle();

			await user.type(field(), "{Backspace}");
			expect(field().value).toBe("2026-12-25 17:3");
			expect(submitted()).toBe("");
			await user.type(field(), "0");
			field().setSelectionRange(0, "2026-12-25 ".length);
			await user.keyboard("{Delete}");

			expect(field().value).toBe("17:30");
			expect(submitted()).toBe("17:30");
		});

		it("masks digits again after a draft is replaced or cleared", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="en" start="09:00" timeFormat="24h" />);
			paste("5:30 PM CET");
			await user.clear(field());
			expect(field().value).toBe("");
			await user.type(field(), "0800");

			expect(field().value).toBe("08:00");
			expect(submitted()).toBe("08:00");
		});

		it("replaces a draft when the picker confirms a time", async () => {
			const user = userEvent.setup();
			render(<DraftTimeInput language="en" start="09:00" timeFormat="24h" />);
			paste("2026-12-25 17:30");
			act(() => {
				instances[0]?.options.callbacks?.onConfirm?.({ hour: "14", minutes: "30" });
			});
			expect(field().value).toBe("14:30");

			await user.type(field(), "{Backspace}x0");
			expect(field().value).toBe("14:30");
			expect(submitted()).toBe("14:30");
		});
	});

	it("emits an empty string when clearing a populated time", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="24h"
				value="14:30"
				onChange={handleChange}
			/>,
		);

		fireEvent.change(screen.getByLabelText("Start time"), {
			target: { value: "" },
		});

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("");
		expect(handleChange.mock.calls[0]?.[0].currentTarget.value).toBe("");
	});

	it("emits normalized values from 12-hour typing and AM/PM state", () => {
		const handleChange = vi.fn();
		render(
			<TimeInput
				aria-label="Start time"
				timeFormat="12h"
				value=""
				onChange={handleChange}
			/>,
		);

		fireEvent.change(screen.getByLabelText("Start time"), {
			target: { value: "02:05" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Switch to PM" }));

		expect(handleChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				target: expect.objectContaining({ value: "14:05" }),
				currentTarget: expect.objectContaining({ value: "14:05" }),
			}),
		);
	});

	it("emits one change when toggling the period in StrictMode", () => {
		const handleChange = vi.fn();
		render(
			<StrictMode>
				<TimeInput
					aria-label="Start time"
					timeFormat="12h"
					defaultValue="02:05"
					onChange={handleChange}
				/>
			</StrictMode>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Switch to PM" }));

		expect(handleChange).toHaveBeenCalledTimes(1);
		expect(handleChange.mock.calls[0]?.[0].target.value).toBe("14:05");
	});

	it("appends the picker modal inside the component subtree", () => {
		render(
			<TimeInput aria-label="Start time" value="09:00" onChange={vi.fn()} />,
		);

		const modalRootSelector = instances[0]?.options.ui?.appendModalSelector;

		expect(modalRootSelector).toMatch(/^#time-input-/);
		expect(
			document
				.querySelector(modalRootSelector ?? "")
				?.contains(instances[0]?.input),
		).toBe(true);
	});
});
