"use client";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useRef } from "react";
import {
	TFormControl,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { Textarea } from "@/components/ui/textarea";
import {
	comparePlainDates,
	parseInstant,
	parsePlainDate,
} from "@/lib/datetime/temporal-core";
import type {
	EquipmentAccessoryExceptionView,
	EquipmentAssignmentView,
	EquipmentCondition,
	EquipmentExceptionView,
} from "@/lib/organization/equipment/contracts";
import {
	AccessoryChecklist,
	type AccessoryDraft,
	accessoryChecklistError,
	checkedAccessories,
	firstError,
} from "./equipment-accessory-checklist";
import {
	actualDateError,
	quantityError,
} from "./equipment-handover-validation";

/** Owed accessory lines as an unticked closure checklist, each capped by what is still owed. */
function closureAccessoryDrafts(
	assignment: Pick<EquipmentAssignmentView, "accessories">,
): AccessoryDraft[] {
	return assignment.accessories
		.filter((line) => line.outstandingQuantity > 0)
		.map((line) => ({
			key: line.id,
			name: line.name,
			maximum: line.outstandingQuantity,
			checked: false,
			quantity: String(line.outstandingQuantity),
		}));
}
import {
	ActualDateField,
	ConditionField,
	EquipmentFormPanel,
	equipmentSelectClass,
	NotesField,
	QuantityField,
	type SubmitHandover,
	useCommandIdentity,
} from "./equipment-handovers";

interface ExceptionFormActions {
	assignment: EquipmentAssignmentView;
	pending: boolean;
	submit: SubmitHandover;
	onCancel: () => void;
}

export function CloseReturnForm({
	assignment,
	pending,
	submit,
	onCancel,
}: ExceptionFormActions) {
	const { t } = useTranslate();
	const locale = useLocale();
	const identity = useCommandIdentity();
	const element = useRef<HTMLFormElement>(null);
	// The item or quantity can be closed while it is still owed; owed accessories line by line (#2171).
	const itemOwed = assignment.outstandingQuantity > 0;
	const form = useForm({
		defaultValues: {
			outcome: "lost" as "lost" | "waived",
			closeItem: itemOwed,
			quantity: "1",
			accessories: closureAccessoryDrafts(assignment),
			reason: "",
		},
		onSubmitInvalid: () =>
			element.current
				?.querySelector<HTMLElement>('[aria-invalid="true"]')
				?.focus(),
		onSubmit: async ({ value }) => {
			const accessories = checkedAccessories(value.accessories).map(({ key, quantity }) => ({
				accessoryId: key,
				quantity,
			}));
			const payload = {
				kind: "close_return" as const,
				assignmentId: assignment.id,
				expectedRevision: assignment.revision,
				outcome: value.outcome,
				...(value.closeItem ? { quantity: Number(value.quantity) } : {}),
				...(accessories.length ? { accessories } : {}),
				reason: value.reason.trim(),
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
			title={t(
				"settings.equipment.exception.closeTitle",
				"Close required return",
			)}
			description={
				<>
					<span translate="no">{assignment.identifier}</span> ·{" "}
					{assignment.holderName}
				</>
			}
			submitLabel={t("settings.equipment.exception.save", "Record closure")}
		>
			<p className="text-sm text-muted-foreground">
				{t(
					"settings.equipment.exception.closeHelp",
					"Lost or waived quantities close the return obligation without recording physical receipt. The equipment stays in custody until actually received.",
				)}
			</p>
			<fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
				<form.Field name="outcome">
					{(field) => (
						<TFormItem>
							<TFormLabel required>
								{t("settings.equipment.exception.outcome", "Outcome")}
							</TFormLabel>
							<TFormControl>
								<select
									className={equipmentSelectClass}
									aria-label={t(
										"settings.equipment.exception.outcome",
										"Outcome",
									)}
									name={field.name}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) =>
										field.handleChange(
											e.target.value === "lost" ? "lost" : "waived",
										)
									}
								>
									<option value="lost">
										{t("settings.equipment.exception.lost", "Lost")}
									</option>
									<option value="waived">
										{t("settings.equipment.exception.waived", "Return waived")}
									</option>
								</select>
							</TFormControl>
						</TFormItem>
					)}
				</form.Field>
				<form.Subscribe selector={(s) => s.values.closeItem}>
					{(closeItem) =>
						closeItem ? (
							<form.Field
								name="quantity"
								validators={{
									onSubmit: ({ value }) =>
										quantityError(value, t) ??
										(Number(value) > assignment.outstandingQuantity
											? t(
													"settings.equipment.exception.quantityExcess",
													"Quantity exceeds the remaining balance for this action.",
												)
											: undefined),
								}}
							>
								{(field) => (
									<QuantityField
										field={field}
										maximum={assignment.outstandingQuantity}
										pending={pending}
										t={t}
									/>
								)}
							</form.Field>
						) : null
					}
				</form.Subscribe>
			</fieldset>
			{itemOwed && assignment.accessories.some((line) => line.outstandingQuantity > 0) ? (
				<form.Field name="closeItem">
					{(field) => (
						<label className="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								name={field.name}
								checked={field.state.value}
								disabled={pending}
								onChange={(e) => field.handleChange(e.target.checked)}
							/>
							{t("settings.equipment.accessories.closeItem", "Close the item ({identifier})", {
								identifier: assignment.identifier,
							})}
						</label>
					)}
				</form.Field>
			) : null}
			<form.Field
				name="accessories"
				validators={{
					onSubmit: ({ value, fieldApi }) =>
						accessoryChecklistError(value, t) ??
						(fieldApi.form.getFieldValue("closeItem") || value.some((draft) => draft.checked)
							? undefined
							: t(
									"settings.equipment.accessories.closeNothing",
									"Tick the item or at least one owed accessory to close.",
								)),
				}}
			>
				{(field) => (
					<AccessoryChecklist
						legend={t(
							"settings.equipment.accessories.closeLegend",
							"Owed accessories to close",
						)}
						limitLabel={(draft) =>
							t("settings.equipment.accessories.owed", "{count} owed", {
								count: draft.maximum.toLocaleString(locale),
							})
						}
						drafts={field.state.value}
						onChange={field.handleChange}
						disabled={pending}
						error={firstError(field.state.meta.errors)}
					/>
				)}
			</form.Field>
			<form.Field
				name="reason"
				validators={{
					onSubmit: ({ value }) =>
						!value.trim()
							? t(
									"settings.equipment.exception.reasonRequired",
									"Enter a reason for closing this return.",
								)
							: undefined,
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel required>
							{t("settings.equipment.exception.reason", "Reason")}
						</TFormLabel>
						<TFormControl hasError={field.state.meta.errors.length > 0}>
							<Textarea
								autoComplete="off"
								name={field.name}
								value={field.state.value}
								onChange={(e) => field.handleChange(e.target.value)}
								onBlur={field.handleBlur}
								maxLength={4000}
								disabled={pending}
							/>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
		</EquipmentFormPanel>
	);
}

export function ReceiveExceptionForm({
	assignment,
	exception,
	today,
	timezone,
	pending,
	submit,
	onCancel,
}: ExceptionFormActions & {
	/** The item's decision, or an accessory line's (#2171). */
	exception: EquipmentExceptionView | EquipmentAccessoryExceptionView;
	today: string;
	timezone: string;
}) {
	const { t } = useTranslate();
	const identity = useCommandIdentity();
	const element = useRef<HTMLFormElement>(null);
	const maximum = exception.receivableQuantity;
	const accessory = "accessoryId" in exception ? exception : null;
	const form = useForm({
		defaultValues: {
			quantity: "1",
			actualDate: "",
			condition: "unknown" as EquipmentCondition,
			notes: "",
		},
		onSubmitInvalid: () =>
			element.current
				?.querySelector<HTMLElement>('[aria-invalid="true"]')
				?.focus(),
		onSubmit: async ({ value }) => {
			const evidence = {
				kind: "receive_exception" as const,
				assignmentId: assignment.id,
				expectedRevision: assignment.revision,
				actualDate: value.actualDate,
				condition: value.condition,
				notes: value.notes,
			};
			const payload = accessory
				? {
						...evidence,
						accessories: [{ exceptionId: accessory.id, quantity: Number(value.quantity) }],
					}
				: { ...evidence, exceptionId: exception.id, quantity: Number(value.quantity) };
			await submit({ ...payload, requestId: identity(payload) });
		},
	});
	return (
		<EquipmentFormPanel
			element={element}
			pending={pending}
			onCancel={onCancel}
			onSubmit={() => void form.handleSubmit()}
			title={
				exception.kind === "lost"
					? t(
							"settings.equipment.exception.recoveryTitle",
							"Recover lost equipment",
						)
					: t(
							"settings.equipment.exception.waivedReceiptTitle",
							"Receive waived equipment",
						)
			}
			description={
				<>
					<span translate="no">{assignment.identifier}</span>
					{accessory ? ` · ${accessory.name}` : null} · {assignment.holderName} ·{" "}
					<span translate="no">{timezone}</span>
				</>
			}
			submitLabel={
				exception.kind === "lost"
					? t(
							"settings.equipment.exception.confirmRecovery",
							"Confirm recovery",
						)
					: t(
							"settings.equipment.exception.confirmWaivedReceipt",
							"Confirm waived receipt",
						)
			}
		>
			<p className="whitespace-pre-wrap text-sm">{exception.reason}</p>
			<p className="text-sm text-muted-foreground">
				{t(
					"settings.equipment.exception.recoveryHelp",
					"Record actual receipt linked to this decision. Its reason and original quantity remain in history. Damaged items require separate clearance before reissue.",
				)}
			</p>
			<fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
				<form.Field
					name="quantity"
					validators={{
						onSubmit: ({ value }) => quantityError(value, t, maximum),
					}}
				>
					{(field) => (
						<QuantityField
							field={field}
							pending={pending}
							maximum={maximum}
							t={t}
						/>
					)}
				</form.Field>
				<form.Field
					name="actualDate"
					validators={{
						onSubmit: ({ value }) => {
							const error = actualDateError(value, today, t);
							if (error) return error;
							const earliest = parseInstant(exception.recordedAt)
								.toZonedDateTimeISO(timezone)
								.toPlainDate();
							return comparePlainDates(parsePlainDate(value), earliest) < 0 ||
								(assignment.issue.actualDate &&
									comparePlainDates(
										parsePlainDate(value),
										parsePlainDate(assignment.issue.actualDate),
									) < 0)
								? t(
										"settings.equipment.exception.receiptBeforeDecision",
										"Receipt cannot precede the exception decision or issuance.",
									)
								: undefined;
						},
					}}
				>
					{(field) => (
						<ActualDateField
							field={field}
							today={today}
							pending={pending}
							t={t}
						/>
					)}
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
			</fieldset>
			<form.Field name="notes">
				{(field) => <NotesField field={field} pending={pending} t={t} />}
			</form.Field>
		</EquipmentFormPanel>
	);
}

export function EquipmentExceptionTotals({
	assignment,
}: {
	assignment: EquipmentAssignmentView;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	const totals = [
		{
			label: t("settings.equipment.exception.lostQuantity", "Lost quantity"),
			value: assignment.lostQuantity ?? 0,
		},
		{
			label: t(
				"settings.equipment.exception.waivedQuantity",
				"Return-waived quantity",
			),
			value: assignment.waivedQuantity ?? 0,
		},
		{
			label: t(
				"settings.equipment.exception.recoveredQuantity",
				"Recovered quantity",
			),
			value: assignment.recoveredQuantity ?? 0,
		},
	];
	if (!assignment.exceptions?.length) return null;
	return (
		<div className="space-y-2">
			<dl className="grid gap-3 text-sm @xl/main:grid-cols-3">
				{totals.map((total) => (
					<div key={total.label}>
						<dt className="text-muted-foreground">{total.label}</dt>
						<dd className="tabular-nums">
							{total.value.toLocaleString(locale)}
						</dd>
					</div>
				))}
			</dl>
			<p className="text-sm text-muted-foreground">
				{t(
					"settings.equipment.exception.effectiveTotalsHelp",
					"Recovered quantities are included in physical receipts. Lost and waived totals reflect effective decisions; original decisions remain in amendment history.",
				)}
			</p>
		</div>
	);
}
