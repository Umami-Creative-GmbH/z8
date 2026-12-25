"use client";

import { useViewRefresh } from "@/components/providers/view-refresh-provider";

import { IconCheck, IconLoader2, IconPlugConnected, IconTrash, IconX } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
	deleteStorageConfigAction,
	getStorageConfigAction,
	type StorageConfigResult,
	saveStorageConfigAction,
	testStorageConnectionAction,
} from "@/app/[locale]/(app)/settings/export/actions";
import { useConfirmedAction } from "@/components/settings/confirm-action-dialog";
import { describeFailure } from "@/components/settings/confirm-action-utils";
import { DeleteConfirmDialog } from "@/components/settings/delete-confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDisplayContext } from "@/hooks/use-display-context";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";

interface StorageSettingsFormProps {
	initialConfig?: StorageConfigResult | null;
	onConfigChange?: (hasConfig: boolean) => void;
}

function useStorageSettingsForm({ initialConfig, onConfigChange }: StorageSettingsFormProps) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const [isPending, startTransition] = useTransition();
	const [isTesting, setIsTesting] = useState(false);
	const [testResult, setTestResult] = useState<{
		success: boolean;
		message: string;
	} | null>(null);
	const [config, setConfig] = useState<StorageConfigResult | null>(initialConfig ?? null);

	const form = useForm({
		defaultValues: {
			bucket: initialConfig?.bucket ?? "",
			accessKeyId: "",
			secretAccessKey: "",
			region: initialConfig?.region ?? "us-east-1",
			endpoint: initialConfig?.endpoint ?? "",
		},
		onSubmit: async ({ value }) => {
			// Only require credentials if there's no existing config
			if (!config && (!value.accessKeyId || !value.secretAccessKey)) {
				return;
			}

			startTransition(async () => {
				let result: Awaited<ReturnType<typeof saveStorageConfigAction>>;
				try {
					result = await saveStorageConfigAction({
						bucket: value.bucket,
						region: value.region,
						endpoint: value.endpoint || undefined,
						...(value.accessKeyId ? { accessKeyId: value.accessKeyId } : {}),
						...(value.secretAccessKey ? { secretAccessKey: value.secretAccessKey } : {}),
					});
				} catch {
					toast.error(t("settings.dataExport.storage.saveError", "Failed to save configuration"));
					return;
				}

				if (result.success) {
					setConfig(result.data);
					setTestResult(null);
					if (form.store.state.values === value)
						form.reset(
							{
								bucket: result.data.bucket,
								accessKeyId: "",
								secretAccessKey: "",
								region: result.data.region,
								endpoint: result.data.endpoint ?? "",
							},
							{ keepDefaultValues: true },
						);
					toast.success(t("settings.dataExport.storage.saveSuccess", "Configuration saved"), {
						description: t(
							"settings.dataExport.storage.saveSuccessDescription",
							"Your S3 storage settings have been saved",
						),
					});
					onConfigChange?.(true);
				} else {
					toast.error(t("settings.dataExport.storage.saveError", "Failed to save configuration"), {
						description:
							actionErrorMessage(t, result, {}, [
								"settings.dataExport.storage.unexpectedError",
								"An unexpected error occurred",
							]),
					});
				}
			});
		},
	});

	// Subscribe to form values for validation
	const formValues = useStore(form.store, (state) => state.values);
	const isFormValid = Boolean(
		formValues.bucket &&
			formValues.region &&
			(config || (formValues.accessKeyId && formValues.secretAccessKey)),
	);
	const lastVerifiedLabel = config?.lastVerifiedAt
		? formatInstant(instantFromDate(config.lastVerifiedAt), displayContext, "dateTimeMedium")
		: null;

	useViewRefresh(async () => {
		const result = await getStorageConfigAction();
		if (!result.success) throw new Error(result.error);
		setConfig(result.data);
		onConfigChange?.(Boolean(result.data));
		if (!form.store.state.isDirty) {
			form.reset(
				{
					bucket: result.data?.bucket ?? "",
					accessKeyId: "",
					secretAccessKey: "",
					region: result.data?.region ?? "us-east-1",
					endpoint: result.data?.endpoint ?? "",
				},
				{ keepDefaultValues: true },
			);
		}
	});

	// Load config on mount if not provided
	useEffect(() => {
		if (!initialConfig) {
			startTransition(async () => {
				const result = await getStorageConfigAction();
				if (result.success && result.data) {
					setConfig(result.data);
					if (!form.store.state.isDirty)
						form.reset(
							{
								bucket: result.data.bucket,
								accessKeyId: "",
								secretAccessKey: "",
								region: result.data.region,
								endpoint: result.data.endpoint ?? "",
							},
							{ keepDefaultValues: true },
						);
				}
			});
		}
	}, [initialConfig, form]);

	const handleTestConnection = () => {
		setIsTesting(true);
		setTestResult(null);

		const values = formValues;

		startTransition(async () => {
			// If we have complete credentials, test with those
			// Otherwise test with stored config
			const testConfig =
				values.accessKeyId && values.secretAccessKey
					? {
							bucket: values.bucket,
							accessKeyId: values.accessKeyId,
							secretAccessKey: values.secretAccessKey,
							region: values.region,
							endpoint: values.endpoint,
						}
					: undefined;

			const result = await testStorageConnectionAction({ testConfig }).catch(() => null);
			if (!result) {
				setTestResult({
					success: false,
					message: t("settings.dataExport.storage.testFailed", "Connection test failed"),
				});
				setIsTesting(false);
				return;
			}

			if (result.success) {
				setTestResult(result.data);
				if (result.data.success) {
					// Refresh config to get updated verification status
					const configResult = await getStorageConfigAction().catch(() => null);
					if (configResult?.success && configResult.data) {
						setConfig(configResult.data);
					}
				}
			} else {
				setTestResult({
					success: false,
					message:
						actionErrorMessage(t, result, {}, [
							"settings.dataExport.storage.testFailed",
							"Connection test failed",
						]),
				});
			}

			setIsTesting(false);
		});
	};

	const deletion = useConfirmedAction<StorageConfigResult>();

	// Resolves once the configuration is gone and throws the worded reason otherwise,
	// so the confirmation stays open with the failure inline.
	const deleteConfig = async () => {
		let result: Awaited<ReturnType<typeof deleteStorageConfigAction>>;
		try {
			result = await deleteStorageConfigAction();
		} catch {
			throw new Error(
				t("settings.dataExport.storage.deleteError", "Failed to delete configuration"),
			);
		}

		if (!result.success) {
			throw new Error(
				actionErrorMessage(t, result, {}, [
					"settings.dataExport.storage.deleteError",
					"Failed to delete configuration",
				]),
			);
		}

		setConfig(null);
		setTestResult(null);
		form.reset();
		form.setFieldValue("bucket", "");
		form.setFieldValue("accessKeyId", "");
		form.setFieldValue("secretAccessKey", "");
		form.setFieldValue("region", "us-east-1");
		form.setFieldValue("endpoint", "");
		toast.success(t("settings.dataExport.storage.deleteSuccess", "Configuration deleted"));
		onConfigChange?.(false);
	};

	const handleDelete = () =>
		void deletion.confirm(deleteConfig, (failure) =>
			describeFailure(
				failure,
				t("settings.dataExport.storage.deleteError", "Failed to delete configuration"),
			),
		);

	return {
		config,
		deletion,
		form,
		formValues,
		handleDelete,
		handleTestConnection,
		isFormValid,
		isPending,
		isTesting,
		lastVerifiedLabel,
		t,
		testResult,
	};
}

export function StorageSettingsForm(props: StorageSettingsFormProps) {
	const controller = useStorageSettingsForm(props);
	return <StorageSettingsCard {...controller} />;
}

function StorageSettingsCard({
	config,
	deletion,
	form,
	handleDelete,
	handleTestConnection,
	isFormValid,
	isPending,
	isTesting,
	lastVerifiedLabel,
	t,
	testResult,
}: ReturnType<typeof useStorageSettingsForm>) {
	return (
		<Card layout="split">
			<CardHeader>
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0">
						<CardTitle className="flex flex-wrap items-center gap-2">
							{t("settings.dataExport.storage.title", "S3 Storage Configuration")}
							{config?.isVerified && (
								<Badge variant="secondary" className="gap-1">
									<IconCheck className="size-3" />
									{t("settings.dataExport.storage.verified", "Verified")}
								</Badge>
							)}
						</CardTitle>
						<CardDescription>
							{t(
								"settings.dataExport.storage.description",
								"Configure your own S3-compatible storage for exports",
							)}
						</CardDescription>
					</div>
					{config && (
						<Button
							variant="ghost"
							size="icon"
							className="text-destructive"
							aria-label={t(
								"settings.dataExport.storage.deleteDialogTitle",
								"Delete Configuration",
							)}
							disabled={deletion.isPending}
							onClick={() => deletion.request(config)}
						>
							<IconTrash className="size-4" aria-hidden="true" />
						</Button>
					)}
					<DeleteConfirmDialog
						open={deletion.open}
						onOpenChange={deletion.onOpenChange}
						title={t("settings.dataExport.storage.deleteDialogTitle", "Delete Configuration")}
						description={
							deletion.target
								? t(
										"settings.dataExport.storage.deleteDialogDescriptionNamed",
										'Delete the storage configuration for bucket "{bucket}"?',
										{ bucket: deletion.target.bucket },
									)
								: t(
										"settings.dataExport.storage.deleteDialogDescription",
										"Are you sure you want to delete this storage configuration?",
									)
						}
						isDeleting={deletion.isPending}
						error={deletion.error}
						onConfirm={handleDelete}
					/>
				</div>
			</CardHeader>
			<form
				className="flex flex-col gap-6"
				onSubmit={(e) => {
					e.preventDefault();
					form.handleSubmit();
				}}
			>
				<CardContent className="space-y-4">
					{testResult && <StorageTestResult result={testResult} t={t} />}

					<div className="grid gap-4 @xl/main:grid-cols-2">
						<form.Field
							name="bucket"
							validators={{
								onChange: z.string().min(1, "Bucket name is required"),
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="bucket">
										{t("settings.dataExport.storage.bucketName", "Bucket Name")}
									</Label>
									<Input
										id="bucket"
										placeholder={t(
											"settings.dataExport.storage.bucketPlaceholder",
											"my-export-bucket",
										)}
										value={field.state.value}
										onChange={(e) => {
											field.handleChange(e.target.value);
										}}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.dataExport.storage.bucketDescription",
											"The name of your S3 bucket",
										)}
									</p>
									{field.state.meta.errors.length > 0 && (
										<p className="text-sm text-destructive">
											{typeof field.state.meta.errors[0] === "string"
												? field.state.meta.errors[0]
												: fieldErrorMessage(field.state.meta.errors[0])}
										</p>
									)}
								</div>
							)}
						</form.Field>

						<form.Field
							name="region"
							validators={{
								onChange: z.string().min(1, "Region is required"),
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="region">
										{t("settings.dataExport.storage.region", "Region")}
									</Label>
									<Input
										id="region"
										placeholder={t("settings.dataExport.storage.regionPlaceholder", "us-east-1")}
										value={field.state.value}
										onChange={(e) => {
											field.handleChange(e.target.value);
										}}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.dataExport.storage.regionDescription",
											"AWS region where your bucket is located",
										)}
									</p>
									{field.state.meta.errors.length > 0 && (
										<p className="text-sm text-destructive">
											{typeof field.state.meta.errors[0] === "string"
												? field.state.meta.errors[0]
												: fieldErrorMessage(field.state.meta.errors[0])}
										</p>
									)}
								</div>
							)}
						</form.Field>
					</div>

					<form.Field name="endpoint">
						{(field) => (
							<div className="space-y-2">
								<Label htmlFor="endpoint">
									{t("settings.dataExport.storage.endpoint", "Custom Endpoint (Optional)")}
								</Label>
								<Input
									id="endpoint"
									className="max-w-md"
									placeholder={t(
										"settings.dataExport.storage.endpointPlaceholder",
										"https://s3.example.com",
									)}
									value={field.state.value}
									onChange={(e) => {
										field.handleChange(e.target.value);
									}}
									onBlur={field.handleBlur}
								/>
								<p className="text-sm text-muted-foreground">
									{t(
										"settings.dataExport.storage.endpointDescription",
										"For S3-compatible services like MinIO",
									)}
								</p>
							</div>
						)}
					</form.Field>

					<div className="grid gap-4 @xl/main:grid-cols-2">
						<form.Field name="accessKeyId">
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="accessKeyId">
										{t("settings.dataExport.storage.accessKeyId", "Access Key ID")}
									</Label>
									<Input
										id="accessKeyId"
										type="password"
										placeholder={config ? "••••••••••••" : "Enter your AWS access key ID"}
										value={field.state.value}
										onChange={(e) => {
											field.handleChange(e.target.value);
										}}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{config
											? t(
													"settings.dataExport.storage.keepExistingCredentials",
													"Leave blank to keep existing credentials",
												)
											: t(
													"settings.dataExport.storage.accessKeyDescription",
													"Your AWS access key ID",
												)}
									</p>
								</div>
							)}
						</form.Field>

						<form.Field name="secretAccessKey">
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="secretAccessKey">
										{t("settings.dataExport.storage.secretAccessKey", "Secret Access Key")}
									</Label>
									<Input
										id="secretAccessKey"
										type="password"
										placeholder={config ? "••••••••••••" : "Enter your AWS secret access key"}
										value={field.state.value}
										onChange={(e) => {
											field.handleChange(e.target.value);
										}}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{config
											? t(
													"settings.dataExport.storage.keepExistingCredentials",
													"Leave blank to keep existing credentials",
												)
											: t(
													"settings.dataExport.storage.secretKeyDescription",
													"Your AWS secret access key",
												)}
									</p>
								</div>
							)}
						</form.Field>
					</div>

					{lastVerifiedLabel && <LastVerifiedLabel date={lastVerifiedLabel} t={t} />}
				</CardContent>
				<StorageFormActions
					config={config}
					isFormValid={isFormValid}
					isPending={isPending}
					isTesting={isTesting}
					onTest={handleTestConnection}
					t={t}
				/>
			</form>
		</Card>
	);
}

type Translate = ReturnType<typeof useTranslate>["t"];

function StorageTestResult({
	result,
	t,
}: {
	result: { success: boolean; message: string };
	t: Translate;
}) {
	return (
		<Alert variant={result.success ? "default" : "destructive"}>
			{result.success ? <IconCheck className="size-4" /> : <IconX className="size-4" />}
			<AlertTitle>
				{result.success
					? t("settings.dataExport.storage.connectionSuccess", "Connection Successful")
					: t("settings.dataExport.storage.connectionFailed", "Connection Failed")}
			</AlertTitle>
			<AlertDescription>{result.message}</AlertDescription>
		</Alert>
	);
}

function LastVerifiedLabel({ date, t }: { date: string; t: Translate }) {
	return (
		<p className="text-muted-foreground text-sm">
			{t("settings.dataExport.storage.lastVerified", "Last verified: {date}", {
				date,
			})}
		</p>
	);
}

function StorageFormActions({
	config,
	isFormValid,
	isPending,
	isTesting,
	onTest,
	t,
}: {
	config: StorageConfigResult | null;
	isFormValid: boolean;
	isPending: boolean;
	isTesting: boolean;
	onTest: () => void;
	t: Translate;
}) {
	return (
		<CardFooter className="flex flex-wrap justify-between gap-2">
			<Button
				type="button"
				variant="outline"
				onClick={onTest}
				disabled={isPending || isTesting || (!config && !isFormValid)}
			>
				{isTesting ? (
					<>
						<IconLoader2 className="mr-2 size-4 animate-spin" />
						{t("settings.dataExport.storage.testing", "Testing...")}
					</>
				) : (
					<>
						<IconPlugConnected className="mr-2 size-4" />
						{t("settings.dataExport.storage.testConnection", "Test Connection")}
					</>
				)}
			</Button>
			<Button type="submit" disabled={isPending || !isFormValid}>
				{isPending ? (
					<>
						<IconLoader2 className="mr-2 size-4 animate-spin" />
						{t("settings.dataExport.storage.saving", "Saving...")}
					</>
				) : (
					t("settings.dataExport.storage.saveConfiguration", "Save Configuration")
				)}
			</Button>
		</CardFooter>
	);
}

function fieldErrorMessage(error: unknown): string | undefined {
	if (typeof error === "string") return error;
	if (error && typeof error === "object" && "message" in error && typeof error.message === "string")
		return error.message;
	return undefined;
}
