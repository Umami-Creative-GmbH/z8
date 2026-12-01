"use client";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import type {
	EquipmentAccessory,
	EquipmentAssignmentView,
} from "@/lib/organization/equipment/contracts";

/** One line of an accessory checklist (#2170, ADR 0016) while a form is being filled in. */
export interface AccessoryDraft {
	/** The accessory's name when handing out, its line id when receiving. */
	key: string;
	name: string;
	/** The most that may be ticked: the item's listed quantity, or what is still receivable. */
	maximum: number;
	checked: boolean;
	quantity: string;
	/** Receipt checklists only: the line as settled so far, shown beside it. */
	counts?: { issued: number; received: number; outstanding: number };
}

/** An item's accessory list as an unticked handout checklist. */
export function issueAccessoryDrafts(list: readonly EquipmentAccessory[]): AccessoryDraft[] {
	return list.map((accessory) => ({
		key: accessory.name,
		name: accessory.name,
		maximum: accessory.quantity,
		checked: false,
		quantity: String(accessory.quantity),
	}));
}

/**
 * An assignment's accessories as an unticked receipt checklist: every line with its
 * handed-out, received and owed counts; a line with nothing left to receive cannot be ticked.
 */
export function receiptAccessoryDrafts(
	assignment: Pick<EquipmentAssignmentView, "accessories">,
): AccessoryDraft[] {
	return assignment.accessories.map((line) => ({
		key: line.id,
		name: line.name,
		maximum: line.receivableQuantity,
		checked: false,
		quantity: String(line.receivableQuantity),
		counts: {
			// As corrected (#2171): what the settlement accounts for.
			issued: line.quantity,
			received: line.receivedQuantity,
			outstanding: line.outstandingQuantity,
		},
	}));
}

/**
 * A transfer's issue checklist (#2173): one line per accessory ticked as handed back,
 * capped by its handed-back count. Lines start ticked with that count; staff may lower
 * them. `previous` keeps what staff already changed while the receipt is edited.
 */
export function passOnAccessoryDrafts(
	handedBack: readonly AccessoryDraft[],
	previous: readonly AccessoryDraft[],
): AccessoryDraft[] {
	return handedBack
		.filter((draft) => draft.checked)
		.map((draft) => {
			const count = /^\d+$/.test(draft.quantity.trim()) ? Number(draft.quantity) : 0;
			const maximum = Math.min(count, draft.maximum);
			const edited = previous.find((line) => line.key === draft.name);
			return {
				key: draft.name,
				name: draft.name,
				maximum,
				checked: edited?.checked ?? true,
				quantity: edited?.quantity ?? String(maximum),
			};
		});
}

/**
 * The passed-on lines staff changed, kept as overrides for `passOnAccessoryDrafts`.
 * Lines they never touched are left out, so they keep following the handed-back counts.
 */
export function editedPassOnLines(
	overrides: readonly AccessoryDraft[],
	shown: readonly AccessoryDraft[],
	next: readonly AccessoryDraft[],
): AccessoryDraft[] {
	const edited = next.filter((line) => {
		const before = shown.find((draft) => draft.key === line.key);
		return !before || before.checked !== line.checked || before.quantity !== line.quantity;
	});
	return [
		...overrides.filter((line) => !edited.some((draft) => draft.key === line.key)),
		...edited,
	];
}

export function accessoryChecklistError(
	drafts: readonly AccessoryDraft[],
	t: ReturnType<typeof useTranslate>["t"],
) {
	const invalid = drafts.find(
		(draft) =>
			draft.checked &&
			(!/^\d+$/.test(draft.quantity.trim()) ||
				Number(draft.quantity) < 1 ||
				Number(draft.quantity) > draft.maximum),
	);
	return invalid
		? t(
				"settings.equipment.accessories.countInvalid",
				"Enter a whole number from 1 to {maximum} for {name}.",
				{ maximum: invalid.maximum, name: invalid.name },
			)
		: undefined;
}

/** The ticked lines with their counts. */
export function checkedAccessories(drafts: readonly AccessoryDraft[]) {
	return drafts
		.filter((draft) => draft.checked)
		.map((draft) => ({ key: draft.key, quantity: Number(draft.quantity) }));
}

/** A form field's first error as text, if any. */
export function firstError(errors: readonly unknown[]) {
	const [error] = errors;
	return typeof error === "string" ? error : undefined;
}

/**
 * Tick each accessory that actually changes hands and confirm how many. Lines start
 * unticked so staff consciously confirm what goes out or comes back.
 */
export function AccessoryChecklist({
	legend,
	help,
	limitLabel,
	drafts,
	onChange,
	disabled,
	error,
}: {
	legend: string;
	help?: string;
	/** "of 2 listed", "of 1 outstanding"… for one line. */
	limitLabel: (draft: AccessoryDraft) => string;
	drafts: readonly AccessoryDraft[];
	onChange: (drafts: AccessoryDraft[]) => void;
	disabled: boolean;
	error?: string;
}) {
	const { t } = useTranslate();
	const errorId = useId();
	if (!drafts.length) return null;
	const update = (index: number, change: Partial<AccessoryDraft>) =>
		onChange(drafts.map((draft, at) => (at === index ? { ...draft, ...change } : draft)));
	return (
		<fieldset
			disabled={disabled}
			aria-describedby={error ? errorId : undefined}
			className="min-w-0 space-y-2 rounded-md border p-3"
		>
			<legend className="px-1 text-sm font-medium">{legend}</legend>
			{help ? <p className="text-sm text-muted-foreground">{help}</p> : null}
			<ul className="space-y-2">
				{drafts.map((draft, index) => (
					<li key={draft.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
						<label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
							<input
								type="checkbox"
								name={`accessories.${index}.checked`}
								checked={draft.checked}
								disabled={disabled || draft.maximum < 1}
								onChange={(event) => update(index, { checked: event.target.checked })}
							/>
							<span className="min-w-0 break-words">{draft.name}</span>
						</label>
						<span className="flex items-center gap-2 text-sm text-muted-foreground">
							<Input
								name={`accessories.${index}.quantity`}
								inputMode="numeric"
								autoComplete="off"
								aria-label={t("settings.equipment.accessories.countOf", "Count of {name}", {
									name: draft.name,
								})}
								aria-invalid={draft.checked && !!error ? true : undefined}
								className="h-8 w-16 tabular-nums"
								value={draft.quantity}
								disabled={disabled || !draft.checked || draft.maximum < 1}
								onChange={(event) => update(index, { quantity: event.target.value })}
							/>
							<span className="tabular-nums">{limitLabel(draft)}</span>
						</span>
					</li>
				))}
			</ul>
			{error ? (
				<p id={errorId} role="alert" className="text-sm text-destructive">
					{error}
				</p>
			) : null}
		</fieldset>
	);
}

/** The handout checklist: the item's list, unticked. */
export function IssueAccessoryChecklist(props: {
	drafts: readonly AccessoryDraft[];
	onChange: (drafts: AccessoryDraft[]) => void;
	disabled: boolean;
	error?: string;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	return (
		<AccessoryChecklist
			legend={t("settings.equipment.accessories.issueLegend", "Accessories handed out")}
			help={t(
				"settings.equipment.accessories.issueHelp",
				"Tick what actually goes out with the item. Unticked accessories stay with the organization.",
			)}
			limitLabel={(draft) =>
				t("settings.equipment.accessories.listed", "of {count} listed", {
					count: draft.maximum.toLocaleString(locale),
				})
			}
			{...props}
		/>
	);
}

/** One accessory line's amended count in a correction form (#2173), zero included. */
export interface AccessoryCountDraft {
	/** The accessory line's id. */
	key: string;
	/** On an item recovery, the decision this row was recovered against (#2171). */
	exceptionId?: string;
	name: string;
	maximum: number;
	quantity: string;
}

const countInvalid = (draft: AccessoryCountDraft) =>
	!/^\d+$/.test(draft.quantity.trim()) || Number(draft.quantity) > draft.maximum;

export function accessoryCountError(
	drafts: readonly AccessoryCountDraft[],
	t: ReturnType<typeof useTranslate>["t"],
) {
	const invalid = drafts.find(countInvalid);
	return invalid
		? t(
				"settings.equipment.accessories.amendedCountInvalid",
				"Enter a whole number from 0 to {maximum} for {name}.",
				{ maximum: invalid.maximum, name: invalid.name },
			)
		: undefined;
}

/** Amended accessory counts, one number per line, for a correction form. */
export function AccessoryCountFields({
	legend,
	help,
	drafts,
	onChange,
	disabled,
	error,
}: {
	legend: string;
	help?: string;
	drafts: readonly AccessoryCountDraft[];
	onChange: (drafts: AccessoryCountDraft[]) => void;
	disabled: boolean;
	error?: string;
}) {
	const errorId = useId();
	const inputId = useId();
	if (!drafts.length) return null;
	return (
		<fieldset
			disabled={disabled}
			aria-describedby={error ? errorId : undefined}
			className="min-w-0 space-y-2 rounded-md border p-3"
		>
			<legend className="px-1 text-sm font-medium">{legend}</legend>
			{help ? <p className="text-sm text-muted-foreground">{help}</p> : null}
			<ul className="space-y-2">
				{drafts.map((draft, index) => (
					<li key={`${draft.key}:${draft.exceptionId ?? ""}`} className="flex items-center gap-3">
						<label htmlFor={`${inputId}-${index}`} className="min-w-0 flex-1 break-words text-sm">
							{draft.name}
						</label>
						<Input
							id={`${inputId}-${index}`}
							name={`accessories.${index}.quantity`}
							inputMode="numeric"
							autoComplete="off"
							aria-invalid={error && countInvalid(draft) ? true : undefined}
							className="h-8 w-16 tabular-nums"
							value={draft.quantity}
							onChange={(event) =>
								onChange(
									drafts.map((line, at) =>
										at === index ? { ...line, quantity: event.target.value } : line,
									),
								)
							}
						/>
					</li>
				))}
			</ul>
			{error ? (
				<p id={errorId} role="alert" className="text-sm text-destructive">
					{error}
				</p>
			) : null}
		</fieldset>
	);
}

/** A transfer's issue checklist: what was handed back, ticked, at most that many each. */
export function PassOnAccessoryChecklist(props: {
	drafts: readonly AccessoryDraft[];
	onChange: (drafts: AccessoryDraft[]) => void;
	disabled: boolean;
	error?: string;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	return (
		<AccessoryChecklist
			legend={t("settings.equipment.accessories.passOnLegend", "Accessories passed on")}
			help={t(
				"settings.equipment.accessories.passOnHelp",
				"The new holder gets what was handed back. Untick or lower what stays with the organization.",
			)}
			limitLabel={(draft) =>
				t("settings.equipment.accessories.handedBack", "of {count} handed back", {
					count: draft.maximum.toLocaleString(locale),
				})
			}
			{...props}
		/>
	);
}

/**
 * The receipt checklist, shared by the item receipt and the later accessory receipt.
 * Its wording follows the assignment's return terms: issued to keep owes nothing.
 */
export function ReceiptAccessoryChecklist({
	returnRequired,
	...props
}: {
	returnRequired: boolean;
	drafts: readonly AccessoryDraft[];
	onChange: (drafts: AccessoryDraft[]) => void;
	disabled: boolean;
	error?: string;
	help?: string;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	const count = (value: number) => value.toLocaleString(locale);
	return (
		<AccessoryChecklist
			legend={t("settings.equipment.accessories.receivedLegend", "Accessories received")}
			limitLabel={(draft) => {
				const counts = draft.counts;
				if (!counts) return "";
				const parts = [
					t("settings.equipment.accessories.issued", "{count} handed out", {
						count: count(counts.issued),
					}),
					t("settings.equipment.accessories.received", "{count} received", {
						count: count(counts.received),
					}),
				];
				// Already back in full: nothing left to tick, so the help text does not apply.
				if (counts.received >= counts.issued)
					parts.push(t("settings.equipment.accessories.allReceived", "all received"));
				if (!returnRequired && counts.issued > counts.received)
					parts.push(
						t("settings.equipment.accessories.kept", "{count} kept", {
							count: count(counts.issued - counts.received),
						}),
					);
				if (returnRequired && counts.outstanding > 0)
					parts.push(
						t("settings.equipment.accessories.owed", "{count} owed", {
							count: count(counts.outstanding),
						}),
					);
				return parts.join(" · ");
			}}
			{...props}
		/>
	);
}
