"use client";

import { IconAlertCircle, IconCheck, IconLoader2, IconRefresh } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import { useCommandIdentity } from "@/components/equipment/equipment-handovers";
import { PrintLabelsButton } from "@/components/equipment/equipment-labels";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	EQUIPMENT_BULK_REGISTRATION_MAX,
	type EquipmentSetupBulkItemResult,
	type EquipmentTypeView,
} from "@/lib/organization/equipment/contracts";
import {
	isPastUsableUntil,
	prefillUsableUntilDate,
} from "@/lib/organization/equipment/usable-until";
import type { SubmitEquipment } from "./equipment-forms";

interface BulkItemsPanelProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	types: EquipmentTypeView[];
	today?: string;
	timezone?: string;
	submit: SubmitEquipment;
	onReload?: () => Promise<boolean>;
	pending: boolean;
}

type CreatedBatch = {
	items: EquipmentSetupBulkItemResult[];
	refreshFailed: boolean;
};

/**
 * Settings-only bulk item registration (#2184): creates 1..100 individually
 * identified items atomically with generated identifiers, optional shared
 * usable-until date, and direct QR label printing for the created batch.
 */
export function EquipmentBulkItemsPanel({
	open,
	onOpenChange,
	types,
	today,
	timezone,
	submit,
	onReload,
	pending,
}: BulkItemsPanelProps) {
	const { t } = useTranslate();
	const [sessionKey, setSessionKey] = useState(0);
	const [created, setCreated] = useState<CreatedBatch | null>(null);
	const close = () => {
		if (pending) return;
		onOpenChange(false);
		setCreated(null);
		setSessionKey((value) => value + 1);
	};
	return (
		<ActionPanel
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
				else onOpenChange(true);
			}}
		>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.equipment.bulk.title", "Bulk register items")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.equipment.bulk.description",
							"Register up to {max} individually identified items at once with generated identifiers and an optional shared usable-until date.",
							{ max: EQUIPMENT_BULK_REGISTRATION_MAX },
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>
				{created ? (
					<BulkItemsCreated
						items={created.items}
						refreshFailed={created.refreshFailed}
						onReload={
							onReload
								? async () => {
										const ok = await onReload();
										if (ok) {
											setCreated((prev) =>
												prev ? { ...prev, refreshFailed: false } : null,
											);
										}
									}
								: undefined
						}
						onDone={close}
					/>
				) : (
					<BulkItemsForm
						key={sessionKey}
						types={types}
						today={today}
						timezone={timezone}
						submit={submit}
						pending={pending}
						onCancel={close}
						onCreated={setCreated}
					/>
				)}
			</ActionPanelContent>
		</ActionPanel>
	);
}

function BulkItemsForm({
	types,
	today,
	timezone,
	submit,
	pending,
	onCancel,
	onCreated,
}: {
	types: EquipmentTypeView[];
	today?: string;
	timezone?: string;
	submit: SubmitEquipment;
	pending: boolean;
	onCancel: () => void;
	onCreated: (batch: CreatedBatch) => void;
}) {
	const { t } = useTranslate();
	const identity = useCommandIdentity();
	const element = useRef<HTMLFormElement>(null);
	const individualTypes = types.filter(
		(type) => type.trackingMode === "individual",
	);
	const form = useForm({
		defaultValues: {
			typeId: "",
			count: "1",
			usableUntilDate: "",
		},
		onSubmitInvalid: ({ formApi }) => {
			const name = (["typeId", "count", "usableUntilDate"] as const).find(
				(field) => formApi.getFieldMeta(field)?.errors.length,
			);
			if (name)
				element.current
					?.querySelector<HTMLElement>(`[data-focus-field="${name}"]`)
					?.focus();
		},
		onSubmit: async ({ value }) => {
			const payload = {
				kind: "register_items_bulk" as const,
				typeId: value.typeId,
				count: Number(value.count.trim()),
				...(value.usableUntilDate
					? { usableUntilDate: value.usableUntilDate }
					: {}),
			};
			const saved = await submit({
				...payload,
				requestId: identity(payload),
			});
			if (saved && "items" in saved) {
				onCreated({
					items: saved.items,
					refreshFailed: Boolean(saved.refreshFailed),
				});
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
				<form.Field
					name="count"
					validators={{
						onSubmit: ({ value }) => {
							const trimmed = value.trim();
							const parsed = Number(trimmed);
							if (
								!/^\d+$/.test(trimmed) ||
								parsed < 1 ||
								parsed > EQUIPMENT_BULK_REGISTRATION_MAX
							) {
								return t(
									"settings.equipment.bulk.countValidation",
									"Enter a whole number between 1 and {max}.",
									{ max: EQUIPMENT_BULK_REGISTRATION_MAX },
								);
							}
							return undefined;
						},
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={field.state.meta.errors.length > 0}>
								{t("settings.equipment.bulk.count", "Number of items")}
							</TFormLabel>
							<TFormControl hasError={field.state.meta.errors.length > 0}>
								<Input
									type="number"
									name={field.name}
									data-focus-field="count"
									inputMode="numeric"
									autoComplete="off"
									min={1}
									max={EQUIPMENT_BULK_REGISTRATION_MAX}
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
									"settings.equipment.bulk.countHelp",
									"Creates all items together in one batch, copying the type’s default accessories and leaving serial numbers and photos empty.",
								)}
							</TFormDescription>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<form.Subscribe selector={(state) => state.values.typeId}>
					{(typeId) => {
						const selectedType = individualTypes.find(
							(type) => type.id === typeId,
						);
						const preview = selectedType?.nextIdentifierPreview ?? null;
						return (
							<div role="status" aria-live="polite">
								<div className="space-y-1 rounded-lg border bg-muted/40 p-4 text-sm">
									<p className="font-medium">
										{t(
											"settings.equipment.bulk.provisionalStartLabel",
											"Provisional starting identifier",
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
							</div>
						);
					}}
				</form.Subscribe>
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
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button
					type="button"
					variant="outline"
					onClick={onCancel}
					disabled={pending}
				>
					{t("settings.equipment.cancel", "Cancel")}
				</Button>
				<Button type="submit" disabled={pending}>
					{pending ? (
						<IconLoader2
							className="size-4 motion-safe:animate-spin"
							aria-hidden="true"
						/>
					) : null}
					{t("settings.equipment.bulk.submit", "Register items")}
				</Button>
			</ActionPanelFooter>
		</form>
	);
}

function hasSkippedIdentifiers(items: EquipmentSetupBulkItemResult[]): boolean {
	if (items.length <= 1) return false;
	const firstMatch = items[0]?.identifier.match(/-(\d+)$/);
	const lastMatch = items.at(-1)?.identifier.match(/-(\d+)$/);
	if (!firstMatch || !lastMatch) return false;
	return Number(lastMatch[1]) - Number(firstMatch[1]) + 1 !== items.length;
}

function BulkItemsCreated({
	items,
	refreshFailed,
	onReload,
	onDone,
}: {
	items: EquipmentSetupBulkItemResult[];
	refreshFailed: boolean;
	onReload?: () => Promise<void>;
	onDone: () => void;
}) {
	const { t } = useTranslate();
	const [reloading, setReloading] = useState(false);
	const first = items[0];
	const last = items.at(-1);
	const skipped = hasSkippedIdentifiers(items);
	return (
		<>
			<ActionPanelBody className="space-y-4">
				<div
					role="status"
					className="space-y-2 rounded-lg border bg-muted/40 p-4 text-sm"
				>
					<p className="flex items-center gap-2 font-medium">
						<IconCheck className="size-4 text-primary" aria-hidden="true" />
						{t(
							"settings.equipment.bulk.createdCount",
							"{count, plural, one {# item registered} other {# items registered}}",
							{ count: items.length },
						)}
					</p>
					{first && last ? (
						<p className="font-mono text-base font-semibold">
							{items.length === 1 ? (
								<span translate="no">{first.identifier}</span>
							) : (
								<>
									<span translate="no">{first.identifier}</span>
									{" – "}
									<span translate="no">{last.identifier}</span>
								</>
							)}
						</p>
					) : null}
					{skipped ? (
						<p className="text-muted-foreground">
							{t(
								"settings.equipment.bulk.skippedNote",
								"Identifiers already reserved in this range were skipped.",
							)}
						</p>
					) : null}
					<p className="text-muted-foreground">
						{t(
							"settings.equipment.bulk.printHelp",
							"Print QR labels for this batch now, or close to return to your equipment register.",
						)}
					</p>
				</div>
				{refreshFailed ? (
					<Alert>
						<IconAlertCircle aria-hidden="true" />
						<AlertDescription className="space-y-2">
							<p>
								{t(
									"settings.equipment.bulk.refreshFailed",
									"Items were registered, but the setup list could not be refreshed. You can print their labels now or retry loading the list.",
								)}
							</p>
							{onReload ? (
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={reloading}
									onClick={() => {
										setReloading(true);
										void onReload().finally(() => setReloading(false));
									}}
								>
									<IconRefresh
										className={`size-4${reloading ? " motion-safe:animate-spin" : ""}`}
										aria-hidden="true"
									/>
									{t("settings.equipment.bulk.retryReload", "Reload setup")}
								</Button>
							) : null}
						</AlertDescription>
					</Alert>
				) : null}
				<div>
					<PrintLabelsButton
						items={items.map(({ id, identifier }) => ({ id, identifier }))}
						variant="default"
					/>
				</div>
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button variant="outline" onClick={onDone}>
					{t("settings.equipment.labels.done", "Done")}
				</Button>
			</ActionPanelFooter>
		</>
	);
}
