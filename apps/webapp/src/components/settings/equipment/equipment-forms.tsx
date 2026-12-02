"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { type ReactNode, useRef, useState } from "react";
import {
	RegistrationPhotoField,
	useRegistrationPhotos,
} from "@/components/equipment/equipment-registration-photos";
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
import { Switch } from "@/components/ui/switch";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX,
	EQUIPMENT_IDENTIFIER_PREFIX_MAX_LENGTH,
	type EquipmentLifespanUnit,
	type EquipmentSetupBulkItemResult,
	type EquipmentSetupChange,
	type EquipmentSetupView,
	type EquipmentTypeView,
	isValidEquipmentIdentifierPrefix,
} from "@/lib/organization/equipment/contracts";
import {
	EQUIPMENT_LIFESPAN_MAX,
	isPastUsableUntil,
	prefillUsableUntilDate,
} from "@/lib/organization/equipment/usable-until";

/** Resolves with the saved record(s) (truthy), or `false`. */
export type SubmitEquipment = (
	change: EquipmentSetupChange,
) => Promise<
	| false
	| { id: string; identifier?: string }
	| { items: EquipmentSetupBulkItemResult[]; refreshFailed?: boolean }
>;

interface PanelProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	submit: SubmitEquipment;
	pending: boolean;
}

/** An action panel that cannot be dismissed while its command is in flight. */
function EquipmentPanel({
	open,
	onOpenChange,
	pending,
	title,
	description,
	children,
}: Omit<PanelProps, "submit"> & {
	title: ReactNode;
	description: ReactNode;
	children: ReactNode;
}) {
	return (
		<ActionPanel
			open={open}
			onOpenChange={(next) => {
				if (!pending) onOpenChange(next);
			}}
		>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>{title}</ActionPanelTitle>
					<ActionPanelDescription>{description}</ActionPanelDescription>
				</ActionPanelHeader>
				{children}
			</ActionPanelContent>
		</ActionPanel>
	);
}

function PanelFooter({
	pending,
	onCancel,
	submitLabel,
	submitDisabled,
}: {
	pending: boolean;
	onCancel: () => void;
	submitLabel: string;
	submitDisabled?: boolean;
}) {
	const { t } = useTranslate();
	return (
		<ActionPanelFooter>
			<Button
				type="button"
				variant="outline"
				onClick={onCancel}
				disabled={pending}
			>
				{t("settings.equipment.cancel", "Cancel")}
			</Button>
			<Button type="submit" disabled={pending || submitDisabled}>
				{pending ? (
					<IconLoader2
						className="size-4 motion-safe:animate-spin"
						aria-hidden="true"
					/>
				) : null}
				{submitLabel}
			</Button>
		</ActionPanelFooter>
	);
}

export function EquipmentRetentionPanel({
	policy,
	...panel
}: PanelProps & { policy: EquipmentSetupView["policy"] }) {
	const { t } = useTranslate();
	return (
		<EquipmentPanel
			{...panel}
			title={
				policy
					? t("settings.equipment.retention.editTitle", "Edit record retention")
					: t(
							"settings.equipment.retention.configureTitle",
							"Configure record retention",
						)
			}
			description={t(
				"settings.equipment.retention.description",
				"Configure a finite period before operational equipment tracking can be used. No legal retention period is assumed.",
			)}
		>
			<RetentionForm key={policy?.revision ?? 0} policy={policy} {...panel} />
		</EquipmentPanel>
	);
}

function RetentionForm({
	policy,
	submit,
	pending,
	onOpenChange,
}: PanelProps & { policy: EquipmentSetupView["policy"] }) {
	const { t } = useTranslate();
	const [requestId] = useState(() => crypto.randomUUID());
	const element = useRef<HTMLFormElement>(null);
	const form = useForm({
		defaultValues: { months: policy ? String(policy.retentionMonths) : "" },
		onSubmitInvalid: () => {
			element.current
				?.querySelector<HTMLInputElement>('[name="months"]')
				?.focus();
		},
		onSubmit: async ({ value }) => {
			const saved = await submit({
				kind: "configure_policy",
				requestId,
				retentionMonths: Number(value.months),
				expectedRevision: policy?.revision ?? 0,
			});
			if (saved) onOpenChange(false);
		},
	});
	return (
		// Client-side TanStack Form submit; the settings page needs JS.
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
				<form.Field
					name="months"
					validators={{
						onSubmit: ({ value }) =>
							!/^\d+$/.test(value) ||
							Number(value) < 1 ||
							Number(value) > 2147483647
								? t(
										"settings.equipment.validation.months",
										"Enter a positive whole number of months.",
									)
								: undefined,
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={field.state.meta.errors.length > 0}>
								{t(
									"settings.equipment.retention.label",
									"Closed-record retention (months)",
								)}
							</TFormLabel>
							<TFormControl hasError={field.state.meta.errors.length > 0}>
								<Input
									name={field.name}
									autoComplete="off"
									type="number"
									inputMode="numeric"
									min={1}
									step={1}
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									disabled={pending}
									className="max-w-40"
								/>
							</TFormControl>
							<TFormDescription>
								{t(
									"settings.equipment.retention.help",
									"Choose your organization's justified retention period. It starts at the latest activity on fully closed assignments. Outstanding returns and documented case holds prevent cleanup.",
								)}{" "}
								{t(
									"settings.equipment.retention.calendarBoundary",
									"Cleanup becomes eligible at organization-local midnight after the full anniversary day. Later activity, including releasing a case hold, starts the period again.",
								)}
							</TFormDescription>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
			</ActionPanelBody>
			<PanelFooter
				pending={pending}
				onCancel={() => onOpenChange(false)}
				submitLabel={t(
					"settings.equipment.retention.save",
					"Save retention policy",
				)}
			/>
		</form>
	);
}

export function EquipmentTypePanel({
	type,
	...panel
}: PanelProps & { type?: EquipmentTypeView }) {
	const { t } = useTranslate();
	return (
		<EquipmentPanel
			{...panel}
			title={
				type
					? t("settings.equipment.types.edit", "Edit equipment type")
					: t("settings.equipment.types.create", "New equipment type")
			}
			description={t(
				"settings.equipment.types.defaultHelp",
				"Defaults apply to future assignments. Existing return agreements stay as recorded.",
			)}
		>
			<TypeForm
				key={`${type?.id ?? "new"}:${type?.revision ?? 0}`}
				type={type}
				{...panel}
			/>
		</EquipmentPanel>
	);
}

function TypeForm({
	type,
	submit,
	pending,
	onOpenChange,
}: PanelProps & { type?: EquipmentTypeView }) {
	const { t } = useTranslate();
	const [requestId] = useState(() => crypto.randomUUID());
	const element = useRef<HTMLFormElement>(null);
	const form = useForm({
		onSubmitInvalid: ({ formApi }) => {
			const name = (
				["name", "identifierPrefix", "defaultLifespanValue"] as const
			).find((field) => formApi.getFieldMeta(field)?.errors.length);
			if (name)
				element.current
					?.querySelector<HTMLInputElement>(`[name="${name}"]`)
					?.focus();
		},
		defaultValues: {
			name: type?.name ?? "",
			trackingMode: type?.trackingMode ?? "individual",
			defaultReturnRequired: type?.defaultReturnRequired ?? true,
			identifierPrefix: type?.identifierPrefix ?? "",
			defaultLifespanValue: type?.defaultLifespan
				? String(type.defaultLifespan.value)
				: "",
			defaultLifespanUnit: (type?.defaultLifespan?.unit ??
				"months") as EquipmentLifespanUnit,
		},
		onSubmit: async ({ value }) => {
			const trimmedPrefix = value.identifierPrefix.trim().toUpperCase();
			const identifierPrefix =
				value.trackingMode === "individual" && trimmedPrefix
					? trimmedPrefix
					: null;
			const trimmedLifespan = value.defaultLifespanValue.trim();
			const defaultLifespan =
				value.trackingMode === "individual" && trimmedLifespan
					? {
							value: Number(trimmedLifespan),
							unit: value.defaultLifespanUnit,
						}
					: null;
			const saved = await submit(
				type
					? {
							kind: "update_type",
							id: type.id,
							expectedRevision: type.revision,
							requestId,
							name: value.name,
							trackingMode: value.trackingMode,
							defaultReturnRequired: value.defaultReturnRequired,
							identifierPrefix,
							defaultLifespan,
						}
					: {
							kind: "create_type",
							requestId,
							name: value.name,
							trackingMode: value.trackingMode,
							defaultReturnRequired: value.defaultReturnRequired,
							...(identifierPrefix !== null ? { identifierPrefix } : {}),
							...(defaultLifespan !== null ? { defaultLifespan } : {}),
						},
			);
			if (saved) onOpenChange(false);
		},
	});
	const modeLabels = {
		individual: t("settings.equipment.types.individual", "Individual items"),
		quantity: t("settings.equipment.types.quantity", "Quantity"),
	};
	return (
		// Client-side TanStack Form submit; the settings page needs JS.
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
					name="name"
					validators={{
						onSubmit: ({ value }) =>
							!value.trim() || value.trim().length > 100
								? t(
										"settings.equipment.validation.name",
										"Enter a type name of up to 100 characters.",
									)
								: undefined,
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={field.state.meta.errors.length > 0}>
								{t("settings.equipment.types.name", "Type name")}
							</TFormLabel>
							<TFormControl hasError={field.state.meta.errors.length > 0}>
								<Input
									name={field.name}
									autoComplete="off"
									value={field.state.value}
									maxLength={100}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									disabled={pending}
								/>
							</TFormControl>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="trackingMode">
					{(field) => (
						<TFormItem>
							<TFormLabel>
								{t("settings.equipment.types.mode", "Tracking mode")}
							</TFormLabel>
							<Select
								value={field.state.value}
								onValueChange={(value) => {
									const nextMode = value === "quantity" ? "quantity" : "individual";
									field.handleChange(nextMode);
									if (nextMode === "quantity") {
										form.setFieldValue("identifierPrefix", "");
										form.setFieldMeta("identifierPrefix", (prev) => ({
											...prev,
											errors: [],
											errorMap: {},
										}));
										form.setFieldValue("defaultLifespanValue", "");
										form.setFieldMeta("defaultLifespanValue", (prev) => ({
											...prev,
											errors: [],
											errorMap: {},
										}));
									}
								}}
								disabled={pending || type?.used}
							>
								<TFormControl>
									<SelectTrigger className="w-full" onBlur={field.handleBlur}>
										<SelectValue />
									</SelectTrigger>
								</TFormControl>
								<SelectContent>
									<SelectItem value="individual">
										{modeLabels.individual}
									</SelectItem>
									<SelectItem value="quantity">
										{modeLabels.quantity}
									</SelectItem>
								</SelectContent>
							</Select>
							<TFormDescription>
								{type?.used
									? t(
											"settings.equipment.types.fixed",
											"This type has been used. Its tracking mode is fixed; create a new type to use another mode.",
										)
									: t(
											"settings.equipment.types.modeHelp",
											"Track laptops by identity, or interchangeable equipment such as shirts by quantity.",
										)}
							</TFormDescription>
						</TFormItem>
					)}
				</form.Field>
				<form.Subscribe selector={(state) => state.values.trackingMode}>
					{(trackingMode) =>
						trackingMode === "individual" ? (
							<form.Field
								name="identifierPrefix"
								validators={{
									onSubmit: ({ value, fieldApi }) => {
										if (fieldApi.form.state.values.trackingMode !== "individual")
											return undefined;
										const trimmed = value.trim();
										if (!trimmed) return undefined;
										return isValidEquipmentIdentifierPrefix(trimmed)
											? undefined
											: t(
													"settings.equipment.validation.identifierPrefix",
													"Use 1 to 20 letters, digits, or internal hyphens (no leading or trailing hyphens or spaces).",
												);
									},
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel hasError={field.state.meta.errors.length > 0}>
											{t(
												"settings.equipment.types.identifierPrefix",
												"Identifier prefix (optional)",
											)}
										</TFormLabel>
										<TFormControl hasError={field.state.meta.errors.length > 0}>
											<Input
												name={field.name}
												autoComplete="off"
												spellCheck={false}
												placeholder={DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX}
												value={field.state.value}
												maxLength={EQUIPMENT_IDENTIFIER_PREFIX_MAX_LENGTH}
												onChange={(e) => field.handleChange(e.target.value)}
												onBlur={field.handleBlur}
												disabled={pending}
												className="max-w-56 font-mono uppercase"
											/>
										</TFormControl>
										<TFormDescription>
											{t(
												"settings.equipment.types.identifierPrefixHelp",
												"Optional 1–20 uppercase letters, digits, or internal hyphens for generated identifiers. Leave empty to use {fallback}. Existing item identifiers stay unchanged if you rename or clear it.",
												{ fallback: DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX },
											)}
										</TFormDescription>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : null
					}
				</form.Subscribe>
				<form.Subscribe selector={(state) => state.values.trackingMode}>
					{(trackingMode) =>
						trackingMode === "individual" ? (
							<div className="space-y-2">
								<div className="grid gap-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,10rem)]">
									<form.Field
										name="defaultLifespanValue"
										validators={{
											onSubmit: ({ value, fieldApi }) => {
												if (
													fieldApi.form.state.values.trackingMode !==
													"individual"
												)
													return undefined;
												const trimmed = value.trim();
												if (!trimmed) return undefined;
												const unit =
													fieldApi.form.state.values.defaultLifespanUnit;
												const parsed = Number(trimmed);
												if (
													!/^\d+$/.test(trimmed) ||
													parsed < 1 ||
													parsed > EQUIPMENT_LIFESPAN_MAX[unit]
												) {
													return t(
														"settings.equipment.validation.defaultLifespan",
														"Enter a positive whole number within 100 years.",
													);
												}
												return undefined;
											},
										}}
									>
										{(field) => (
											<TFormItem>
												<TFormLabel
													hasError={field.state.meta.errors.length > 0}
												>
													{t(
														"settings.equipment.types.defaultLifespan",
														"Default lifespan (optional)",
													)}
												</TFormLabel>
												<TFormControl
													hasError={field.state.meta.errors.length > 0}
												>
													<Input
														name={field.name}
														type="number"
														inputMode="numeric"
														autoComplete="off"
														min={1}
														step={1}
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
									<form.Field name="defaultLifespanUnit">
										{(field) => (
											<TFormItem>
												<TFormLabel>
													{t(
														"settings.equipment.types.defaultLifespanUnit",
														"Lifespan unit",
													)}
												</TFormLabel>
												<Select
													value={field.state.value}
													onValueChange={(value) =>
														field.handleChange(
															value === "days" ? "days" : "months",
														)
													}
													disabled={pending}
												>
													<TFormControl>
														<SelectTrigger
															className="w-full"
															onBlur={field.handleBlur}
														>
															<SelectValue />
														</SelectTrigger>
													</TFormControl>
													<SelectContent>
														<SelectItem value="days">
															{t("settings.equipment.types.unitDays", "Days")}
														</SelectItem>
														<SelectItem value="months">
															{t(
																"settings.equipment.types.unitMonths",
																"Months",
															)}
														</SelectItem>
													</SelectContent>
												</Select>
											</TFormItem>
										)}
									</form.Field>
								</div>
								<p className="text-sm text-muted-foreground">
									{t(
										"settings.equipment.types.defaultLifespanHelp",
										"Prefills the usable-until date when registering new items of this type. Changing or clearing it never alters existing items.",
									)}
								</p>
							</div>
						) : null
					}
				</form.Subscribe>
				<form.Field name="defaultReturnRequired">
					{(field) => (
						<TFormItem className="flex items-start justify-between gap-4 rounded-lg border p-4">
							<div className="min-w-0 space-y-1">
								<TFormLabel>
									{t(
										"settings.equipment.types.returnDefault",
										"Return required by default",
									)}
								</TFormLabel>
								<TFormDescription>
									{t(
										"settings.equipment.types.returnDefaultHelp",
										"Turn off for equipment that employees keep, such as clothing.",
									)}
								</TFormDescription>
							</div>
							<TFormControl>
								<Switch
									checked={field.state.value}
									onCheckedChange={(checked) => field.handleChange(checked)}
									disabled={pending}
								/>
							</TFormControl>
						</TFormItem>
					)}
				</form.Field>
			</ActionPanelBody>
			<PanelFooter
				pending={pending}
				onCancel={() => onOpenChange(false)}
				submitLabel={t("settings.equipment.types.save", "Save type")}
			/>
		</form>
	);
}

type ItemPanelProps = PanelProps & {
	types: EquipmentTypeView[];
	/** Organization-local today (`YYYY-MM-DD`) for prefilling and validating usable-until dates (#2182). */
	today?: string;
	/** Organization timezone label (#2182). */
	timezone?: string;
	/** Photos chosen during registration saved after the item was registered. */
	onPhotosSaved?: () => void;
};

export function EquipmentItemPanel({
	types,
	today,
	timezone,
	...panel
}: ItemPanelProps) {
	const { t } = useTranslate();
	return (
		<EquipmentPanel
			{...panel}
			title={t(
				"settings.equipment.items.registerTitle",
				"Register equipment item",
			)}
			description={t(
				"settings.equipment.items.description",
				"Register physical equipment by its organization identifier. Manufacturer serial numbers are optional and separate.",
			)}
		>
			<ItemForm types={types} today={today} timezone={timezone} {...panel} />
		</EquipmentPanel>
	);
}

function ItemForm({
	types,
	today,
	timezone,
	submit,
	pending,
	onOpenChange,
	onPhotosSaved,
}: ItemPanelProps) {
	const { t } = useTranslate();
	const [requestId] = useState(() => crypto.randomUUID());
	const element = useRef<HTMLFormElement>(null);
	const individualTypes = types.filter(
		(type) => type.trackingMode === "individual",
	);
	const photos = useRegistrationPhotos(() => onPhotosSaved?.());
	const form = useForm({
		defaultValues: {
			typeId: "",
			generateIdentifier: false,
			identifier: "",
			serialNumber: "",
			usableUntilDate: "",
		},
		onSubmitInvalid: ({ formApi }) => {
			const name = (["typeId", "identifier", "usableUntilDate"] as const).find(
				(field) => formApi.getFieldMeta(field)?.errors.length,
			);
			if (name)
				element.current
					?.querySelector<HTMLElement>(`[data-focus-field="${name}"]`)
					?.focus();
		},
		onSubmit: async ({ value }) => {
			const usableUntil = value.usableUntilDate
				? { usableUntilDate: value.usableUntilDate }
				: {};
			const saved = await submit(
				value.generateIdentifier
					? {
							kind: "register_item",
							requestId,
							typeId: value.typeId,
							identifierMode: "generate",
							serialNumber: value.serialNumber,
							...usableUntil,
						}
					: {
							kind: "register_item",
							requestId,
							typeId: value.typeId,
							identifier: value.identifier,
							serialNumber: value.serialNumber,
							...usableUntil,
						},
			);
			if (saved && "id" in saved) {
				onOpenChange(false);
				void photos.upload(saved.id);
			}
		},
	});
	return (
		// Client-side TanStack Form submit; the settings page needs JS.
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
					name="typeId"
					validators={{
						onSubmit: ({ value }) =>
							!individualTypes.some((type) => type.id === value)
								? t(
										"settings.equipment.validation.type",
										"Select an active individually tracked type.",
									)
								: undefined,
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={field.state.meta.errors.length > 0}>
								{t("settings.equipment.items.type", "Equipment type")}
							</TFormLabel>
							<Select
								value={field.state.value || null}
								onValueChange={(value) => {
									const nextTypeId = value ?? "";
									field.handleChange(nextTypeId);
									if (today) {
										const selectedType = individualTypes.find(
											(type) => type.id === nextTypeId,
										);
										form.setFieldValue(
											"usableUntilDate",
											prefillUsableUntilDate(
												today,
												selectedType?.defaultLifespan,
											),
										);
									}
								}}
								disabled={pending}
							>
								<TFormControl hasError={field.state.meta.errors.length > 0}>
									<SelectTrigger
										className="w-full"
										data-focus-field="typeId"
										onBlur={field.handleBlur}
									>
										<SelectValue
											placeholder={t(
												"settings.equipment.items.selectType",
												"Select a type",
											)}
										/>
									</SelectTrigger>
								</TFormControl>
								<SelectContent>
									{individualTypes.map((type) => (
										<SelectItem key={type.id} value={type.id}>
											{type.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="generateIdentifier">
					{(field) => (
						<TFormItem className="flex items-start justify-between gap-4 rounded-lg border p-4">
							<div className="min-w-0 space-y-1">
								<TFormLabel>
									{t(
										"settings.equipment.items.generateIdentifier",
										"Generate equipment identifier",
									)}
								</TFormLabel>
								<TFormDescription>
									{t(
										"settings.equipment.items.generateIdentifierHelp",
										"Let Z8 assign the next free identifier for this type’s prefix when you save.",
									)}
								</TFormDescription>
							</div>
							<TFormControl>
								<Switch
									checked={field.state.value}
									onCheckedChange={(checked) => {
										field.handleChange(checked);
										if (checked) {
											form.setFieldMeta("identifier", (prev) => ({
												...prev,
												errors: [],
												errorMap: {},
											}));
										}
									}}
									disabled={pending}
								/>
							</TFormControl>
						</TFormItem>
					)}
				</form.Field>
				<form.Subscribe
					selector={(state) => ({
						generateIdentifier: state.values.generateIdentifier,
						typeId: state.values.typeId,
					})}
				>
					{({ generateIdentifier, typeId }) => {
						const selectedType = generateIdentifier
							? individualTypes.find((type) => type.id === typeId)
							: undefined;
						const preview = selectedType?.nextIdentifierPreview ?? null;
						return (
							<>
								<div role="status" aria-live="polite">
									{generateIdentifier ? (
										<div className="space-y-1 rounded-lg border bg-muted/40 p-4 text-sm">
											<p className="font-medium">
												{t(
													"settings.equipment.items.provisionalPreviewLabel",
													"Provisional next identifier",
												)}
											</p>
											{preview ? (
												<>
													<p
														className="font-mono text-base font-semibold"
														translate="no"
													>
														{preview}
													</p>
													<p className="text-muted-foreground">
														{t(
															"settings.equipment.items.provisionalPreviewHelp",
															"Provisional preview only — the final identifier is assigned on save and skips any identifier already taken.",
														)}
													</p>
												</>
											) : (
												<p className="text-muted-foreground">
													{t(
														"settings.equipment.items.provisionalPreviewSelectType",
														"Select an equipment type to preview the next provisional identifier.",
													)}
												</p>
											)}
										</div>
									) : null}
								</div>
								{!generateIdentifier ? (
									<form.Field
										name="identifier"
										validators={{
											onSubmit: ({ value, fieldApi }) =>
												fieldApi.form.state.values.generateIdentifier
													? undefined
													: !value.trim() || value.trim().length > 100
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
													{t(
														"settings.equipment.items.identifier",
														"Equipment identifier",
													)}
												</TFormLabel>
												<TFormControl hasError={field.state.meta.errors.length > 0}>
													<Input
														name={field.name}
														data-focus-field="identifier"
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
														"settings.equipment.items.identifierHelp",
														"Unique in your organization, ignoring surrounding spaces and letter case. Kept reserved after archival or retirement.",
													)}
												</TFormDescription>
												<TFormMessage field={field} />
											</TFormItem>
										)}
									</form.Field>
								) : null}
							</>
						);
					}}
				</form.Subscribe>
				<form.Field name="serialNumber">
					{(field) => (
						<TFormItem>
							<TFormLabel>
								{t(
									"settings.equipment.items.serial",
									"Manufacturer serial number (optional)",
								)}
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
				<form.Field
					name="usableUntilDate"
					validators={{
						onSubmit: ({ value }) => {
							if (!value) return undefined;
							try {
								parsePlainDate(value);
							} catch {
								return t(
									"settings.equipment.handover.dateInvalid",
									"Enter a valid calendar date.",
								);
							}
							if (today && isPastUsableUntil(value, today)) {
								return t(
									"settings.equipment.errors.usableUntilInPast",
									"The usable-until date cannot be before today in the organization’s timezone.",
								);
							}
							return undefined;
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
									data-focus-field="usableUntilDate"
									autoComplete="off"
									min={today}
									value={field.state.value}
									onChange={(e) => field.handleChange(e.target.value)}
									onBlur={field.handleBlur}
									disabled={pending}
									className="max-w-56"
								/>
							</TFormControl>
							<TFormDescription>
								{t(
									"settings.equipment.items.usableUntilHelp",
									"Last calendar day inclusive that this item may be issued. Leave empty if this item has no expiry date.",
								)}
								{timezone ? (
									<>
										{" "}
										<span translate="no">({timezone})</span>
									</>
								) : null}
							</TFormDescription>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<RegistrationPhotoField photos={photos} disabled={pending} />
			</ActionPanelBody>
			<PanelFooter
				pending={pending}
				onCancel={() => onOpenChange(false)}
				submitLabel={t("settings.equipment.items.register", "Register item")}
			/>
		</form>
	);
}
