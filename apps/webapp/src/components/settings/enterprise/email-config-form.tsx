"use client";

import {
	IconAlertTriangle,
	IconCircleCheck,
	IconCircleX,
	IconLoader2,
	IconMail,
	IconSend,
	IconServer,
	IconShield,
	IconTrash,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import type {
	EmailConfigInput,
	EmailConfigOutput,
} from "@/app/[locale]/(app)/settings/enterprise/email/actions";
import {
	deleteEmailConfig,
	saveEmailConfig,
	testEmailConfig,
} from "@/app/[locale]/(app)/settings/enterprise/email/actions";
import { useConfirmedAction } from "@/components/settings/confirm-action-dialog";
import { describeFailure } from "@/components/settings/confirm-action-utils";
import { DeleteConfirmDialog } from "@/components/settings/delete-confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { formatDateTime } from "@/lib/datetime/format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { SecretStoreStatus } from "@/lib/vault";
import { useOrganizationTimezone } from "@/stores/organization-settings-store";

interface EmailConfigFormProps {
	initialConfig: EmailConfigOutput | null;
	secretStoreStatus: SecretStoreStatus;
}

function SecretStoreStatusAlert({ secretStoreStatus }: { secretStoreStatus: SecretStoreStatus }) {
	const { t } = useTranslate();

	if (secretStoreStatus.provider === "scaleway") {
		if (secretStoreStatus.available) {
			return (
				<Alert className="mb-4">
					<IconShield className="size-4" aria-hidden="true" />
					<AlertTitle>
						{t(
							"settings.enterprise.email.scalewayConnected",
							"Scaleway Secret Store Ready",
						)}
					</AlertTitle>
					<AlertDescription>
						{t(
							"settings.enterprise.email.scalewayConnectedDesc",
							"This organization has a verified Scaleway Key Manager key for encrypted secret storage.",
						)}
					</AlertDescription>
				</Alert>
			);
		}

		if (secretStoreStatus.reason === "missing-key") {
			return (
				<Alert className="mb-4">
					<IconShield className="size-4" aria-hidden="true" />
					<AlertTitle>
						{t(
							"settings.enterprise.email.scalewayKeyPending",
							"Scaleway Key Not Generated Yet",
						)}
					</AlertTitle>
					<AlertDescription>
						{t(
							"settings.enterprise.email.scalewayKeyPendingDesc",
							"A Scaleway organization key will be generated when you save a secret such as a Resend API key or SMTP password.",
						)}
					</AlertDescription>
				</Alert>
			);
		}

		return (
			<Alert variant="destructive" className="mb-4">
				<IconAlertTriangle className="size-4" aria-hidden="true" />
				<AlertTitle>
					{t(
						"settings.enterprise.email.scalewayUnavailable",
						"Scaleway Secret Store Unavailable",
					)}
				</AlertTitle>
				<AlertDescription>
					{t(
						"settings.enterprise.email.scalewayUnavailableDesc",
						"The configured Scaleway organization key could not be verified. Secrets cannot be stored securely until this is fixed.",
					)}
				</AlertDescription>
			</Alert>
		);
	}

	if (!secretStoreStatus.available) {
		return (
			<Alert variant="destructive" className="mb-4">
				<IconAlertTriangle className="size-4" aria-hidden="true" />
				<AlertTitle>
					{t("settings.enterprise.email.vaultUnavailable", "Vault Unavailable")}
				</AlertTitle>
				<AlertDescription>
					{t(
						"settings.enterprise.email.vaultUnavailableDesc",
						"HashiCorp Vault is not available. Secrets cannot be stored securely.",
					)}
				</AlertDescription>
			</Alert>
		);
	}

	if (secretStoreStatus.sealed) {
		return (
			<Alert variant="destructive" className="mb-4">
				<IconAlertTriangle className="size-4" aria-hidden="true" />
				<AlertTitle>{t("settings.enterprise.email.vaultSealed", "Vault Sealed")}</AlertTitle>
				<AlertDescription>
					{t(
						"settings.enterprise.email.vaultSealedDesc",
						"HashiCorp Vault is sealed. Please unseal it to store secrets.",
					)}
				</AlertDescription>
			</Alert>
		);
	}

	return (
		<Alert className="mb-4">
			<IconShield className="size-4" aria-hidden="true" />
			<AlertTitle>{t("settings.enterprise.email.vaultConnected", "Vault Connected")}</AlertTitle>
			<AlertDescription>
				{t(
					"settings.enterprise.email.vaultConnectedDesc",
					"Secrets are stored securely in HashiCorp Vault.",
				)}
			</AlertDescription>
		</Alert>
	);
}

function useEmailConfigController({
	initialConfig,
	secretStoreStatus,
}: EmailConfigFormProps) {
	const { t } = useTranslate();
	const locale = useLocale();
	const timezone = useOrganizationTimezone();
	const [isPending, startTransition] = useTransition();
	const [testEmail, setTestEmail] = useState("");
	const [isTesting, setIsTesting] = useState(false);

	const defaultValues: EmailConfigInput = {
		transportType: initialConfig?.transportType ?? "resend",
		fromEmail: initialConfig?.fromEmail ?? "",
		fromName: initialConfig?.fromName ?? "",
		isActive: initialConfig?.isActive ?? true,
		resendApiKey: "",
		smtpHost: initialConfig?.smtpHost ?? "",
		smtpPort: initialConfig?.smtpPort ?? 587,
		smtpSecure: initialConfig?.smtpSecure ?? true,
		smtpRequireTls: initialConfig?.smtpRequireTls ?? true,
		smtpIpMode: initialConfig?.smtpIpMode ?? "auto",
		smtpUsername: initialConfig?.smtpUsername ?? "",
		smtpPassword: "",
	};

	const form = useForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			startTransition(async () => {
				const result = await saveEmailConfig(value);
				if (result.success) {
					toast.success(
						t("settings.enterprise.email.saved", "Email configuration saved"),
					);
				} else {
					toast.error(
						actionErrorMessage(t, result, {}, ["settings.enterprise.email.saveFailed", "Failed to save"]),
					);
				}
			});
		},
	});

	const handleTest = async () => {
		if (!testEmail) {
			toast.error(
				t(
					"settings.enterprise.email.testEmailRequired",
					"Please enter a test email address",
				),
			);
			return;
		}

		setIsTesting(true);
		const result = await testEmailConfig({ testEmail }).then(
			(response) => response,
			() => null,
		);
		if (!result) {
			toast.error(
				t("settings.enterprise.email.testFailed", "Failed to send test email"),
			);
			setIsTesting(false);
			return;
		}

		if (result.success) {
			toast.success(
				t("settings.enterprise.email.testSent", "Test email sent successfully"),
			);
		} else {
			toast.error(
				actionErrorMessage(t, result, {}, ["settings.enterprise.email.testFailed", "Failed to send test email"]),
			);
		}

		setIsTesting(false);
	};

	// The deletion stays open until it settles and keeps a failure visible inline.
	const deletion = useConfirmedAction<"configuration">();

	const handleDelete = () =>
		void deletion.confirm(
			async () => {
				const result = await deleteEmailConfig();
				if (!result.success) {
					throw new Error(
						actionErrorMessage(t, result, {}, [
							"settings.enterprise.email.deleteFailed",
							"Failed to delete",
						]),
					);
				}
				toast.success(t("settings.enterprise.email.deleted", "Email configuration deleted"));
			},
			(failure) =>
				describeFailure(failure, t("settings.enterprise.email.deleteFailed", "Failed to delete")),
		);

	return {
		form,
		deletion,
		handleDelete,
		handleTest,
		initialConfig,
		isPending,
		setDeleteDialogOpen: (open: boolean) => {
			if (open) deletion.request("configuration");
			else deletion.onOpenChange(false);
		},
		isTesting,
		locale,
		secretStoreStatus,
		setTestEmail,
		t,
		testEmail,
		timezone,
	};
}

type EmailConfigController = ReturnType<typeof useEmailConfigController>;

function ProviderFieldsSection({
	controller,
}: {
	controller: EmailConfigController;
}) {
	const { form, initialConfig, t } = controller;

	return (
		<>
			<div className="space-y-3">
				<Label id="email-transport-type-label">
					{t("settings.enterprise.email.transportType", "Email Provider")}
				</Label>
				<form.Field name="transportType">
					{(field) => (
						<RadioGroup
							aria-labelledby="email-transport-type-label"
							value={field.state.value}
							onValueChange={(value) =>
								field.handleChange(value as "resend" | "smtp")
							}
							className="flex flex-col gap-3"
						>
							<div className="flex items-center gap-x-2">
								<RadioGroupItem value="resend" id="resend" />
								<Label
									htmlFor="resend"
									className="flex items-center gap-2 cursor-pointer"
								>
									<IconSend className="size-4" aria-hidden="true" />
									Resend
									<Badge variant="secondary" className="text-xs">
										{t("settings.enterprise.email.recommended", "Recommended")}
									</Badge>
								</Label>
							</div>
							<div className="flex items-center gap-x-2">
								<RadioGroupItem value="smtp" id="smtp" />
								<Label
									htmlFor="smtp"
									className="flex items-center gap-2 cursor-pointer"
								>
									<IconServer className="size-4" aria-hidden="true" />
									{t("settings.enterprise.email.smtpServer", "SMTP Server")}
								</Label>
							</div>
						</RadioGroup>
					)}
				</form.Field>
			</div>
			<Separator />
			<div className="grid gap-4 @xl/main:grid-cols-2">
				<form.Field name="fromEmail">
					{(field) => (
						<div className="space-y-2">
							<Label htmlFor="fromEmail">
								{t("settings.enterprise.email.fromEmail", "From Email")} *
							</Label>
							<Input
								id="fromEmail"
								type="email"
								placeholder="noreply@yourdomain.com"
								value={field.state.value}
								onChange={(e) => field.handleChange(e.target.value)}
								onBlur={field.handleBlur}
								required
							/>
						</div>
					)}
				</form.Field>

				<form.Field name="fromName">
					{(field) => (
						<div className="space-y-2">
							<Label htmlFor="fromName">
								{t("settings.enterprise.email.fromName", "From Name")}
							</Label>
							<Input
								id="fromName"
								placeholder={t(
									"settings.enterprise.emailConfig.yourCompanyName",
									"Your Company Name",
								)}
								value={field.state.value ?? ""}
								onChange={(e) => field.handleChange(e.target.value)}
								onBlur={field.handleBlur}
							/>
						</div>
					)}
				</form.Field>
			</div>
			<form.Subscribe<EmailConfigInput["transportType"]>
				selector={(state) => state.values.transportType}
			>
				{(transportType: EmailConfigInput["transportType"]) =>
					transportType === "resend" && (
						<div className="space-y-4 rounded-lg border p-4">
							<h4 className="font-medium flex items-center gap-2">
								<IconSend className="size-4" />
								{t(
									"settings.enterprise.email.resendConfig",
									"Resend Configuration",
								)}
							</h4>
							<form.Field name="resendApiKey">
								{(field) => (
									<div className="space-y-2">
										<Label htmlFor="resendApiKey">
											{t("settings.enterprise.email.apiKey", "API Key")}
											{initialConfig?.hasResendApiKey && (
												<Badge variant="outline" className="ml-2 text-xs">
													<IconCircleCheck className="size-3 mr-1" />
													{t("settings.enterprise.email.secretSet", "Set")}
												</Badge>
											)}
										</Label>
										<Input
											id="resendApiKey"
											type="password"
											className="max-w-md"
											placeholder={
												initialConfig?.hasResendApiKey ? "••••••••" : "re_..."
											}
											value={field.state.value ?? ""}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
										<p className="text-xs text-muted-foreground">
											{t(
												"settings.enterprise.email.apiKeyHint",
												"Leave blank to keep existing key. Get your API key from resend.com",
											)}
										</p>
									</div>
								)}
							</form.Field>
						</div>
					)
				}
			</form.Subscribe>
		</>
	);
}

function SmtpConfigurationSection({ controller }: { controller: EmailConfigController }) {
	const { form, initialConfig, t } = controller;

	return (
		<form.Subscribe<EmailConfigInput["transportType"]>
			selector={(state) => state.values.transportType}
		>
			{(transportType: EmailConfigInput["transportType"]) =>
				transportType === "smtp" && (
					<div className="space-y-4 rounded-lg border p-4">
						<h4 className="font-medium flex items-center gap-2">
							<IconServer className="size-4" />
							{t("settings.enterprise.email.smtpConfig", "SMTP Configuration")}
						</h4>

						<div className="grid gap-4 @xl/main:grid-cols-2">
							<form.Field name="smtpHost">
								{(field) => (
									<div className="space-y-2">
										<Label htmlFor="smtpHost">
											{t("settings.enterprise.email.smtpHost", "SMTP Host")} *
										</Label>
										<Input
											id="smtpHost"
											placeholder="smtp.example.com"
											value={field.state.value ?? ""}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
									</div>
								)}
							</form.Field>

							<form.Field name="smtpPort">
								{(field) => (
									<div className="space-y-2">
										<Label htmlFor="smtpPort">
											{t("settings.enterprise.email.smtpPort", "Port")} *
										</Label>
										<Input
											id="smtpPort"
											type="number"
											placeholder="587"
											value={field.state.value ?? 587}
											onChange={(e) =>
												field.handleChange(Number.parseInt(e.target.value, 10))
											}
											onBlur={field.handleBlur}
										/>
									</div>
								)}
							</form.Field>
						</div>

						<form.Field name="smtpIpMode">
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="smtpIpMode">
										{t("settings.enterprise.email.smtpIpMode", "IP mode")}
									</Label>
									<select
										id="smtpIpMode"
										aria-label={t(
											"settings.enterprise.email.smtpIpMode",
											"IP mode",
										)}
										className="h-10 w-full max-w-md rounded-md border border-input bg-background px-3 py-2 text-sm"
										value={field.state.value ?? "auto"}
										onChange={(event) =>
											field.handleChange(
												event.target.value as "auto" | "ipv4" | "ipv6",
											)
										}
										onBlur={field.handleBlur}
									>
										<option value="auto">
											{t("settings.enterprise.email.smtpIpMode.auto", "Auto")}
										</option>
										<option value="ipv4">
											{t(
												"settings.enterprise.email.smtpIpMode.ipv4",
												"IPv4 only",
											)}
										</option>
										<option value="ipv6">
											{t(
												"settings.enterprise.email.smtpIpMode.ipv6",
												"IPv6 only",
											)}
										</option>
									</select>
									<p className="text-xs text-muted-foreground">
										{t(
											"settings.enterprise.email.smtpIpModeHint",
											"Use Auto unless your SMTP provider requires a specific IP family.",
										)}
									</p>
								</div>
							)}
						</form.Field>

						<div className="grid gap-4 @xl/main:grid-cols-2">
							<form.Field name="smtpUsername">
								{(field) => (
									<div className="space-y-2">
										<Label htmlFor="smtpUsername">
											{t("settings.enterprise.email.smtpUsername", "Username")} *
										</Label>
										<Input
											id="smtpUsername"
											placeholder="user@example.com"
											value={field.state.value ?? ""}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
									</div>
								)}
							</form.Field>

							<form.Field name="smtpPassword">
								{(field) => (
									<div className="space-y-2">
										<Label htmlFor="smtpPassword">
											{t("settings.enterprise.email.smtpPassword", "Password")}
											{initialConfig?.hasSmtpPassword && (
												<Badge variant="outline" className="ml-2 text-xs">
													<IconCircleCheck className="size-3 mr-1" />
													{t("settings.enterprise.email.secretSet", "Set")}
												</Badge>
											)}
										</Label>
										<Input
											id="smtpPassword"
											type="password"
											placeholder={
												initialConfig?.hasSmtpPassword ? "••••••••" : ""
											}
											value={field.state.value ?? ""}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
										<p className="text-xs text-muted-foreground">
											{t(
												"settings.enterprise.email.passwordHint",
												"Leave blank to keep existing password",
											)}
										</p>
									</div>
								)}
							</form.Field>
						</div>

						<div className="flex flex-col gap-3">
							<form.Field name="smtpSecure">
								{(field) => (
									<div className="flex items-center gap-x-2">
										<Checkbox
											id="smtpSecure"
											checked={field.state.value ?? true}
											onCheckedChange={(checked) =>
												field.handleChange(checked === true)
											}
										/>
										<Label htmlFor="smtpSecure" className="cursor-pointer">
											{t(
												"settings.enterprise.email.smtpSecure",
												"Use TLS (port 465)",
											)}
										</Label>
									</div>
								)}
							</form.Field>

							<form.Field name="smtpRequireTls">
								{(field) => (
									<div className="flex items-center gap-x-2">
										<Checkbox
											id="smtpRequireTls"
											checked={field.state.value ?? true}
											onCheckedChange={(checked) =>
												field.handleChange(checked === true)
											}
										/>
										<Label htmlFor="smtpRequireTls" className="cursor-pointer">
											{t(
												"settings.enterprise.email.smtpRequireTls",
												"Require STARTTLS upgrade",
											)}
										</Label>
									</div>
								)}
							</form.Field>
						</div>
					</div>
				)
			}
		</form.Subscribe>
	);
}

function EmailStatusSection({ controller }: { controller: EmailConfigController }) {
	const {
		form,
		handleTest,
		initialConfig,
		isTesting,
		locale,
		setTestEmail,
		t,
		testEmail,
		timezone,
	} = controller;

	return (
		<>
			<form.Field name="isActive">
				{(field) => (
					<div className="flex items-center gap-x-2">
						<Checkbox
							id="isActive"
							checked={field.state.value}
							onCheckedChange={(checked) =>
								field.handleChange(checked === true)
							}
						/>
						<Label htmlFor="isActive" className="cursor-pointer">
							{t(
								"settings.enterprise.email.isActive",
								"Enable this email configuration",
							)}
						</Label>
					</div>
				)}
			</form.Field>
			{initialConfig?.lastTestAt && (
				<div className="rounded-lg border p-4 space-y-2">
					<h4 className="font-medium">{t("settings.enterprise.email.lastTest", "Last Test")}</h4>
					<div className="flex flex-wrap items-center gap-2 text-sm">
						{initialConfig.lastTestSuccess ? (
							<>
								<IconCircleCheck
									className="size-4 text-success"
									aria-hidden="true"
								/>
								<span className="text-success">
									{t("settings.enterprise.email.testSuccess", "Success")}
								</span>
							</>
						) : (
							<>
								<IconCircleX className="size-4 text-destructive" aria-hidden="true" />
								<span className="text-destructive">
									{t("settings.enterprise.email.testFailure", "Failed")}
								</span>
							</>
						)}
						<span className="text-muted-foreground">
							{formatDateTime(new Date(initialConfig.lastTestAt), {
								locale,
								timezone,
							})}
						</span>
					</div>
					{initialConfig.lastTestError && (
						<p className="break-words text-sm text-destructive">{initialConfig.lastTestError}</p>
					)}
				</div>
			)}
			{initialConfig && (
				<>
					<Separator />
					<div className="space-y-3">
						<Label htmlFor="testEmail">
							{t(
								"settings.enterprise.email.testSection",
								"Send Test Email",
							)}
						</Label>
						<div className="flex max-w-md flex-col gap-2 @xl/main:flex-row">
							<Input
								id="testEmail"
								type="email"
								placeholder="test@example.com"
								value={testEmail}
								onChange={(e) => setTestEmail(e.target.value)}
								className="min-w-0 flex-1"
							/>
							<Button
								type="button"
								variant="outline"
								onClick={handleTest}
								disabled={isTesting || !testEmail}
							>
								{isTesting ? (
									<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
								) : (
									<IconSend className="size-4" aria-hidden="true" />
								)}
								{t("settings.enterprise.email.sendTest", "Send Test")}
							</Button>
						</div>
					</div>
				</>
			)}
		</>
	);
}

function EmailConfigFooter({
	controller,
}: {
	controller: EmailConfigController;
}) {
	const { form, initialConfig, isPending, setDeleteDialogOpen, t } = controller;

	return (
		<CardFooter className="flex flex-wrap justify-between gap-2">
			{initialConfig && (
				<Button
					type="button"
					variant="destructive"
					onClick={() => setDeleteDialogOpen(true)}
					disabled={isPending}
				>
					<IconTrash className="size-4" aria-hidden="true" />
					{t("settings.enterprise.email.delete", "Delete Configuration")}
				</Button>
			)}
			<div className="flex-1" />
			<form.Subscribe<[boolean, boolean]>
				selector={(state) => [state.isDirty, state.isSubmitting]}
			>
				{([isDirty, isSubmitting]: [boolean, boolean]) => (
					<Button
						type="submit"
						disabled={
							isPending || isSubmitting || (!isDirty && !!initialConfig)
						}
					>
						{(isPending || isSubmitting) && (
							<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
						)}
						{initialConfig
							? t("settings.enterprise.email.save", "Save Changes")
							: t("settings.enterprise.email.create", "Create Configuration")}
					</Button>
				)}
			</form.Subscribe>
		</CardFooter>
	);
}

export function EmailConfigForm(props: EmailConfigFormProps) {
	const controller = useEmailConfigController(props);

	// The page heading already carries the delivery description; the card only names its section.
	return (
		<>
			<form action={() => controller.form.handleSubmit()}>
				<Card layout="split">
					<CardHeader>
						<CardTitle className="flex items-center gap-2">
							<IconMail className="size-5" aria-hidden="true" />
							{controller.t(
								"settings.enterprise.email.title",
								"Email Configuration",
							)}
						</CardTitle>
					</CardHeader>
					<CardContent className="space-y-6">
						<SecretStoreStatusAlert
							secretStoreStatus={controller.secretStoreStatus}
						/>
						<ProviderFieldsSection controller={controller} />
						<SmtpConfigurationSection controller={controller} />
						<EmailStatusSection controller={controller} />
					</CardContent>
					<EmailConfigFooter controller={controller} />
				</Card>
			</form>
			<DeleteConfirmDialog
				open={controller.deletion.open}
				onOpenChange={controller.deletion.onOpenChange}
				title={controller.t("settings.enterprise.email.deleteTitle", "Delete email configuration?")}
				description={controller.t(
					"settings.enterprise.email.deleteConfirmNamed",
					"Delete the email configuration for {fromEmail}? Organization emails will use the system default sender again.",
					{ fromEmail: controller.initialConfig?.fromEmail ?? "" },
				)}
				confirmLabel={controller.t("settings.enterprise.email.delete", "Delete Configuration")}
				isDeleting={controller.deletion.isPending}
				error={controller.deletion.error}
				onConfirm={controller.handleDelete}
			/>
		</>
	);
}
