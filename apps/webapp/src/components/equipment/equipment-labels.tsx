"use client";

import { IconDownload, IconExternalLink, IconLoader2, IconPrinter } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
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
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { printEquipmentLabels } from "@/lib/organization/equipment/actions";
import {
	EQUIPMENT_LABEL_SHEET,
	EQUIPMENT_LABEL_SHEET_POSITIONS,
	type EquipmentLabelLayout,
	type EquipmentLabelPdf,
} from "@/lib/organization/equipment/label-contracts";
import {
	type ActionMessage,
	actionErrorMessage,
	type RefusalOverrides,
} from "@/lib/organization-action/action-error-message";
import { cn } from "@/lib/utils";

/** An item whose label can be printed: its identity, and its identifier for people. */
export type LabelItem = { id: string; identifier: string };

const NOT_IN_SCOPE: ActionMessage = [
	"settings.equipment.labels.notAllowed",
	"Labels could not be printed. You may only print labels for items in your scope.",
];
const LABEL_REFUSALS = {
	AuthorizationError: NOT_IN_SCOPE,
	ValidationError: [
		"settings.equipment.labels.invalid",
		"Labels could not be printed. Reload equipment and select the items again.",
	],
} satisfies RefusalOverrides;
const LABEL_FAILED: ActionMessage = [
	"settings.equipment.labels.failed",
	"Labels could not be printed. Try again.",
];

type LabelFile = { url: string; filename: string };

function pdfFile(printed: EquipmentLabelPdf): LabelFile {
	const bytes = Uint8Array.from(atob(printed.pdf), (character) => character.charCodeAt(0));
	const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
	return { url, filename: printed.filename };
}

const positions = Array.from({ length: EQUIPMENT_LABEL_SHEET_POSITIONS }, (_, index) => index + 1);

/** Which sheet positions the labels fill, numbered from 1, left to right and top to bottom. */
function StartPositionField({
	value,
	count,
	disabled,
	onChange,
}: {
	value: number;
	count: number;
	disabled: boolean;
	onChange: (position: number) => void;
}) {
	const { t } = useTranslate();
	const last = value + count - 1;
	return (
		<fieldset disabled={disabled} className="space-y-2">
			<legend className="text-sm font-medium">
				{t("settings.equipment.labels.startPosition", "Start position")}
			</legend>
			<p className="text-sm text-muted-foreground">
				{t(
					"settings.equipment.labels.startHelp",
					"On a partly used sheet, choose the first free label. Positions run left to right, top to bottom.",
				)}
			</p>
			<div
				className="grid w-full max-w-56 gap-1 rounded-md border bg-muted/40 p-1.5"
				style={{ gridTemplateColumns: `repeat(${EQUIPMENT_LABEL_SHEET.columns}, minmax(0, 1fr))` }}
			>
				{positions.map((position) => {
					const filled = position >= value && position <= last;
					return (
						<label
							key={position}
							className={cn(
								"flex h-7 cursor-pointer items-center justify-center rounded-sm border text-xs tabular-nums transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
								filled
									? "border-primary bg-primary text-primary-foreground"
									: position < value
										? "border-dashed bg-transparent text-muted-foreground/60"
										: "bg-background text-muted-foreground hover:bg-accent",
							)}
						>
							<input
								type="radio"
								name="startPosition"
								className="sr-only"
								value={position}
								checked={position === value}
								onChange={() => onChange(position)}
								aria-label={t("settings.equipment.labels.position", "Position {position}", {
									position,
								})}
							/>
							<span aria-hidden="true">{position}</span>
						</label>
					);
				})}
			</div>
			<p className="text-sm tabular-nums" aria-live="polite">
				{last > EQUIPMENT_LABEL_SHEET_POSITIONS
					? value === EQUIPMENT_LABEL_SHEET_POSITIONS
						? t(
								"settings.equipment.labels.overflowOne",
								"Prints at position {start} of this sheet and continues on a new sheet.",
								{ start: value },
							)
						: t(
								"settings.equipment.labels.overflowRange",
								"Prints at positions {start}–{end} of this sheet and continues on a new sheet.",
								{ start: value, end: EQUIPMENT_LABEL_SHEET_POSITIONS },
							)
					: count === 1
						? t("settings.equipment.labels.fitsOne", "Prints at position {start}.", {
								start: value,
							})
						: t("settings.equipment.labels.fitsRange", "Prints at positions {start}–{end}.", {
								start: value,
								end: last,
							})}
			</p>
		</fieldset>
	);
}

function LabelForm({
	items,
	onPrinted,
	onCancel,
}: {
	items: LabelItem[];
	onPrinted: (file: LabelFile) => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const form = useForm({
		defaultValues: { layout: "sheet" as EquipmentLabelLayout, startPosition: 1 },
		onSubmit: async ({ value }) => {
			try {
				const result = await printEquipmentLabels({
					itemIds: items.map((item) => item.id),
					layout: value.layout,
					startPosition: value.layout === "sheet" ? value.startPosition : 1,
				});
				if (!result.success) {
					toast.error(actionErrorMessage(t, result, LABEL_REFUSALS, LABEL_FAILED));
					return;
				}
				onPrinted(pdfFile(result.data));
			} catch {
				toast.error(actionErrorMessage(t, null, {}, LABEL_FAILED));
			}
		},
	});
	return (
		<form
			noValidate
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
		>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(pending) => (
					<>
						<ActionPanelBody className="min-w-0 space-y-5">
							<form.Field name="layout">
								{(field) => (
									<fieldset disabled={pending} className="space-y-2">
										<legend className="text-sm font-medium">
											{t("settings.equipment.labels.layout", "Layout")}
										</legend>
										<RadioGroup
											value={field.state.value}
											onValueChange={(value) =>
												field.handleChange(value === "single" ? "single" : "sheet")
											}
											aria-label={t("settings.equipment.labels.layout", "Layout")}
										>
											<Label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal has-[[data-checked]]:border-primary">
												<RadioGroupItem value="sheet" className="mt-0.5" />
												<span className="space-y-0.5">
													<span className="block font-medium">
														{t("settings.equipment.labels.sheet", "A4 sheet")}
													</span>
													<span className="block text-sm text-muted-foreground">
														{t(
															"settings.equipment.labels.sheetHelp",
															"24 labels of 70 × 37 mm, 3 across and 8 down.",
														)}
													</span>
												</span>
											</Label>
											<Label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal has-[[data-checked]]:border-primary">
												<RadioGroupItem value="single" className="mt-0.5" />
												<span className="space-y-0.5">
													<span className="block font-medium">
														{t("settings.equipment.labels.single", "Single label")}
													</span>
													<span className="block text-sm text-muted-foreground">
														{t(
															"settings.equipment.labels.singleHelp",
															"One 62 × 29 mm label per page, for label printers.",
														)}
													</span>
												</span>
											</Label>
										</RadioGroup>
									</fieldset>
								)}
							</form.Field>
							<form.Subscribe selector={(state) => state.values.layout}>
								{(layout) =>
									layout === "sheet" ? (
										<form.Field name="startPosition">
											{(field) => (
												<StartPositionField
													value={field.state.value}
													count={items.length}
													disabled={pending}
													onChange={field.handleChange}
												/>
											)}
										</form.Field>
									) : null
								}
							</form.Subscribe>
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.equipment.labels.contentHelp",
									"Each label shows a QR code that opens the item's page, its identifier, type and your organization's name. It never names the holder.",
								)}
							</p>
						</ActionPanelBody>
						<ActionPanelFooter>
							<Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
								{t("common.cancel", "Cancel")}
							</Button>
							<Button type="submit" disabled={pending} aria-busy={pending}>
								{pending ? (
									<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
								) : (
									<IconPrinter className="size-4" aria-hidden="true" />
								)}
								{t("settings.equipment.labels.create", "Create PDF")}
							</Button>
						</ActionPanelFooter>
					</>
				)}
			</form.Subscribe>
		</form>
	);
}

function PrintedLabels({ file, onDone }: { file: LabelFile; onDone: () => void }) {
	const { t } = useTranslate();
	return (
		<>
			<ActionPanelBody className="space-y-3">
				<p className="text-sm" role="status">
					{t(
						"settings.equipment.labels.ready",
						"The labels are ready. Print at 100 % (actual size) so they match the label sheet.",
					)}
				</p>
				<div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
					<Button asChild>
						<a href={file.url} download={file.filename}>
							<IconDownload className="size-4" aria-hidden="true" />
							{t("settings.equipment.labels.download", "Download PDF")}
						</a>
					</Button>
					<Button asChild variant="outline">
						<a href={file.url} target="_blank" rel="noopener noreferrer">
							<IconExternalLink className="size-4" aria-hidden="true" />
							{t("settings.equipment.labels.open", "Open to print")}
						</a>
					</Button>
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

/**
 * Prints equipment labels (#2105) for the given individually identified items:
 * from an item's page, or for the items selected on the Items tab. The server
 * refuses any item outside the reader's authority.
 */
export function PrintLabelsButton({
	items,
	variant = "outline",
	size,
}: {
	items: LabelItem[];
	variant?: "default" | "outline";
	size?: "sm";
}) {
	const { t } = useTranslate();
	const [open, setOpen] = useState(false);
	const [file, setFile] = useState<LabelFile | null>(null);
	useEffect(() => {
		if (!file) return;
		return () => URL.revokeObjectURL(file.url);
	}, [file]);
	const close = () => {
		setOpen(false);
		setFile(null);
	};
	const [only] = items;
	return (
		<>
			<Button
				type="button"
				variant={variant}
				size={size}
				disabled={items.length === 0}
				onClick={() => setOpen(true)}
			>
				<IconPrinter className="size-4" aria-hidden="true" />
				{items.length === 1 && only
					? t("settings.equipment.labels.printOne", "Print label")
					: t("settings.equipment.labels.printMany", "Print labels ({count})", {
							count: items.length,
						})}
			</Button>
			<ActionPanel
				open={open}
				onOpenChange={(next) => {
					if (!next) close();
				}}
			>
				<ActionPanelContent size="compact">
					<ActionPanelHeader>
						<ActionPanelTitle>
							{t("settings.equipment.labels.title", "Print equipment labels")}
						</ActionPanelTitle>
						<ActionPanelDescription className="break-words">
							{items.length === 1 && only ? (
								<span translate="no">{only.identifier}</span>
							) : (
								t(
									"settings.equipment.labels.count",
									"{count, plural, one {# label} other {# labels}}",
									{
										count: items.length,
									},
								)
							)}
						</ActionPanelDescription>
					</ActionPanelHeader>
					{file ? (
						<PrintedLabels file={file} onDone={close} />
					) : (
						<LabelForm items={items} onPrinted={setFile} onCancel={close} />
					)}
				</ActionPanelContent>
			</ActionPanel>
		</>
	);
}
