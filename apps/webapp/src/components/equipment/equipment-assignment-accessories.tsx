"use client";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useId, useRef } from "react";
import {
	accessorySnapshots,
	type EquipmentAssignmentView,
	type EquipmentCondition,
} from "@/lib/organization/equipment/contracts";
import {
	accessoryChecklistError,
	checkedAccessories,
	firstError,
	ReceiptAccessoryChecklist,
	receiptAccessoryDrafts,
} from "./equipment-accessory-checklist";
import { conditionLabel } from "./equipment-copy";
import {
	ActualDateField,
	ConditionField,
	EquipmentFormPanel,
	NotesField,
	type SubmitHandover,
	useCommandIdentity,
} from "./equipment-handovers";
import { actualDateError } from "./equipment-handover-validation";
import { useEquipmentDates } from "./equipment-status";

/**
 * Equipment accessories on an assignment (#2170, ADR 0016): what went out with the
 * item, what came back and what is still owed. A missing accessory never holds the
 * item; it stays an outstanding return of the holder.
 */

/** How many accessory units an assignment still owes. */
export function owedAccessoryCount(assignment: Pick<EquipmentAssignmentView, "accessories">) {
	return assignment.accessories.reduce((sum, line) => sum + line.outstandingQuantity, 0);
}

/** "2 accessories owed", or nothing when none are. */
export function OwedAccessoriesText({
	assignment,
	className,
}: {
	assignment: Pick<EquipmentAssignmentView, "accessories">;
	className?: string;
}) {
	const { t } = useTranslate();
	const owed = owedAccessoryCount(assignment);
	if (!owed) return null;
	return (
		<span className={className}>
			{t(
				"settings.equipment.accessories.owedCount",
				"{count, plural, one {# accessory owed} other {# accessories owed}}",
				{ count: owed },
			)}
		</span>
	);
}

/** Each accessory line with how many were handed out and received, and how many are owed. */
export function AccessoryLines({
	accessories,
	label,
}: {
	accessories: EquipmentAssignmentView["accessories"];
	/** Names the list when no heading does, such as on the item page. */
	label?: string;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	const count = (value: number) => value.toLocaleString(locale);
	if (!accessories.length) return null;
	return (
		<ul aria-label={label} className="divide-y rounded-md border text-sm">
			{accessories.map((line) => (
				<li
					key={line.id}
					className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2"
				>
					<span className="min-w-0 break-words font-medium">{line.name}</span>
					<span className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
						<span>
							{line.quantity === line.issuedQuantity
								? t("settings.equipment.accessories.issued", "{count} handed out", {
										count: count(line.quantity),
									})
								: t(
										"settings.equipment.accessories.issuedCorrected",
										"{count} handed out ({recorded} recorded at handout)",
										{ count: count(line.quantity), recorded: count(line.issuedQuantity) },
									)}
						</span>
						<span>
							{t("settings.equipment.accessories.received", "{count} received", {
								count: count(line.receivedQuantity),
							})}
						</span>
						{line.lostQuantity > 0 ? (
							<span>
								{t("settings.equipment.accessories.lost", "{count} lost", {
									count: count(line.lostQuantity),
								})}
							</span>
						) : null}
						{line.waivedQuantity > 0 ? (
							<span>
								{t("settings.equipment.accessories.waived", "{count} return waived", {
									count: count(line.waivedQuantity),
								})}
							</span>
						) : null}
						{line.outstandingQuantity > 0 ? (
							<span className="font-medium text-foreground">
								{t("settings.equipment.accessories.owed", "{count} owed", {
									count: count(line.outstandingQuantity),
								})}
							</span>
						) : null}
					</span>
				</li>
			))}
		</ul>
	);
}
/** Each accessory handed out with the item, with how many came back and how many are owed. */
export function AssignmentAccessories({
	assignment,
	timezone,
}: {
	assignment: Pick<
		EquipmentAssignmentView,
		"accessories" | "accessoryReceipts" | "accessoryExceptions" | "corrections" | "returnRequired"
	>;
	timezone: string;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	const dates = useEquipmentDates(timezone);
	const headingId = useId();
	if (!assignment.accessories.length) return null;
	const count = (value: number) => value.toLocaleString(locale);
	const recorded = (actorName: string | null, recordedAt: string) =>
		` · ${actorName ?? t("settings.equipment.custody.removedActor", "Removed account")} · ${dates.instant(recordedAt)}`;
	// Accessory counts amended by corrections (#2171, #2173), with who and when.
	const amendments = (assignment.corrections ?? []).flatMap((correction) => {
		const before = accessorySnapshots(correction.before);
		return Object.entries(accessorySnapshots(correction.after)).map(([field, entry]) => ({
			correction,
			field,
			name: entry.name,
			before: before[field]?.quantity ?? 0,
			after: entry.quantity,
		}));
	});
	return (
		<section aria-labelledby={headingId} className="space-y-3">
			<h3 id={headingId} className="text-sm font-medium">
				{t("settings.equipment.accessories.handedOut", "Accessories handed out")}
			</h3>
			<AccessoryLines accessories={assignment.accessories} />
			{!assignment.returnRequired ? (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.equipment.accessories.keepHelp",
						"Issued to keep: the accessories are kept too.",
					)}
				</p>
			) : null}
			{assignment.accessoryExceptions.length ? (
				<ul
					aria-label={t("settings.equipment.accessories.decisions", "Accessory closures")}
					className="space-y-1 text-sm text-muted-foreground"
				>
					{assignment.accessoryExceptions.map((decision) => (
						<li key={decision.id} className="break-words">
							{decision.kind === "lost"
								? t("settings.equipment.accessories.lostLine", "{name} × {count} lost: {reason}", {
										name: decision.name,
										count: count(decision.quantity),
										reason: decision.reason,
									})
								: t(
										"settings.equipment.accessories.waivedLine",
										"{name} × {count} return waived: {reason}",
										{ name: decision.name, count: count(decision.quantity), reason: decision.reason },
									)}
							{decision.receivedQuantity > 0
								? ` · ${t("settings.equipment.accessories.recoveredCount", "{count} recovered", {
										count: count(decision.receivedQuantity),
									})}`
								: null}
							{recorded(decision.actorName, decision.recordedAt)}
						</li>
					))}
				</ul>
			) : null}
			{amendments.length ? (
				<ul
					aria-label={t("settings.equipment.accessories.amendments", "Accessory corrections")}
					className="space-y-1 text-sm text-muted-foreground"
				>
					{amendments.map(({ correction, field, name, before, after }) => (
						<li key={`${correction.id}:${field}`} className="break-words">
							{t(
								"settings.equipment.accessories.amendmentLine",
								"{name}: {before} → {after} corrected: {reason}",
								{
									name,
									before: String(before),
									after: String(after),
									reason: correction.reason,
								},
							)}
							{recorded(correction.actorName, correction.recordedAt)}
						</li>
					))}
				</ul>
			) : null}
			{assignment.accessoryReceipts.length ? (
				<ul className="space-y-1 text-sm text-muted-foreground">
					{assignment.accessoryReceipts.filter((receipt) => receipt.quantity > 0).map((receipt) => (
						<li key={receipt.id} className="break-words">
							{t(
								"settings.equipment.accessories.receiptLine",
								"{date}: {name} × {count} received ({condition})",
								{
									date: dates.date(receipt.actualDate),
									name: receipt.name,
									count: count(receipt.quantity),
									condition: conditionLabel(receipt.condition, t),
								},
							)}
							{receipt.actorName ? ` · ${receipt.actorName}` : null}
							{receipt.notes ? ` · ${receipt.notes}` : null}
						</li>
					))}
				</ul>
			) : null}
		</section>
	);
}

/**
 * Receive owed accessories on their own (#2170), such as a charger brought back after
 * the laptop. Same date, condition and self-receipt rules as an item receipt.
 */
export function ReceiveAccessoriesForm({
	assignment,
	today,
	timezone,
	submit,
	pending,
	onCancel,
}: {
	assignment: EquipmentAssignmentView;
	today: string;
	timezone: string;
	submit: SubmitHandover;
	pending: boolean;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const identity = useCommandIdentity();
	const element = useRef<HTMLFormElement>(null);
	const form = useForm({
		defaultValues: {
			actualDate: "",
			condition: "unknown" as EquipmentCondition,
			notes: "",
			accessories: receiptAccessoryDrafts(assignment),
		},
		onSubmitInvalid: () =>
			element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
		onSubmit: async ({ value }) => {
			const payload = {
				kind: "receive_accessories" as const,
				assignmentId: assignment.id,
				expectedRevision: assignment.revision,
				actualDate: value.actualDate,
				condition: value.condition,
				notes: value.notes,
				accessories: checkedAccessories(value.accessories).map(({ key, quantity }) => ({
					accessoryId: key,
					quantity,
				})),
			};
			await submit({ ...payload, requestId: identity(payload) });
		},
	});
	return (
		<EquipmentFormPanel
			element={element}
			pending={pending}
			onCancel={onCancel}
			onSubmit={() => void form.handleSubmit()}
			title={t("settings.equipment.accessories.receiveTitle", "Receive accessories")}
			description={
				<>
					<span translate="no">{assignment.identifier}</span> · {assignment.holderName} ·{" "}
					<span translate="no">{timezone}</span>
				</>
			}
			submitLabel={t("settings.equipment.accessories.receive", "Record accessory receipt")}
		>
			<form.Field
				name="accessories"
				validators={{
					onSubmit: ({ value }) =>
						accessoryChecklistError(value, t) ??
						(value.some((draft) => draft.checked)
							? undefined
							: t(
									"settings.equipment.accessories.noneTicked",
									"Tick at least one accessory that came back.",
								)),
				}}
			>
				{(field) => (
					<ReceiptAccessoryChecklist
						drafts={field.state.value}
						onChange={field.handleChange}
						disabled={pending}
						error={firstError(field.state.meta.errors)}
						returnRequired={assignment.returnRequired}
					/>
				)}
			</form.Field>
			<div className="grid gap-4 sm:grid-cols-2">
				<form.Field
					name="actualDate"
					validators={{ onSubmit: ({ value }) => actualDateError(value, today, t) }}
				>
					{(field) => <ActualDateField field={field} today={today} pending={pending} t={t} />}
				</form.Field>
				<form.Field name="condition">
					{(field) => (
						<ConditionField
							value={field.state.value}
							onChange={field.handleChange}
							disabled={pending}
							t={t}
						/>
					)}
				</form.Field>
			</div>
			<form.Field name="notes">
				{(field) => <NotesField field={field} pending={pending} t={t} />}
			</form.Field>
		</EquipmentFormPanel>
	);
}
