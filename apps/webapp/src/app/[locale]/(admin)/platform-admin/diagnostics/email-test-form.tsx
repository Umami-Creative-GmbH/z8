"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import {
	type PlatformDiagnosticsEmailTestResult,
	sendPlatformDiagnosticsTestEmailAction,
} from "./actions";
import { useDiagnosticsOperation } from "./use-diagnostics-operation";

type EmailValues = {
	to: string;
	host: string;
	port: string;
	username: string;
	password: string;
	fromEmail: string;
	fromName: string;
	secure: boolean;
	requireTls: boolean;
	ipMode: "auto" | "ipv4" | "ipv6";
};

function overrideInput(value: EmailValues) {
	const changed =
		value.host.trim() ||
		value.username.trim() ||
		value.password ||
		value.fromEmail.trim() ||
		value.fromName.trim() ||
		value.port !== "587" ||
		!value.secure ||
		!value.requireTls ||
		value.ipMode !== "auto";
	if (!changed) return undefined;
	return {
		host: value.host.trim(),
		port: Number(value.port),
		username: value.username.trim(),
		password: value.password,
		fromEmail: value.fromEmail.trim(),
		...(value.fromName.trim() ? { fromName: value.fromName.trim() } : {}),
		secure: value.secure,
		requireTls: value.requireTls,
		ipMode: value.ipMode,
	};
}

const defaultSubmission: { arrival: object | null; input: EmailValues | null } = {
	arrival: null,
	input: null,
};

function useEmailTestForm(adminEmail: string) {
	const { t } = useTranslate();
	const operation = useDiagnosticsOperation();
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<PlatformDiagnosticsEmailTestResult | null>(null);
	const defaultValues: EmailValues = {
		to: adminEmail,
		host: "",
		port: "587",
		username: "",
		password: "",
		fromEmail: "",
		fromName: "",
		secure: true,
		requireTls: true,
		ipMode: "auto",
	};
	function validate(value: EmailValues) {
		const fields: Partial<Record<keyof EmailValues, string>> = {};
		if (!z.email().safeParse(value.to.trim()).success) {
			fields.to = t(
				"admin:admin.diagnostics.emailTest.invalidRecipient",
				"Enter a valid email address.",
			);
		}
		if (overrideInput(value)) {
			for (const name of ["host", "username", "password"] as const) {
				const supplied = name === "password" ? value[name] : value[name].trim();
				if (!supplied)
					fields[name] = t(
						"admin:admin.diagnostics.emailTest.overrideRequired",
						"Complete SMTP override settings are required.",
					);
			}
			if (!/^\d+$/.test(value.port) || Number(value.port) < 1 || Number(value.port) > 65535) {
				fields.port = t(
					"admin:admin.diagnostics.emailTest.invalidPort",
					"Enter a whole port number from 1 to 65535.",
				);
			}
			if (!z.email().safeParse(value.fromEmail.trim()).success) {
				fields.fromEmail = t(
					"admin:admin.diagnostics.emailTest.invalidFrom",
					"Enter a valid from email address.",
				);
			}
		}
		return Object.keys(fields).length ? { fields } : undefined;
	}
	const form = useForm({
		defaultValues,
		onSubmitMeta: defaultSubmission,
		validators: { onSubmit: ({ value }) => validate(value) },
		onSubmit: async ({ meta }) => {
			if (
				!meta.arrival ||
				!meta.input ||
				!operation.isCurrent(meta.arrival) ||
				validate(meta.input)
			)
				return;
			setError(null);
			const input = { to: meta.input.to.trim(), smtpOverride: overrideInput(meta.input) };
			const response = await sendPlatformDiagnosticsTestEmailAction(input).catch(() => null);
			if (!operation.isCurrent(meta.arrival)) return;
			if (!response) {
				setError(
					t(
						"admin:admin.diagnostics.emailTest.failed",
						"Could not complete the email test. Your settings are kept. Try again.",
					),
				);
			} else if (!response.success) {
				setError(response.error);
			} else {
				setResult(response.data);
			}
		},
	});
	return { form, operation, error, result };
}

export function EmailTestForm({ adminEmail }: { adminEmail: string }) {
	const { t } = useTranslate();
	const { form, operation, error, result } = useEmailTestForm(adminEmail);
	return (
		<Card className="shadow-none">
			<CardHeader>
				<h2 className="font-semibold">
					{t("admin:admin.diagnostics.emailTest.title", "Email Delivery Test")}
				</h2>
				<CardDescription>
					{t(
						"admin:admin.diagnostics.emailTest.description",
						"Send a diagnostics email through the system email transport.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					className="space-y-6"
					noValidate
					aria-busy={operation.pending}
					onSubmit={(event) => {
						event.preventDefault();
						const arrival = operation.reserve();
						if (!arrival) return;
						const element = event.currentTarget;
						const data = new FormData(element);
						// Snapshot actual DOM activation before TanStack queues validation.
						const ip = data.get("ipMode");
						const input: EmailValues = {
							to: String(data.get("to") ?? ""),
							host: String(data.get("host") ?? ""),
							port: String(data.get("port") ?? ""),
							username: String(data.get("username") ?? ""),
							password: String(data.get("password") ?? ""),
							fromEmail: String(data.get("fromEmail") ?? ""),
							fromName: String(data.get("fromName") ?? ""),
							secure: data.has("secure"),
							requireTls: data.has("requireTls"),
							ipMode: ip === "ipv4" || ip === "ipv6" ? ip : "auto",
						};
						void runWithCleanup(
							async () => {
								await form.handleSubmit({ arrival, input });
							},
							() => {
								// Enable the invalid control before returning focus to it.
								flushSync(operation.release);
								if (operation.isCurrent(arrival))
									element.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
							},
						);
					}}
				>
					<form.Field name="to">
						{(field) => (
							<TFormItem>
								<TFormLabel>
									{t("admin:admin.diagnostics.emailTest.recipient", "Recipient email")}
								</TFormLabel>
								<TFormControl hasError={fieldHasError(field)}>
									<Input
										name={field.name}
										type="email"
										autoComplete="off"
										spellCheck={false}
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
										disabled={operation.pending}
									/>
								</TFormControl>
								<TFormMessage field={field} />
							</TFormItem>
						)}
					</form.Field>
					<SmtpOverrideFields form={form} pending={operation.pending} />
					{error ? (
						<div
							role="alert"
							aria-live="polite"
							className="rounded-md border border-destructive/30 p-4 text-sm text-destructive"
						>
							{error}
						</div>
					) : null}
					{result ? (
						<div role="status" className="space-y-1 break-words text-sm">
							<p>
								{t("admin:admin.diagnostics.emailTest.success", "Test email sent to {recipient}.", {
									recipient: result.recipient,
								})}
							</p>
							{result.messageId ? (
								<p className="font-mono">
									{t("admin:admin.diagnostics.emailTest.messageId", "Message ID: {messageId}", {
										messageId: result.messageId,
									})}
								</p>
							) : null}
						</div>
					) : null}
					<div className="flex flex-wrap items-center gap-3">
						<Button type="submit" variant="outline" disabled={operation.pending}>
							{operation.pending ? (
								<IconLoader2
									className="size-4 animate-spin motion-reduce:animate-none"
									aria-hidden="true"
								/>
							) : null}
							{t("admin:admin.diagnostics.emailTest.actions.send", "Send test email")}
						</Button>
						<span role="status" className="text-sm text-muted-foreground">
							{operation.pending
								? t("admin:admin.diagnostics.emailTest.pending", "Email test is running…")
								: ""}
						</span>
					</div>
				</form>
			</CardContent>
		</Card>
	);
}

function SmtpOverrideFields({
	form,
	pending,
}: {
	form: ReturnType<typeof useEmailTestForm>["form"];
	pending: boolean;
}) {
	const { t } = useTranslate();
	const textFields = [
		{ name: "host", label: t("admin:admin.diagnostics.emailTest.smtpOverride.host", "SMTP host") },
		{
			name: "port",
			label: t("admin:admin.diagnostics.emailTest.smtpOverride.port", "SMTP port"),
			type: "number",
		},
		{
			name: "username",
			label: t("admin:admin.diagnostics.emailTest.smtpOverride.username", "SMTP username"),
		},
		{
			name: "password",
			label: t("admin:admin.diagnostics.emailTest.smtpOverride.password", "SMTP password"),
			type: "password",
		},
		{
			name: "fromEmail",
			label: t("admin:admin.diagnostics.emailTest.smtpOverride.fromEmail", "From email"),
			type: "email",
		},
		{
			name: "fromName",
			label: t("admin:admin.diagnostics.emailTest.smtpOverride.fromName", "From name"),
		},
	] satisfies {
		name: "host" | "port" | "username" | "password" | "fromEmail" | "fromName";
		label: string;
		type?: string;
	}[];
	return (
		<fieldset className="space-y-4 rounded-lg border bg-muted/20 p-4" disabled={pending}>
			<legend className="px-1 text-sm font-medium">
				{t("admin:admin.diagnostics.emailTest.smtpOverride.title", "Temporary SMTP override")}
			</legend>
			<p className="text-sm text-muted-foreground">
				{t(
					"admin:admin.diagnostics.emailTest.smtpOverride.description",
					"Leave blank to use the configured system email transport. If filled, the test uses these SMTP settings only.",
				)}
			</p>
			<div className="grid gap-4 sm:grid-cols-2">
				{textFields.map(({ name, label, type }) => (
					<form.Field key={name} name={name}>
						{(field) => (
							<TFormItem>
								<TFormLabel>{label}</TFormLabel>
								<TFormControl hasError={fieldHasError(field)}>
									<Input
										name={name}
										type={type ?? "text"}
										autoComplete="off"
										spellCheck={false}
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
									/>
								</TFormControl>
								<TFormMessage field={field} />
							</TFormItem>
						)}
					</form.Field>
				))}
				<form.Field name="ipMode">
					{(field) => (
						<TFormItem>
							<TFormLabel>
								{t("admin:admin.diagnostics.emailTest.smtpOverride.ipMode", "IP mode")}
							</TFormLabel>
							<TFormControl>
								<select
									aria-label={t("admin:admin.diagnostics.emailTest.smtpOverride.ipMode", "IP mode")}
									name={field.name}
									className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										const value = event.target.value;
										if (value === "auto" || value === "ipv4" || value === "ipv6")
											field.handleChange(value);
									}}
								>
									<option value="auto">
										{t("admin:admin.diagnostics.emailTest.smtpOverride.ipMode.auto", "Auto")}
									</option>
									<option value="ipv4">
										{t("admin:admin.diagnostics.emailTest.smtpOverride.ipMode.ipv4", "IPv4 only")}
									</option>
									<option value="ipv6">
										{t("admin:admin.diagnostics.emailTest.smtpOverride.ipMode.ipv6", "IPv6 only")}
									</option>
								</select>
							</TFormControl>
						</TFormItem>
					)}
				</form.Field>
			</div>
			<div className="flex flex-wrap gap-6">
				{(["secure", "requireTls"] as const).map((name) => (
					<form.Field key={name} name={name}>
						{(field) => (
							<label className="flex min-h-10 items-center gap-2 text-sm font-medium">
								<input
									name={name}
									type="checkbox"
									className="size-4 accent-primary"
									checked={field.state.value}
									onChange={(event) => field.handleChange(event.target.checked)}
									onBlur={field.handleBlur}
								/>
								{name === "secure"
									? t("admin:admin.diagnostics.emailTest.smtpOverride.secure", "Use TLS")
									: t(
											"admin:admin.diagnostics.emailTest.smtpOverride.requireTls",
											"Require STARTTLS",
										)}
							</label>
						)}
					</form.Field>
				))}
			</div>
		</fieldset>
	);
}
