"use client";

import { actionData } from "@/components/settings/enterprise/action-data";
import { IconLoader2, IconUpload, IconX } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import Image from "next/image";
import type { SetStateAction } from "react";
import { useForm } from "@tanstack/react-form";
import { useStore } from "@tanstack/react-store";
import { toast } from "sonner";
import { updateBrandingAction } from "@/app/[locale]/(app)/settings/enterprise/actions";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { useImageUpload } from "@/hooks/use-image-upload";
import type { OrganizationBranding } from "@/lib/domain";
import { parseBrandColor } from "@/lib/domain/brand-colors";

interface BrandingFormProps {
	initialBranding: OrganizationBranding;
	organizationId: string;
}

function useBrandingFormController({ initialBranding, organizationId }: BrandingFormProps) {
	const { t } = useTranslate();
	const form = useForm({
		defaultValues: initialBranding,
		onSubmit: async ({ value }) => {
			try {
				await actionData(updateBrandingAction(value));
				if (form.store.state.values === value) form.reset(value, { keepDefaultValues: true });
				toast.success(t("settings.branding.saveSuccess", "Branding settings saved"));
			} catch {
				toast.error(t("settings.branding.saveFailed", "Failed to save branding settings"));
			}
		},
	});
	const branding = useStore(form.store, (state) => state.values);
	const isSaving = useStore(form.store, (state) => state.isSubmitting);
	const setBranding = (update: SetStateAction<OrganizationBranding>) => {
		const previous = form.store.state.values;
		const next = typeof update === "function" ? update(previous) : update;
		for (const field of ["logoUrl", "backgroundImageUrl", "appName"] as const) {
			if (next[field] !== previous[field]) form.setFieldValue(field, next[field]);
		}
	};

	// Logo upload
	const logoUpload = useImageUpload({
		uploadType: "branding-logo",
		organizationId,
		maxFileSize: 2 * 1024 * 1024, // 2MB
		onSuccess: (url) => {
			setBranding((prev) => ({ ...prev, logoUrl: url }));
			toast.success(t("settings.branding.logoUploadSuccess", "Logo uploaded successfully"));
		},
		onError: (error) => {
			toast.error(
				error.message || t("settings.branding.logoUploadFailed", "Failed to upload logo"),
			);
		},
	});

	// Background upload
	const backgroundUpload = useImageUpload({
		uploadType: "branding-background",
		organizationId,
		maxFileSize: 5 * 1024 * 1024, // 5MB
		onSuccess: (url) => {
			setBranding((prev) => ({ ...prev, backgroundImageUrl: url }));
			toast.success(
				t("settings.branding.backgroundUploadSuccess", "Background image uploaded successfully"),
			);
		},
		onError: (error) => {
			toast.error(
				error.message ||
					t("settings.branding.backgroundUploadFailed", "Failed to upload background image"),
			);
		},
	});

	const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (file) {
			logoUpload.addFile(file);
		}
	};

	const handleBackgroundChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (file) {
			backgroundUpload.addFile(file);
		}
	};

	const handleSave = () => form.handleSubmit();

	return {
		backgroundUpload,
		branding,
		form,
		handleBackgroundChange,
		handleLogoChange,
		handleSave,
		isSaving,
		logoUpload,
		setBranding,
		t,
	};
}

type BrandingFormController = ReturnType<typeof useBrandingFormController>;

function LogoCard({ controller }: { controller: BrandingFormController }) {
	const { branding, handleLogoChange, logoUpload, setBranding, t } = controller;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>{t("settings.branding.logo.title", "Logo")}</CardTitle>
				<CardDescription>
					{t(
						"settings.branding.logo.description",
						"Upload your organization logo to display on the login page.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex flex-wrap items-center gap-4 @xl/main:flex-nowrap @xl/main:gap-6">
					<div className="relative size-20 shrink-0 rounded-lg border bg-muted flex items-center justify-center overflow-hidden">
						{logoUpload.previewUrl || branding.logoUrl ? (
							<Image
								src={logoUpload.previewUrl || branding.logoUrl || ""}
								alt={t("settings.branding.logo.preview", "Logo preview")}
								fill
								sizes="80px"
								// The storage host is runtime configuration, unknown to the image optimizer.
								unoptimized
								className="object-contain"
							/>
						) : (
							<IconUpload className="size-8 text-muted-foreground" aria-hidden="true" />
						)}
					</div>
					<div className="min-w-0 flex-1 basis-56">
						<Input
							type="file"
							accept="image/*"
							onChange={handleLogoChange}
							disabled={logoUpload.isUploading}
							className="w-full max-w-xs"
							aria-label={t(
								"settings.branding.logo.upload",
								"Upload logo image",
							)}
						/>
						<p className="text-sm text-muted-foreground mt-2">
							{t(
								"settings.branding.logo.hint",
								"Recommended: 200x200px, PNG or SVG with transparent background",
							)}
						</p>
						{logoUpload.isUploading && (
							<p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
								{t("common.uploading", "Uploading...")} {logoUpload.progress}%
							</p>
						)}
					</div>
					{branding.logoUrl && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() =>
								setBranding((prev) => ({ ...prev, logoUrl: null }))
							}
							aria-label={t("settings.branding.logo.remove", "Remove logo")}
						>
							<IconX className="size-4" aria-hidden="true" />
						</Button>
					)}
				</div>
			</CardContent>
		</Card>
	);
}

function BackgroundImageCard({
	controller,
}: {
	controller: BrandingFormController;
}) {
	const { backgroundUpload, branding, handleBackgroundChange, setBranding, t } =
		controller;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>
					{t("settings.branding.background.title", "Background Image")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.branding.background.description",
						"Upload a custom background image for the login page.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex flex-wrap items-start gap-4 @xl/main:flex-nowrap @xl/main:gap-6">
					<div className="relative h-32 w-48 max-w-full shrink-0 rounded-lg border bg-muted flex items-center justify-center overflow-hidden">
						{backgroundUpload.previewUrl || branding.backgroundImageUrl ? (
							<Image
								src={
									backgroundUpload.previewUrl ||
									branding.backgroundImageUrl ||
									""
								}
								alt={t(
									"settings.branding.background.preview",
									"Background preview",
								)}
								fill
								sizes="192px"
								unoptimized
								className="object-cover"
							/>
						) : (
							<IconUpload className="size-8 text-muted-foreground" aria-hidden="true" />
						)}
					</div>
					<div className="min-w-0 flex-1 basis-56">
						<Input
							type="file"
							accept="image/*"
							onChange={handleBackgroundChange}
							disabled={backgroundUpload.isUploading}
							className="w-full max-w-xs"
							aria-label={t(
								"settings.branding.background.upload",
								"Upload background image",
							)}
						/>
						<p className="text-sm text-muted-foreground mt-2">
							{t(
								"settings.branding.background.hint",
								"Recommended: 1920x1080px or larger, high quality JPEG or PNG",
							)}
						</p>
						{backgroundUpload.isUploading && (
							<p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
								{t("common.uploading", "Uploading...")} {backgroundUpload.progress}%
							</p>
						)}
					</div>
					{branding.backgroundImageUrl && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() =>
								setBranding((prev) => ({ ...prev, backgroundImageUrl: null }))
							}
							aria-label={t(
								"settings.branding.background.remove",
								"Remove background",
							)}
						>
							<IconX className="size-4" aria-hidden="true" />
						</Button>
					)}
				</div>
			</CardContent>
		</Card>
	);
}

function AppNameCard({ controller }: { controller: BrandingFormController }) {
	const { branding, setBranding, t } = controller;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>
					{t("settings.branding.appName.title", "App Name")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.branding.appName.description",
						"Override the default app name shown on the login page.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<Label htmlFor="appName" className="sr-only">
					{t("settings.branding.appName.title", "App Name")}
				</Label>
				<Input
					id="appName"
					placeholder="z8"
					value={branding.appName || ""}
					onChange={(e) =>
						setBranding((prev) => ({
							...prev,
							appName: e.target.value || null,
						}))
					}
					className="max-w-xs"
				/>
			</CardContent>
		</Card>
	);
}

function BrandColorField({
	controller,
	name,
	label,
	hint,
	hexLabel,
	pickerDefault,
}: {
	controller: BrandingFormController;
	name: "primaryColor" | "accentColor";
	label: string;
	hint: string;
	hexLabel: string;
	pickerDefault: string;
}) {
	const { form, t } = controller;
	const validate = ({ value }: { value: string | null }) =>
		value === null || parseBrandColor(value)
			? undefined
			: t("settings.branding.colors.invalid", "Enter a hex color such as #3b82f6, or reset it.");

	return (
		// onMount: colors saved before hex validation existed show their error right away.
		<form.Field name={name} validators={{ onMount: validate, onChange: validate }}>
			{(field) => {
				const hasError = fieldHasError(field);
				return (
					<TFormItem className="min-w-0">
						<TFormLabel htmlFor={name} hasError={hasError}>
							{label}
						</TFormLabel>
						<TFormDescription>{hint}</TFormDescription>
						<div className="flex flex-wrap items-center gap-3">
							<Input
								id={name}
								type="color"
								// The native picker only accepts #rrggbb.
								value={parseBrandColor(field.state.value) ?? pickerDefault}
								onChange={(e) => field.handleChange(e.target.value)}
								className="w-16 h-10 p-1 cursor-pointer"
							/>
							<TFormControl hasError={hasError}>
								<Input
									value={field.state.value ?? ""}
									placeholder={pickerDefault}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.target.value || null)}
									className="max-w-32"
									aria-label={hexLabel}
								/>
							</TFormControl>
							{field.state.value && (
								<Button variant="ghost" size="sm" onClick={() => field.handleChange(null)}>
									{t("common.reset", "Reset")}
								</Button>
							)}
						</div>
						<TFormMessage field={field} />
					</TFormItem>
				);
			}}
		</form.Field>
	);
}

function ThemeColorsCard({
	controller,
}: {
	controller: BrandingFormController;
}) {
	const { t } = controller;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>
					{t("settings.branding.colors.title", "Theme Colors")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.branding.colors.appDescription",
						"Customize the primary and accent colors of the app and login page on your organization's domains.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="grid gap-6 @xl/main:grid-cols-2">
					<BrandColorField
						controller={controller}
						name="primaryColor"
						label={t("settings.branding.colors.primary", "Primary Color")}
						hint={t(
							"settings.branding.colors.primaryHint",
							"Used for buttons, links, and focus states",
						)}
						hexLabel={t(
							"settings.branding.colors.primaryHex",
							"Primary color hex value",
						)}
						pickerDefault="#3b82f6"
					/>
					<BrandColorField
						controller={controller}
						name="accentColor"
						label={t("settings.branding.colors.accent", "Accent Color (Optional)")}
						hint={t(
							"settings.branding.colors.accentHint",
							"Secondary color for highlights",
						)}
						hexLabel={t(
							"settings.branding.colors.accentHex",
							"Accent color hex value",
						)}
						pickerDefault="#10b981"
					/>
				</div>
			</CardContent>
		</Card>
	);
}

export function BrandingForm(props: BrandingFormProps) {
	const controller = useBrandingFormController(props);

	return (
		<div className="space-y-6">
			<LogoCard controller={controller} />
			<BackgroundImageCard controller={controller} />
			<AppNameCard controller={controller} />
			<ThemeColorsCard controller={controller} />
			<div className="flex justify-end">
				<Button
					onClick={controller.handleSave}
					disabled={controller.isSaving}
					size="lg"
				>
					{controller.isSaving ? (
						<>
							<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
							{controller.t("common.saving", "Saving...")}
						</>
					) : (
						controller.t("settings.branding.save", "Save Branding Settings")
					)}
				</Button>
			</div>
		</div>
	);
}
