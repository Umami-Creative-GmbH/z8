"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { EQUIPMENT_ITEM_UPDATE_REFUSALS } from "@/components/settings/equipment/equipment-refusals";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { Textarea } from "@/components/ui/textarea";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { updateEquipmentItem } from "@/lib/organization/equipment/actions";
import type { EquipmentItemView } from "@/lib/organization/equipment/contracts";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";

export type EditableEquipmentItem = Pick<
	EquipmentItemView,
	"id" | "typeId" | "identifier" | "serialNumber" | "typeFixed" | "revision"
> & {
	typeName: string;
	usableUntilDate?: string | null;
	status?: EquipmentItemView["status"];
};

type Props = {
	item: EditableEquipmentItem | null;
	/** Active individually tracked types the item may change to. */
	types: { id: string; name: string }[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Reload whatever shows the item; the panel closes once it settles. */
	onSaved: () => Promise<unknown> | void;
};

/**
 * Correct an item's identifier, serial number and, while it was never issued, its
 * type (#2167). Used from the equipment settings item list and the item page.
 */
export function EquipmentItemEditPanel({ item, types, open, onOpenChange, onSaved }: Props) {
	const { t } = useTranslate();
	const [pending, setPending] = useState(false);
	return (
		<ActionPanel
			open={open && !!item}
			onOpenChange={(next) => {
				if (!pending) onOpenChange(next);
			}}
		>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.equipment.itemEdit.title", "Edit item details")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.equipment.itemEdit.description",
							"Correct a typo in the identifier or serial number. The item keeps its label, photos and history.",
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>
				{item ? (
					<ItemEditForm
						// A newer revision is a new correction with its own request identity.
						key={`${item.id}:${item.revision}`}
						item={item}
						types={types}
						pending={pending}
						setPending={setPending}
						onOpenChange={onOpenChange}
						onSaved={onSaved}
					/>
				) : null}
			</ActionPanelContent>
		</ActionPanel>
	);
}

function ItemEditForm({
	item,
	types,
	pending,
	setPending,
	onOpenChange,
	onSaved,
}: Omit<Props, "open" | "item"> & {
	item: EditableEquipmentItem;
	pending: boolean;
	setPending: (pending: boolean) => void;
}) {
	const { t } = useTranslate();
	const [requestId] = useState(() => crypto.randomUUID());
	const element = useRef<HTMLFormElement>(null);
	const initialUsableUntil = item.usableUntilDate ?? "";
	const retired = item.status === "retired";
	const form = useForm({
		defaultValues: {
			typeId: item.typeId,
			identifier: item.identifier,
			serialNumber: item.serialNumber ?? "",
			usableUntilDate: initialUsableUntil,
			reason: "",
		},
		onSubmitInvalid: ({ formApi }) => {
			const name = (["identifier", "usableUntilDate", "reason"] as const).find(
				(field) => formApi.getFieldMeta(field)?.errors.length,
			);
			if (name)
				element.current
					?.querySelector<HTMLElement>(`[name="${name}"]`)
					?.focus();
		},
		onSubmit: ({ value }) => {
			setPending(true);
			const usableUntilChanged =
				!retired && value.usableUntilDate !== initialUsableUntil;
			const trimmedReason = value.reason.trim();
			const saveItem = async () => {
				const result = await updateEquipmentItem({
					kind: "update_item",
					requestId,
					itemId: item.id,
					expectedRevision: item.revision,
					typeId: value.typeId,
					identifier: value.identifier.trim(),
					serialNumber: value.serialNumber.trim(),
					...(usableUntilChanged
						? { usableUntilDate: value.usableUntilDate || null }
						: {}),
					...(usableUntilChanged && trimmedReason
						? { reason: trimmedReason }
						: {}),
				}).catch(() => null);
				if (!result?.success) {
					toast.error(actionErrorMessage(t, result ?? null));
					return;
				}
				if (!result.data.ok) {
					toast.error(
						actionErrorMessage(t, { refusal: result.data.reason }, EQUIPMENT_ITEM_UPDATE_REFUSALS),
					);
					return;
				}
				await onSaved();
				onOpenChange(false);
				toast.success(
					t("settings.equipment.itemEdit.saved", "Item details saved."),
					value.identifier.trim() !== item.identifier
						? {
								description: t(
									"settings.equipment.itemEdit.reprint",
									"The QR code still opens this item. Printed labels show the old identifier until you reprint them.",
								),
							}
						: undefined,
				);
			};
			return saveItem().finally(() => setPending(false));
		},
	});
	// The current type stays selectable even when it was archived since or is fixed.
	const options = types.some((type) => type.id === item.typeId)
		? types
		: [{ id: item.typeId, name: item.typeName }, ...types];
	return (
		// Client-side TanStack Form submit; the panel needs JS.
		// react-doctor-disable-next-line react-doctor/no-prevent-default
		<form
			ref={element}
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				void form.handleSubmit();
			}}
			className="flex min-h-0 flex-1 flex-col"
		>
			<ActionPanelBody className="space-y-6">
				<form.Field
					name="identifier"
					validators={{
						onSubmit: ({ value }) =>
							!value.trim() || value.trim().length > 100
								? t(
										"settings.equipment.validation.identifier",
										"Enter an equipment identifier of up to 100 characters.",
									)
								: undefined,
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={field.state.meta.errors.length > 0}>
								{t("settings.equipment.items.identifier", "Equipment identifier")}
							</TFormLabel>
							<TFormControl hasError={field.state.meta.errors.length > 0}>
								<Input
									name={field.name}
									autoComplete="off"
									spellCheck={false}
									value={field.state.value}
									maxLength={100}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									disabled={pending}
								/>
							</TFormControl>
							<TFormDescription>
								{t(
									"settings.equipment.itemEdit.identifierHelp",
									"Unique in your organization, ignoring surrounding spaces and letter case. The previous identifier becomes free for other items.",
								)}
							</TFormDescription>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="serialNumber">
					{(field) => (
						<TFormItem>
							<TFormLabel>
								{t("settings.equipment.items.serial", "Manufacturer serial number (optional)")}
							</TFormLabel>
							<TFormControl>
								<Input
									name={field.name}
									autoComplete="off"
									spellCheck={false}
									value={field.state.value}
									maxLength={200}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									disabled={pending}
								/>
							</TFormControl>
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="typeId">
					{(field) => (
						<TFormItem>
							<TFormLabel>{t("settings.equipment.items.type", "Equipment type")}</TFormLabel>
							<Select
								value={field.state.value}
								onValueChange={(value) => field.handleChange(value ?? item.typeId)}
								disabled={pending || item.typeFixed}
							>
								<TFormControl>
									<SelectTrigger className="w-full" onBlur={field.handleBlur}>
										<SelectValue />
									</SelectTrigger>
								</TFormControl>
								<SelectContent>
									{options.map((type) => (
										<SelectItem key={type.id} value={type.id}>
											{type.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<TFormDescription>
								{item.typeFixed
									? t(
											"settings.equipment.itemEdit.typeFixed",
											"This item has been issued, so its type is fixed. Archive it and register a new item to use another type.",
										)
									: t(
											"settings.equipment.itemEdit.typeHelp",
											"The type can change only until the item is issued for the first time.",
										)}
							</TFormDescription>
						</TFormItem>
					)}
				</form.Field>
				<form.Field
					name="usableUntilDate"
					validators={{
						onSubmit: ({ value }) => {
							if (retired || !value) return undefined;
							try {
								parsePlainDate(value);
								return undefined;
							} catch {
								return t(
									"settings.equipment.handover.dateInvalid",
									"Enter a valid calendar date.",
								);
							}
						},
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={field.state.meta.errors.length > 0}>
								{t(
									"settings.equipment.items.usableUntilOptional",
									"Usable until (optional)",
								)}
							</TFormLabel>
							<TFormControl hasError={field.state.meta.errors.length > 0}>
								<Input
									type="date"
									name={field.name}
									autoComplete="off"
									value={field.state.value}
									onChange={(e) => {
										field.handleChange(e.target.value);
										if (e.target.value === initialUsableUntil) {
											form.setFieldMeta("reason", (prev) => ({
												...prev,
												errors: [],
												errorMap: {},
											}));
										}
									}}
									onBlur={field.handleBlur}
									disabled={pending || retired}
									className="max-w-56"
								/>
							</TFormControl>
							<TFormDescription>
								{retired
									? t(
											"settings.equipment.itemEdit.retiredUsableUntil",
											"Retired items cannot have their usable-until date changed.",
										)
									: t(
											"settings.equipment.itemEdit.usableUntilHelp",
											"Last calendar day inclusive that this item may be issued. Changing or clearing an existing date requires a reason.",
										)}
							</TFormDescription>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<form.Subscribe selector={(state) => state.values.usableUntilDate}>
					{(usableUntilDate) => {
						const changed = !retired && usableUntilDate !== initialUsableUntil;
						const mandatory = changed && initialUsableUntil !== "";
						if (!changed) return null;
						return (
							<form.Field
								name="reason"
								validators={{
									onSubmit: ({ value, fieldApi }) => {
										const nextDate =
											fieldApi.form.state.values.usableUntilDate;
										const needsReason =
											!retired &&
											initialUsableUntil !== "" &&
											nextDate !== initialUsableUntil;
										if (needsReason && !value.trim()) {
											return t(
												"settings.equipment.itemEdit.reasonRequired",
												"Enter a reason for changing or clearing the usable-until date.",
											);
										}
										if (value.trim().length > 1000) {
											return t(
												"settings.equipment.itemEdit.reasonTooLong",
												"Enter a reason of up to 1,000 characters.",
											);
										}
										return undefined;
									},
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel
											required={mandatory}
											hasError={field.state.meta.errors.length > 0}
										>
											{mandatory
												? t(
														"settings.equipment.itemEdit.usableUntilReason",
														"Reason for changing usable-until date",
													)
												: t(
														"settings.equipment.itemEdit.usableUntilReasonOptional",
														"Reason for setting usable-until date (optional)",
													)}
										</TFormLabel>
										<TFormControl
											hasError={field.state.meta.errors.length > 0}
										>
											<Textarea
												name={field.name}
												autoComplete="off"
												maxLength={1000}
												value={field.state.value}
												onChange={(e) => field.handleChange(e.target.value)}
												onBlur={field.handleBlur}
												disabled={pending}
											/>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						);
					}}
				</form.Subscribe>
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button
					type="button"
					variant="outline"
					onClick={() => onOpenChange(false)}
					disabled={pending}
				>
					{t("settings.equipment.cancel", "Cancel")}
				</Button>
				<Button type="submit" disabled={pending}>
					{pending ? (
						<IconLoader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
					) : null}
					{t("settings.equipment.itemEdit.save", "Save details")}
				</Button>
			</ActionPanelFooter>
		</form>
	);
}
