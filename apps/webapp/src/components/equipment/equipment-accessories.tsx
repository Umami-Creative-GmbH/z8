"use client";

import { IconLoader2, IconPlus, IconTrash } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { EQUIPMENT_ITEM_ACCESSORY_REFUSALS } from "@/components/settings/equipment/equipment-refusals";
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
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { updateEquipmentItem } from "@/lib/organization/equipment/actions";
import {
	EQUIPMENT_ACCESSORY_LIMITS,
	type EquipmentAccessory,
	type EquipmentItemView,
} from "@/lib/organization/equipment/contracts";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";

/** An item's or type's equipment accessories as "Controller × 2" (ADR 0016). */
export function EquipmentAccessoryList({ accessories }: { accessories: EquipmentAccessory[] }) {
	const { t } = useTranslate();
	if (!accessories.length)
		return (
			<p className="text-sm text-muted-foreground">
				{t("settings.equipment.accessories.none", "No accessories listed.")}
			</p>
		);
	return (
		<ul className="space-y-1 text-sm">
			{accessories.map((accessory) => (
				<li key={accessory.name} className="break-words">
					{t("settings.equipment.accessories.line", "{name} × {quantity}", {
						name: accessory.name,
						quantity: accessory.quantity,
					})}
				</li>
			))}
		</ul>
	);
}

type Draft = { name: string; quantity: string };

type PanelProps = {
	title: string;
	description: string;
	accessories: EquipmentAccessory[] | null;
	/** Changes whenever the saved list changes, so a newer revision starts a new request. */
	revisionKey: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Saves the list under the given request; resolves whether it was saved. */
	save: (accessories: EquipmentAccessory[], requestId: string) => Promise<boolean>;
};

/**
 * Edit an accessory list (#2169): rename, re-count, remove and add accessories.
 * Names are trimmed, non-empty and unique ignoring case; quantities are whole
 * numbers from 1. Used for a type's defaults and an item's own list.
 */
export function EquipmentAccessoriesPanel({
	title,
	description,
	accessories,
	revisionKey,
	open,
	onOpenChange,
	save,
}: PanelProps) {
	const [pending, setPending] = useState(false);
	return (
		<ActionPanel
			open={open && !!accessories}
			onOpenChange={(next) => {
				if (!pending) onOpenChange(next);
			}}
		>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>{title}</ActionPanelTitle>
					<ActionPanelDescription>{description}</ActionPanelDescription>
				</ActionPanelHeader>
				{accessories ? (
					<AccessoriesForm
						key={revisionKey}
						accessories={accessories}
						pending={pending}
						setPending={setPending}
						onOpenChange={onOpenChange}
						save={save}
					/>
				) : null}
			</ActionPanelContent>
		</ActionPanel>
	);
}

function AccessoriesForm({
	accessories,
	pending,
	setPending,
	onOpenChange,
	save,
}: Pick<PanelProps, "onOpenChange" | "save"> & {
	accessories: EquipmentAccessory[];
	pending: boolean;
	setPending: (pending: boolean) => void;
}) {
	const { t } = useTranslate();
	const [requestId] = useState(() => crypto.randomUUID());
	const element = useRef<HTMLFormElement>(null);
	const form = useForm({
		defaultValues: {
			accessories: accessories.map((accessory): Draft => ({
				name: accessory.name,
				quantity: String(accessory.quantity),
			})),
		},
		onSubmitInvalid: () => {
			element.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
		},
		onSubmit: ({ value }) => {
			setPending(true);
			const saveAccessories = async () => {
				const saved = await save(
					value.accessories.map((draft) => ({
						name: draft.name.trim(),
						quantity: Number(draft.quantity),
					})),
					requestId,
				);
				if (saved) onOpenChange(false);
			};
			return saveAccessories().finally(() => setPending(false));
		},
	});
	const nameError = (value: string, index: number) => {
		const name = value.trim();
		if (!name || name.length > EQUIPMENT_ACCESSORY_LIMITS.name)
			return t(
				"settings.equipment.accessories.nameInvalid",
				"Enter an accessory name of up to 100 characters.",
			);
		const key = name.toLowerCase();
		return form.state.values.accessories
			.slice(0, index)
			.some((other) => other.name.trim().toLowerCase() === key)
			? t("settings.equipment.accessories.duplicate", "This accessory is already listed.")
			: undefined;
	};
	const quantityError = (value: string) =>
		/^\d+$/.test(value.trim()) &&
		Number(value) >= 1 &&
		Number(value) <= EQUIPMENT_ACCESSORY_LIMITS.quantity
			? undefined
			: t("settings.equipment.accessories.quantityInvalid", "Enter a whole number from 1 to 999.");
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
			<ActionPanelBody className="space-y-4">
				<form.Field name="accessories" mode="array">
					{(list) => (
						<div className="space-y-3">
							{list.state.value.length ? null : (
								<p className="text-sm text-muted-foreground">
									{t("settings.equipment.accessories.none", "No accessories listed.")}
								</p>
							)}
							{list.state.value.map((_, index) => (
								<div
									// oxlint-disable-next-line react/no-array-index-key -- a draft line is its position; new ones have no id
									key={index}
									className="flex items-start gap-2"
								>
									<form.Field
										name={`accessories[${index}].name`}
										validators={{ onSubmit: ({ value }) => nameError(value, index) }}
									>
										{(field) => (
											<TFormItem className="min-w-0 flex-1">
												<TFormLabel hasError={field.state.meta.errors.length > 0}>
													{t("settings.equipment.accessories.name", "Name of accessory {number}", {
														number: index + 1,
													})}
												</TFormLabel>
												<TFormControl hasError={field.state.meta.errors.length > 0}>
													<Input
														name={`accessories.${index}.name`}
														autoComplete="off"
														maxLength={EQUIPMENT_ACCESSORY_LIMITS.name}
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
									<form.Field
										name={`accessories[${index}].quantity`}
										validators={{ onSubmit: ({ value }) => quantityError(value) }}
									>
										{(field) => (
											<TFormItem className="w-28 shrink-0">
												<TFormLabel hasError={field.state.meta.errors.length > 0}>
													{t(
														"settings.equipment.accessories.quantity",
														"Quantity of accessory {number}",
														{ number: index + 1 },
													)}
												</TFormLabel>
												<TFormControl hasError={field.state.meta.errors.length > 0}>
													<Input
														name={`accessories.${index}.quantity`}
														inputMode="numeric"
														autoComplete="off"
														className="tabular-nums"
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
									<Button
										type="button"
										variant="ghost"
										size="icon"
										className="mt-6 size-9 shrink-0"
										disabled={pending}
										aria-label={t(
											"settings.equipment.accessories.remove",
											"Remove accessory {number}",
											{ number: index + 1 },
										)}
										onClick={() => list.removeValue(index)}
									>
										<IconTrash className="size-4" aria-hidden="true" />
									</Button>
								</div>
							))}
							{list.state.value.length < EQUIPMENT_ACCESSORY_LIMITS.lines ? (
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={pending}
									onClick={() => list.pushValue({ name: "", quantity: "1" })}
								>
									<IconPlus className="size-4" aria-hidden="true" />
									{t("settings.equipment.accessories.add", "Add accessory")}
								</Button>
							) : null}
						</div>
					)}
				</form.Field>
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
					{t("settings.equipment.accessories.save", "Save accessories")}
				</Button>
			</ActionPanelFooter>
		</form>
	);
}

/**
 * Edit one item's own accessory list (#2169) under item-correction authority.
 * Changes affect only future handouts.
 */
export function EquipmentItemAccessoriesPanel({
	item,
	open,
	onOpenChange,
	onSaved,
}: {
	item: Pick<EquipmentItemView, "id" | "identifier" | "revision" | "accessories"> | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Reload whatever shows the item; the panel closes once it settles. */
	onSaved: () => Promise<unknown> | void;
}) {
	const { t } = useTranslate();
	return (
		<EquipmentAccessoriesPanel
			title={t("settings.equipment.accessories.itemTitle", "Edit accessories")}
			description={t(
				"settings.equipment.accessories.itemDescription",
				"What this item comes with. Changes apply to future handouts; what was already handed out stays as recorded.",
			)}
			accessories={item?.accessories ?? null}
			revisionKey={item ? `${item.id}:${item.revision}` : "none"}
			open={open}
			onOpenChange={onOpenChange}
			save={async (accessories, requestId) => {
				if (!item) return false;
				const result = await updateEquipmentItem({
					kind: "set_item_accessories",
					requestId,
					itemId: item.id,
					expectedRevision: item.revision,
					accessories,
				}).catch(() => null);
				if (!result?.success) {
					toast.error(actionErrorMessage(t, result ?? null));
					return false;
				}
				if (!result.data.ok) {
					toast.error(
						actionErrorMessage(t, { refusal: result.data.reason }, EQUIPMENT_ITEM_ACCESSORY_REFUSALS),
					);
					return false;
				}
				await onSaved();
				toast.success(t("settings.equipment.accessories.saved", "Accessories saved."));
				return true;
			}}
		/>
	);
}
