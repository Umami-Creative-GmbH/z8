"use client";

import { IconClock } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import type * as React from "react";
import {
	startTransition,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { TimepickerUI } from "timepicker-ui";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Button } from "@/components/ui/button";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";
import {
	getDayPeriodLabels,
	normalizeTimeFormat,
	type TimeFormat,
	timeFormatToPickerType,
} from "@/lib/user-preferences/time-format";
import { cn } from "@/lib/utils";
import { parsePastedTime, startsLikePeriod } from "./parse-pasted-time";
import { useTimePickerLabels } from "./use-time-picker-labels";

type TimeInputProps = Omit<
	React.ComponentProps<"input">,
	"readOnly" | "type"
> & {
	timeFormat?: TimeFormat | string | null;
};

type PickerConfirmData = {
	hour?: string | null;
	minutes?: string | null;
	type?: string | null;
};

/** Internal and in the picker's data; users see `getDayPeriodLabels` instead. */
type Period = "AM" | "PM";

function createChangeEvent(value: string): React.ChangeEvent<HTMLInputElement> {
	const changeTarget = { value } as HTMLInputElement;
	return {
		currentTarget: changeTarget,
		target: changeTarget,
		type: "change",
	} as React.ChangeEvent<HTMLInputElement>;
}

function getPeriodFromTime(
	value: string | number | readonly string[] | undefined,
): Period {
	if (typeof value !== "string") {
		return "AM";
	}

	const match = /^(\d{2}):(\d{2})$/.exec(value);
	if (!match) {
		return "AM";
	}

	return Number(match[1]) >= 12 ? "PM" : "AM";
}

function formatTimeForMaskedInput(
	value: string | number | readonly string[] | undefined,
	timeFormat: TimeFormat,
): string | number | readonly string[] | undefined {
	if (typeof value !== "string") {
		return value;
	}

	const match = /^(\d{2}):(\d{2})$/.exec(value);
	if (!match) {
		return value;
	}

	const hour = Number(match[1]);
	const minute = Number(match[2]);
	if (hour > 23 || minute > 59) {
		return value;
	}

	if (timeFormat === "24h") {
		return value;
	}

	const displayHour = hour % 12 || 12;
	return `${displayHour.toString().padStart(2, "0")}:${match[2]}`;
}

/**
 * The typed text as an `HH:mm` draft. A colon separates the hour from the minutes, so `8:00` and
 * the `:00` left while replacing an hour stay as they are. Without one, the first two digits are
 * the hour.
 */
function formatTypedTimeInput(value: string): string {
	const colon = value.indexOf(":");
	if (colon !== -1) {
		const hour = value.slice(0, colon).replace(/\D/g, "");
		const minutes = value.slice(colon).replace(/\D/g, "").slice(0, 2);
		if (hour.length <= 2 && (hour || minutes)) return `${hour}:${minutes}`;
	}

	const digits = value.replace(/\D/g, "").slice(0, 4);

	if (digits.length <= 2) {
		return digits;
	}

	return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

/**
 * Text that goes on after a time, as in `5:30P`, or that a sign makes a range or date, as in `08-`
 * or `12/`. Letters inside an unfinished time are slips and stay dropped, and so does the comma
 * of a German keypad (`08,30`).
 */
const MORE_THAN_TIME = /^\s*(?:(?:\d{1,2}[:.]\d{2}|\d{4}).*\p{L}|\d.*[^\p{L}\d\s:.,])/u;

/** Digits with at most one separator, whole or partial, such as `14:3`. The mask reads these. */
const PLAIN_TIME = /^\s*(?:\d{0,4}|\d{0,2}[:.]\d{0,2})\s*$/;

/** Whether text says something the mask would drop, so that it could read a different time. */
function isMoreThanPlainTime(text: string): boolean {
	return !PLAIN_TIME.test(text) && /[\d\p{L}]/u.test(text);
}

/** `8:00` as `08:00`; anything else unchanged. */
function padHour(displayValue: string): string {
	return /^\d:\d{2}$/.test(displayValue) ? `0${displayValue}` : displayValue;
}

function parseMaskedTime(
	value: string,
	timeFormat: TimeFormat,
	period: Period,
): string | null {
	const match = /^(\d{1,2}):(\d{2})$/.exec(value);
	if (!match) {
		return null;
	}

	const hour = Number(match[1]);
	const minutes = Number(match[2]);
	const validHour =
		timeFormat === "12h" ? hour >= 1 && hour <= 12 : hour >= 0 && hour <= 23;
	if (!validHour || minutes < 0 || minutes > 59) {
		return null;
	}

	const storedHour =
		timeFormat === "12h"
			? period === "PM"
				? hour === 12
					? 12
					: hour + 12
				: hour === 12
					? 0
					: hour
			: hour;

	return `${storedHour.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

function normalizePickerConfirmTime(
	data: PickerConfirmData,
	timeFormat: TimeFormat,
): string | null {
	if (!data.hour || !data.minutes) {
		return null;
	}

	const hour = Number(data.hour);
	const minutes = Number(data.minutes);
	if (
		!Number.isInteger(hour) ||
		!Number.isInteger(minutes) ||
		minutes < 0 ||
		minutes > 59
	) {
		return null;
	}

	const storedHour =
		timeFormat === "12h" && (data.type === "AM" || data.type === "PM")
			? data.type === "PM"
				? hour === 12
					? 12
					: hour + 12
				: hour === 12
					? 0
					: hour
			: hour;

	if (storedHour < 0 || storedHour > 23) {
		return null;
	}

	return `${storedHour.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

function TimeInput({
	className,
	onChange,
	value,
	defaultValue,
	timeFormat,
	...props
}: TimeInputProps) {
	const { t } = useTranslate();
	const dayPeriods = getDayPeriodLabels(useFormattingLocale());
	// Compared as text, so the picker is recreated only when a label really changes.
	const pickerLabels = JSON.stringify(useTimePickerLabels(dayPeriods));
	const inputRef = useRef<HTMLInputElement>(null);
	const pickerAnchorRef = useRef<HTMLInputElement>(null);
	const onChangeRef = useRef(onChange);
	const lastEmittedValueRef = useRef<string | null>(null);
	const modalRootId = `time-input-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const contextTimeFormat = useTimeFormat();
	const pickerFormat = normalizeTimeFormat(timeFormat ?? contextTimeFormat);
	const previousPickerFormatRef = useRef(pickerFormat);
	const [displayValue, setDisplayValue] = useState(() =>
		formatTimeForMaskedInput(value ?? defaultValue, pickerFormat),
	);
	const [period, setPeriod] = useState<Period>(() =>
		getPeriodFromTime(value ?? defaultValue),
	);
	/** The field shows text as entered, unmasked, because it is not one whole time. */
	const [isDraft, setIsDraft] = useState(false);
	const shownRef = useRef({ displayValue, period });
	// The picker parses this value, so its period stays AM or PM in every language.
	const pickerAnchorValue =
		typeof displayValue !== "string" || displayValue === "" || isDraft
			? ""
			: pickerFormat === "12h"
				? `${padHour(displayValue)} ${period}`
				: padHour(displayValue);

	useLayoutEffect(() => {
		onChangeRef.current = onChange;
		shownRef.current = { displayValue, period };
	}, [onChange, displayValue, period]);

	const emitChange = (value: string) => {
		if (lastEmittedValueRef.current === value) {
			return;
		}

		lastEmittedValueRef.current = value;
		onChangeRef.current?.(createChangeEvent(value));
	};

	useEffect(() => {
		const formatChanged = previousPickerFormatRef.current !== pickerFormat;
		previousPickerFormatRef.current = pickerFormat;
		if (value === undefined) {
			return;
		}

		// A parent echo acknowledges the canonical value, not a replacement draft.
		// In particular, an invalid draft emits "" but must retain its text and period.
		if (value === lastEmittedValueRef.current) {
			if (!formatChanged) return;
			// The other format changes how a time looks, but not text that is none in either. Text that
			// becomes a time only now is cleared, because it would look saved.
			const shown = shownRef.current;
			const isTime =
				typeof shown.displayValue === "string" &&
				parseMaskedTime(shown.displayValue, pickerFormat, shown.period) !== null;
			if (value === "" && !isTime) return;
		}

		lastEmittedValueRef.current = null;
		const nextDisplayValue = formatTimeForMaskedInput(value, pickerFormat);
		const nextPeriod = getPeriodFromTime(value);
		const timeout = window.setTimeout(() => {
			setDisplayValue(nextDisplayValue);
			setPeriod(nextPeriod);
			setIsDraft(false);
		}, 0);

		return () => window.clearTimeout(timeout);
	}, [pickerFormat, value]);

	useEffect(() => {
		const emitPickerChange = (value: string) => {
			if (lastEmittedValueRef.current === value) {
				return;
			}

			lastEmittedValueRef.current = value;
			onChangeRef.current?.(createChangeEvent(value));
		};

		if (!pickerAnchorRef.current) {
			return;
		}

		const picker = new TimepickerUI(pickerAnchorRef.current, {
			clock: {
				type: timeFormatToPickerType(pickerFormat),
			},
			ui: {
				appendModalSelector: `#${modalRootId}`,
				editable: false,
			},
			labels: JSON.parse(pickerLabels),
			callbacks: {
				onConfirm: (data) => {
					const nextValue = normalizePickerConfirmTime(data, pickerFormat);
					if (!nextValue) {
						return;
					}

					startTransition(() => {
						setDisplayValue(formatTimeForMaskedInput(nextValue, pickerFormat));
						setPeriod(getPeriodFromTime(nextValue));
						setIsDraft(false);
					});
					emitPickerChange(nextValue);
				},
			},
		});

		picker.create();

		return () => picker.destroy({ keepInputValue: true });
	}, [modalRootId, pickerFormat, pickerLabels]);

	function readWholeTime(text: string): string | null {
		return parsePastedTime(text, {
			timeFormat: pickerFormat,
			currentPeriod: period,
			labels: dayPeriods,
		});
	}

	function showWholeTime(time: string) {
		setDisplayValue(formatTimeForMaskedInput(time, pickerFormat));
		setPeriod(getPeriodFromTime(time));
		setIsDraft(false);
		emitChange(time);
	}

	/** Keeps the text visible as entered and stores nothing, rather than a time it does not say. */
	function showDraft(text: string) {
		setDisplayValue(text);
		setIsDraft(true);
		emitChange("");
	}

	/**
	 * Typing is masked until it goes beyond a time or a period starts the text. From then on the
	 * text is a draft, until it is one whole time or a plain partial one.
	 */
	function handleTextChange(nextRawDisplayValue: string) {
		if (
			isDraft ||
			MORE_THAN_TIME.test(nextRawDisplayValue) ||
			startsLikePeriod(nextRawDisplayValue, dayPeriods)
		) {
			const wholeTime = readWholeTime(nextRawDisplayValue);
			if (wholeTime) return showWholeTime(wholeTime);
			if (!PLAIN_TIME.test(nextRawDisplayValue)) return showDraft(nextRawDisplayValue);
		}
		setIsDraft(false);
		const nextDisplayValue = formatTypedTimeInput(nextRawDisplayValue);
		setDisplayValue(nextDisplayValue);
		const nextValue = parseMaskedTime(nextDisplayValue, pickerFormat, period);
		emitChange(nextValue ?? "");
	}

	/** Two digits only after leaving the field; padding while typing would block replacing a digit. */
	function handleBlur(event: React.FocusEvent<HTMLInputElement>) {
		if (typeof displayValue === "string" && parseMaskedTime(displayValue, pickerFormat, period)) {
			setDisplayValue(padHour(displayValue));
		}
		props.onBlur?.(event);
	}

	/**
	 * A pasted whole time replaces the field and sets the period. A plain partial time is masked like
	 * typing; any other text replaces the field as a draft.
	 */
	function handlePaste(event: React.ClipboardEvent<HTMLInputElement>) {
		props.onPaste?.(event);
		if (event.defaultPrevented || props.disabled) return;

		// The field has one line, so line breaks become spaces.
		const text = event.clipboardData.getData("text").replace(/\s+/g, " ").trim();
		const pastedTime = readWholeTime(text);
		if (!pastedTime && !isMoreThanPlainTime(text)) return;

		event.preventDefault();
		if (pastedTime) showWholeTime(pastedTime);
		else showDraft(text);
	}

	function handlePeriodToggle() {
		const nextPeriod = period === "AM" ? "PM" : "AM";
		setPeriod(nextPeriod);
		if (typeof displayValue === "string") {
			const nextValue = parseMaskedTime(displayValue, pickerFormat, nextPeriod);
			if (nextValue) {
				emitChange(nextValue);
			}
		}
	}

	return (
		<div className="contents" id={modalRootId}>
			<div
				className={cn(
					"flex h-9 w-full min-w-0 overflow-hidden rounded-md border border-input bg-card shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30",
					"has-[[aria-invalid=true]]:border-destructive has-[[aria-invalid=true]]:ring-destructive/20 dark:has-[[aria-invalid=true]]:ring-destructive/40",
					props.disabled && "cursor-not-allowed opacity-50",
					className,
				)}
				data-slot="time-input"
			>
				<input
					{...props}
					aria-invalid={props["aria-invalid"]}
					autoComplete={props.autoComplete ?? "off"}
					className="min-w-0 flex-1 border-0 bg-transparent px-3 py-1 text-base outline-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm"
					data-slot="time-input-field"
					inputMode={props.inputMode ?? "numeric"}
					onBlur={handleBlur}
					onChange={(event) => handleTextChange(event.currentTarget.value)}
					onPaste={handlePaste}
					ref={inputRef}
					type="text"
					value={typeof displayValue === "string" ? displayValue : ""}
				/>
				{pickerFormat === "12h" ? (
					<Button
						aria-label={t(
							"common.timeInput.switchPeriod",
							"Switch to {period}",
							{ period: period === "AM" ? dayPeriods.PM : dayPeriods.AM },
						)}
						className="h-full rounded-none border-y-0 border-l border-r-0 px-2.5 shadow-none"
						disabled={props.disabled}
						onClick={handlePeriodToggle}
						type="button"
						variant="ghost"
					>
						{dayPeriods[period]}
					</Button>
				) : null}
				<Button
					aria-label={t("common.timeInput.openTimePicker", "Open time picker")}
					className="h-full rounded-none border-y-0 border-l border-r-0 px-2.5 shadow-none"
					disabled={props.disabled}
					onClick={() => pickerAnchorRef.current?.click()}
					type="button"
					variant="ghost"
				>
					<IconClock aria-hidden="true" />
				</Button>
			</div>
			<input
				aria-hidden="true"
				className="hidden"
				readOnly
				ref={pickerAnchorRef}
				tabIndex={-1}
				type="text"
				value={pickerAnchorValue}
			/>
		</div>
	);
}

export { TimeInput };
