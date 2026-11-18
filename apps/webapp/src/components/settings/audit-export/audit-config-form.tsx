"use client";

import { IconLoader2, IconShieldCheck } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
	initializeAuditExportAction,
	type UpdateAuditConfigInput,
	updateAuditConfigAction,
} from "@/app/[locale]/(app)/settings/audit-export/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { AuditExportConfigData } from "@/lib/audit-export";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useRouter } from "@/navigation";
import { useAuditCommand } from "./audit-scope";

interface AuditConfigFormProps {
	initialConfig: AuditExportConfigData | null;
}

export function AuditConfigForm({ initialConfig }: AuditConfigFormProps) {
	const { t } = useTranslate();
	const router = useRouter();

	const command = useAuditCommand("configuration");
	const loading = command.busy;
	const [saved, setSaved] = useState(initialConfig);
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState(false);
	const activation = useRef<{ ticket: object; value: UpdateAuditConfigInput } | null>(null);
	const defaults = (value: AuditExportConfigData | null): Required<UpdateAuditConfigInput> => ({
		retentionYears: value?.retentionYears ?? 10,
		retentionMode: value?.retentionMode ?? "governance",
		autoEnableDataExports: value?.autoEnableDataExports ?? false,
		autoEnablePayrollExports: value?.autoEnablePayrollExports ?? false,
	});
	const form = useForm({
		defaultValues: defaults(initialConfig),
		onSubmit: async () => {
			const started = activation.current;
			if (!started || !command.current(started.ticket)) return;
			const result = await updateAuditConfigAction(started.value).catch(() => null);
			if (result?.success) {
				await command.refresh(["audit-config"]);
				router.refresh();
			}
			if (!command.current(started.ticket)) return;
			if (result?.success) {
				setSaved(result.data);
				setSuccess(true);
			} else
				setError(
					result
						? actionErrorMessage(t, result, {}, [
								"settings.auditExport.config.updateError",
								"Update failed",
							])
						: t("common.unexpectedError", "An unexpected error occurred"),
				);
		},
	});
	const draft = useStore(form.store, (state) => state.values);
	const config = saved ? { ...saved, ...draft } : null;
	const handleInitialize = async () => {
		const ticket = command.reserve();
		if (!ticket) return;
		setError(null);
		await runWithCleanup(async () => {
			const result = await initializeAuditExportAction().catch(() => null);
			if (result?.success) {
				await command.refresh(["audit-config"]);
				router.refresh();
			}
			if (!command.current(ticket)) return;
			if (result?.success) {
				setSaved(result.data.config);
				form.reset(defaults(result.data.config));
				toast.success(
					t(
						"settings.auditExport.config.initSuccess",
						"Audit export initialized. Signing key generated.",
					),
				);
			} else
				setError(
					result
						? actionErrorMessage(t, result, {}, [
								"settings.auditExport.config.initError",
								"Initialization failed",
							])
						: t("common.unexpectedError", "An unexpected error occurred"),
				);
		}, command.release);
	};
	const submit = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const ticket = command.reserve();
		if (!ticket) return;
		activation.current = { ticket, value: { ...form.store.state.values } };
		setError(null);
		setSuccess(false);
		void form.handleSubmit().finally(() => {
			activation.current = null;
			command.release();
		});
	};

	if (!config) {
		return (
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						<IconShieldCheck className="size-5" />
						{t("settings.auditExport.config.notConfiguredTitle", "Enable Audit Export")}
					</CardTitle>
					<CardDescription>
						{t(
							"settings.auditExport.config.notConfiguredDescription",
							"Audit export provides GoBD-compliant cryptographic hardening for your data and payroll exports with digital signatures, timestamps, and optional WORM retention.",
						)}
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="space-y-4">
						<div className="bg-muted/50 rounded-lg p-4 text-sm space-y-2">
							<p className="font-medium">
								{t("settings.auditExport.config.features", "Features include:")}
							</p>
							<ul className="list-disc list-inside space-y-1 text-muted-foreground">
								<li>
									{t(
										"settings.auditExport.config.featureHashes",
										"SHA-256 per-file hashes with Merkle tree integrity",
									)}
								</li>
								<li>
									{t(
										"settings.auditExport.config.featureSignature",
										"Ed25519 digital signatures for authenticity",
									)}
								</li>
								<li>
									{t(
										"settings.auditExport.config.featureTimestamp",
										"RFC 3161 trusted timestamps for non-repudiation",
									)}
								</li>
								<li>
									{t(
										"settings.auditExport.config.featureWorm",
										"Optional S3 Object Lock (WORM) for immutability",
									)}
								</li>
							</ul>
						</div>
						{error && (
							<p role="alert" className="text-sm text-destructive">
								{error}
							</p>
						)}
						<Button onClick={handleInitialize} disabled={loading}>
							{loading && <IconLoader2 className="mr-2 size-4 animate-spin" />}
							{t("settings.auditExport.config.enableButton", "Enable Audit Export")}
						</Button>
					</div>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card>
			<CardHeader>
				<div className="flex items-center justify-between">
					<div>
						<CardTitle className="flex items-center gap-2">
							<IconShieldCheck className="size-5" />
							{t("settings.auditExport.config.title", "Audit Export Configuration")}
						</CardTitle>
						<CardDescription>
							{t(
								"settings.auditExport.config.description",
								"Configure retention periods and automatic audit hardening",
							)}
						</CardDescription>
					</div>
					<Badge variant={config.isEnabled ? "default" : "secondary"}>
						{config.isEnabled
							? t("settings.auditExport.config.enabled", "Enabled")
							: t("settings.auditExport.config.disabled", "Disabled")}
					</Badge>
				</div>
			</CardHeader>
			<CardContent>
				<form
					aria-label={t("settings.auditExport.config.title", "Audit Export Configuration")}
					onSubmit={(event) => {
						event.preventDefault();
						submit(event);
					}}
					className="space-y-6"
				>
					{/* Retention Settings */}
					<div className="space-y-4">
						<h3 className="font-medium">
							{t("settings.auditExport.config.retentionTitle", "Retention Settings")}
						</h3>

						<div className="grid gap-4 sm:grid-cols-2">
							<div className="space-y-2">
								<Label htmlFor="retentionYears">
									{t("settings.auditExport.config.retentionYears", "Retention Period")}
								</Label>
								<Select
									value={config.retentionYears.toString()}
									onValueChange={(value) => form.setFieldValue("retentionYears", Number(value))}
									disabled={loading}
								>
									<SelectTrigger id="retentionYears">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((years) => (
											<SelectItem key={years} value={years.toString()}>
												{t("settings.auditExport.config.yearsOption", "{years} years", { years })}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<p className="text-xs text-muted-foreground">
									{t(
										"settings.auditExport.config.retentionYearsHint",
										"GoBD requires 10 years for tax-relevant documents",
									)}
								</p>
							</div>

							<div className="space-y-2">
								<Label htmlFor="retentionMode">
									{t("settings.auditExport.config.retentionMode", "WORM Mode")}
								</Label>
								<Select
									value={config.retentionMode}
									onValueChange={(value: "governance" | "compliance") =>
										form.setFieldValue("retentionMode", value)
									}
									disabled={loading}
								>
									<SelectTrigger id="retentionMode">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="governance">
											{t("settings.auditExport.config.modeGovernance", "Governance")}
										</SelectItem>
										<SelectItem value="compliance">
											{t("settings.auditExport.config.modeCompliance", "Compliance")}
										</SelectItem>
									</SelectContent>
								</Select>
								<p className="text-xs text-muted-foreground">
									{config.retentionMode === "governance"
										? t(
												"settings.auditExport.config.modeGovernanceHint",
												"Governance: Admins can override locks if needed",
											)
										: t(
												"settings.auditExport.config.modeComplianceHint",
												"Compliance: Locks cannot be removed by anyone",
											)}
								</p>
							</div>
						</div>

						{!config.objectLockSupported && (
							<div className="rounded-lg border border-yellow-500/50 bg-yellow-500/10 p-3 text-sm">
								<p className="font-medium text-yellow-600 dark:text-yellow-400">
									{t(
										"settings.auditExport.config.objectLockNotSupported",
										"Object Lock Not Available",
									)}
								</p>
								<p className="mt-1 text-muted-foreground">
									{t(
										"settings.auditExport.config.objectLockUnavailableScope",
										"Storage-level WORM protection is unavailable. Cryptographic hardening also requires an available signing key and successful package generation.",
									)}
								</p>
							</div>
						)}
					</div>

					{/* Auto-Enable Settings */}
					<div className="space-y-4">
						<h3 className="font-medium">
							{t("settings.auditExport.config.autoEnableTitle", "Automatic Hardening")}
						</h3>

						<div className="space-y-4">
							<div className="flex items-center justify-between rounded-lg border p-4">
								<div className="space-y-0.5">
									<Label htmlFor="autoEnableDataExports" className="text-base">
										{t("settings.auditExport.config.autoEnableData", "Data Exports")}
									</Label>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.auditExport.config.autoEnableDataHint",
											"Automatically create audit packages for all data exports",
										)}
									</p>
								</div>
								<Switch
									id="autoEnableDataExports"
									checked={config.autoEnableDataExports}
									onCheckedChange={(checked) =>
										form.setFieldValue("autoEnableDataExports", checked)
									}
									disabled={loading}
								/>
							</div>

							<div className="flex items-center justify-between rounded-lg border p-4">
								<div className="space-y-0.5">
									<Label htmlFor="autoEnablePayrollExports" className="text-base">
										{t("settings.auditExport.config.autoEnablePayroll", "Payroll Exports")}
									</Label>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.auditExport.config.autoEnablePayrollHint",
											"Automatically create audit packages for all payroll exports",
										)}
									</p>
								</div>
								<Switch
									id="autoEnablePayrollExports"
									checked={config.autoEnablePayrollExports}
									onCheckedChange={(checked) =>
										form.setFieldValue("autoEnablePayrollExports", checked)
									}
									disabled={loading}
								/>
							</div>
						</div>
					</div>

					{/* Key Info */}
					{config.signingKeyFingerprint && (
						<div className="space-y-2 rounded-lg bg-muted/50 p-4">
							<h3 className="font-medium">
								{t("settings.auditExport.config.signingKeyTitle", "Active Signing Key")}
							</h3>
							<div className="break-all font-mono text-sm text-muted-foreground">
								{config.signingKeyFingerprint}
							</div>
							<p className="text-xs text-muted-foreground">
								{t("settings.auditExport.config.signingKeyVersion", "Version {version}", {
									version: config.signingKeyVersion ?? "-",
								})}
							</p>
						</div>
					)}
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					{success && (
						<p role="status" className="text-sm">
							{t("settings.auditExport.config.updateSuccess", "Configuration updated")}
						</p>
					)}
					<Button type="submit" disabled={loading}>
						{loading && <IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />}
						{error
							? t("common.retry", "Retry")
							: t("settings.auditExport.config.save", "Save configuration")}
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}
