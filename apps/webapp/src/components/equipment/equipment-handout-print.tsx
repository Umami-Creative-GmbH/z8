"use client";

import { IconDownload, IconExternalLink, IconFileText, IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useEffect, useRef, useState } from "react";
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
import { printEquipmentHandout } from "@/lib/organization/equipment/actions";
import type {
	EquipmentHandoutPdf,
	EquipmentHandoutPdfLanguage,
} from "@/lib/organization/equipment/handout-contracts";
import {
	type ActionMessage,
	actionErrorMessage,
	type RefusalOverrides,
} from "@/lib/organization-action/action-error-message";
import { unprintableCharacters } from "./equipment-pdf-errors";

const HANDOUT_REFUSALS = {
	AuthorizationError: [
		"settings.equipment.handoutPdf.notAllowed",
		"The handout PDF could not be created. You may only print handouts whose equipment is all in your scope.",
	],
	unprintable_characters: (t, failure) =>
		t(
			"settings.equipment.handoutPdf.unprintable",
			"The handout PDF could not be created. The recorded handout contains {characters}, which the PDF font cannot print. Contact support.",
			{ characters: unprintableCharacters(failure.details?.characters) },
		),
	ValidationError: [
		"settings.equipment.handoutPdf.invalid",
		"The handout PDF could not be created. Reload the page and try again.",
	],
} satisfies RefusalOverrides;
const HANDOUT_FAILED: ActionMessage = [
	"settings.equipment.handoutPdf.failed",
	"The handout PDF could not be created. Try again.",
];

type HandoutFile = { url: string; filename: string };

function pdfFile(printed: EquipmentHandoutPdf): HandoutFile {
	const bytes = Uint8Array.from(atob(printed.pdf), (character) => character.charCodeAt(0));
	const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
	return { url, filename: printed.filename };
}

/** The language names as speakers of each read them, never translated. */
const LANGUAGES: { value: EquipmentHandoutPdfLanguage; name: string }[] = [
	{ value: "de", name: "Deutsch" },
	{ value: "en", name: "English" },
];

function HandoutForm({
	defaultLanguage,
	print,
	onPrinted,
	onCancel,
	cancelLabel,
}: {
	cancelLabel?: string;
	defaultLanguage: EquipmentHandoutPdfLanguage;
	print: (
		language: EquipmentHandoutPdfLanguage,
	) => Promise<Awaited<ReturnType<typeof printEquipmentHandout>> | null>;
	onPrinted: (file: HandoutFile) => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const form = useForm({
		defaultValues: { language: defaultLanguage },
		onSubmit: async ({ value }) => {
			try {
				const result = await print(value.language);
				if (!result) return;
				if (!result.success) {
					toast.error(actionErrorMessage(t, result, HANDOUT_REFUSALS, HANDOUT_FAILED));
					return;
				}
				onPrinted(pdfFile(result.data));
			} catch {
				toast.error(actionErrorMessage(t, null, {}, HANDOUT_FAILED));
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
							<form.Field name="language">
								{(field) => (
									<fieldset disabled={pending} className="space-y-2">
										<legend className="text-sm font-medium">
											{t("settings.equipment.handoutPdf.language", "Language of the document")}
										</legend>
										<RadioGroup
											value={field.state.value}
											onValueChange={(value) => field.handleChange(value === "de" ? "de" : "en")}
											aria-label={t(
												"settings.equipment.handoutPdf.language",
												"Language of the document",
											)}
										>
											{LANGUAGES.map((language) => (
												<Label
													key={language.value}
													lang={language.value}
													className="flex cursor-pointer items-center gap-3 rounded-md border p-3 font-normal has-[[data-checked]]:border-primary"
												>
													<RadioGroupItem value={language.value} aria-label={language.name} />
													<span>{language.name}</span>
												</Label>
											))}
										</RadioGroup>
									</fieldset>
								)}
							</form.Field>
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.equipment.handoutPdf.contentHelp",
									"The document lists what was handed out, as it was recorded, for the employee and the issuing staff member to sign on paper.",
								)}
							</p>
						</ActionPanelBody>
						<ActionPanelFooter>
							<Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
								{cancelLabel ?? t("common.cancel", "Cancel")}
							</Button>
							<Button type="submit" disabled={pending} aria-busy={pending}>
								{pending ? (
									<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
								) : (
									<IconFileText className="size-4" aria-hidden="true" />
								)}
								{t("settings.equipment.handoutPdf.create", "Create PDF")}
							</Button>
						</ActionPanelFooter>
					</>
				)}
			</form.Subscribe>
		</form>
	);
}

function PrintedHandout({ file, onDone }: { file: HandoutFile; onDone: () => void }) {
	const { t } = useTranslate();
	return (
		<>
			<ActionPanelBody className="space-y-3">
				<p className="text-sm" role="status">
					{t("settings.equipment.handoutPdf.ready", "The handout PDF is ready to print and sign.")}
				</p>
				<div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
					<Button asChild>
						<a href={file.url} download={file.filename}>
							<IconDownload className="size-4" aria-hidden="true" />
							{t("settings.equipment.handoutPdf.download", "Download PDF")}
						</a>
					</Button>
					<Button asChild variant="outline">
						<a href={file.url} target="_blank" rel="noopener noreferrer">
							<IconExternalLink className="size-4" aria-hidden="true" />
							{t("settings.equipment.handoutPdf.open", "Open to print")}
						</a>
					</Button>
				</div>
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button variant="outline" onClick={onDone}>
					{t("settings.equipment.handoutPdf.done", "Done")}
				</Button>
			</ActionPanelFooter>
		</>
	);
}

/**
 * The body of an action panel that prints one handout: the language choice,
 * then the created PDF. Mount it per panel opening; unmounting drops a PDF
 * still being created.
 */
export function HandoutPdfPrint({
	handoutId,
	defaultLanguage,
	onDone,
	cancelLabel,
}: {
	handoutId: string;
	defaultLanguage: EquipmentHandoutPdfLanguage;
	onDone: () => void;
	/** The button that leaves without a PDF; "Cancel" unless the panel follows a recorded change. */
	cancelLabel?: string;
}) {
	const [file, setFile] = useState<HandoutFile | null>(null);
	useEffect(() => {
		if (!file) return;
		return () => URL.revokeObjectURL(file.url);
	}, [file]);
	// A response for a closed panel or an unmounted page is dropped, so a late PDF
	// never creates an object URL that no cleanup is left to revoke.
	const generation = useRef(0);
	useEffect(
		() => () => {
			generation.current += 1;
		},
		[],
	);
	const print = async (language: EquipmentHandoutPdfLanguage) => {
		const ticket = ++generation.current;
		try {
			const result = await printEquipmentHandout({ handoutId, language });
			return ticket === generation.current ? result : null;
		} catch (error) {
			if (ticket !== generation.current) return null;
			throw error;
		}
	};
	const done = () => {
		generation.current += 1;
		onDone();
	};
	return file ? (
		<PrintedHandout file={file} onDone={done} />
	) : (
		<HandoutForm
			defaultLanguage={defaultLanguage}
			print={print}
			onPrinted={setFile}
			onCancel={done}
			cancelLabel={cancelLabel}
		/>
	);
}

/**
 * Prints one equipment handout as a receipt PDF (#2168) in German or English,
 * preselected in the employee's language. The server refuses anyone outside the
 * handout's authority; the PDF is created on demand and never stored.
 */
export function PrintHandoutButton({
	handoutId,
	defaultLanguage,
	variant = "outline",
	size,
	accessibleName,
}: {
	handoutId: string;
	defaultLanguage: EquipmentHandoutPdfLanguage;
	variant?: "default" | "outline";
	size?: "sm";
	/** Tells several print buttons on one page apart, e.g. by holder. */
	accessibleName?: string;
}) {
	const { t } = useTranslate();
	const [open, setOpen] = useState(false);
	const title = t("settings.equipment.handoutPdf.print", "Print handout PDF");
	return (
		<>
			<Button
				type="button"
				variant={variant}
				size={size}
				aria-label={accessibleName}
				onClick={() => setOpen(true)}
			>
				<IconFileText className="size-4" aria-hidden="true" />
				{title}
			</Button>
			<ActionPanel open={open} onOpenChange={setOpen}>
				<ActionPanelContent size="compact">
					<ActionPanelHeader>
						<ActionPanelTitle>{title}</ActionPanelTitle>
						<ActionPanelDescription>
							{t(
								"settings.equipment.handoutPdf.description",
								"A receipt of the equipment handed out (Übergabeprotokoll).",
							)}
						</ActionPanelDescription>
					</ActionPanelHeader>
					{open ? (
						<HandoutPdfPrint
							handoutId={handoutId}
							defaultLanguage={defaultLanguage}
							onDone={() => setOpen(false)}
						/>
					) : null}
				</ActionPanelContent>
			</ActionPanel>
		</>
	);
}
