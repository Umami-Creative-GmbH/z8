"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
	CardDescription,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
} from "@/components/ui/tanstack-form";
import { Textarea } from "@/components/ui/textarea";
import { getCookieConsentScriptAction, setCookieConsentScriptAction } from "./actions";
import { useSettingsOperation } from "./use-settings-operation";

const defaultMeta: { activation: object | null; script: string } = { activation: null, script: "" };

export function ConsentSettingsCard({ scope }: { scope: string | null }) {
	const { t } = useTranslate();
	const operation = useSettingsOperation(scope);
	const [read, setRead] = useState<{ scope: string; script: string } | null>(null);
	const [fetching, setFetching] = useState(true);
	const [readError, setReadError] = useState(false);
	const [retry, setRetry] = useState(0);
	const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
	const readNonce = useRef<object | null>(null);
	const initialized = useRef<string | null>(null);
	const form = useForm({
		defaultValues: { script: "" },
		onSubmitMeta: defaultMeta,
		onSubmit: async ({ meta }) => {
			if (!scope || !operation.current(meta.activation) || !read || read.scope !== scope) return;
			setFeedback(null);
			const response = await setCookieConsentScriptAction(meta.script).catch(() => null);
			if (!operation.current(meta.activation)) return;
			if (!response?.success) {
				setFeedback({
					error: true,
					text: response?.error ?? t("admin:admin.settings.toasts.saveFailed", "Failed to save"),
				});
				return;
			}
			// Await canonical readback inside the reserved action, never in cleanup.
			const saved = await getCookieConsentScriptAction().catch(() => null);
			if (!operation.current(meta.activation)) return;
			if (!saved?.success) {
				setReadError(true);
				setFeedback({
					error: true,
					text: t(
						"admin:admin.settings.cookieConsent.readbackFailed",
						"Save completed, but the saved configuration could not be read. Your draft is kept. Retry the read before saving again.",
					),
				});
				return;
			}
			setRead({ scope, script: saved.data ?? "" });
			setFeedback({
				error: false,
				text: t(
					"admin:admin.settings.toasts.cookieConsentSaved",
					"Cookie consent script saved successfully",
				),
			});
		},
	});
	useEffect(() => {
		const nonce = { retry };
		readNonce.current = nonce;
		if (!scope) {
			setFetching(false);
			return;
		}
		setFetching(true);
		void getCookieConsentScriptAction()
			.catch(() => null)
			.then((result) => {
				if (readNonce.current !== nonce) return;
				setFetching(false);
				setReadError(!result?.success);
				if (!result?.success) return;
				const script = result.data ?? "";
				setRead({ scope, script });
				if (initialized.current !== scope) {
					form.setFieldValue("script", script);
					initialized.current = scope;
				}
			});
		return () => {
			readNonce.current = null;
		};
	}, [scope, retry, form]);
	const available = !!scope && read?.scope === scope;
	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle>
					<h2>{t("admin:admin.settings.cookieConsent.title", "Cookie Consent Script")}</h2>
				</CardTitle>
				<CardDescription>
					{t(
						"admin:admin.settings.cookieConsent.globalReach",
						"Applies to authentication pages across this entire deployment, for all organizations.",
					)}
				</CardDescription>
			</CardHeader>
			<form
				aria-label={t("admin:admin.settings.cookieConsent.title", "Cookie Consent Script")}
				onSubmit={(event) => {
					event.preventDefault();
					event.stopPropagation();
					if (!available || fetching || readError) return;
					const script = form.state.values.script;
					operation.submit((activation) => form.handleSubmit({ activation, script }));
				}}
			>
				<CardContent className="space-y-4">
					{fetching && !available ? <Skeleton className="h-56 w-full" /> : null}
					{readError ? (
						<div role="alert" className="space-y-2 text-sm">
							<p>
								{t(
									"admin:admin.settings.cookieConsent.readFailed",
									"Consent configuration is unavailable. Your existing draft is kept; an unavailable read does not mean consent is disabled.",
								)}
							</p>
							<Button
								type="button"
								variant="outline"
								disabled={fetching || operation.working}
								onClick={() => {
									setFeedback(null);
									setRetry((value) => value + 1);
								}}
							>
								{t("admin:admin.settings.cookieConsent.retry", "Retry consent configuration")}
							</Button>
						</div>
					) : null}
					{available ? (
						<form.Field name="script">
							{(field) => (
								<TFormItem>
									<TFormLabel>
										{t("admin:admin.settings.cookieConsent.scriptContent", "Script Content")}
									</TFormLabel>
									<TFormControl>
										<Textarea
											name="cookie-consent-script"
											autoComplete="off"
											autoCapitalize="none"
											spellCheck={false}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(event) => {
												operation.invalidate();
												setFeedback(null);
												field.handleChange(event.target.value);
											}}
											disabled={operation.working || fetching}
											rows={10}
											className="min-h-56 resize-y font-mono text-sm"
										/>
									</TFormControl>
									<TFormDescription>
										{t(
											"admin:admin.settings.cookieConsent.disableHint",
											"Leave empty and save to disable the consent script on all authentication pages.",
										)}
									</TFormDescription>
								</TFormItem>
							)}
						</form.Field>
					) : null}
					{available && !readError ? (
						<p className="text-sm text-muted-foreground">
							{read.script.trim()
								? t(
										"admin:admin.settings.cookieConsent.configured",
										"Saved configuration: script configured",
									)
								: t("admin:admin.settings.cookieConsent.disabled", "Saved configuration: disabled")}
						</p>
					) : null}
					{feedback ? (
						<p
							role={feedback.error ? "alert" : "status"}
							className={feedback.error ? "text-sm text-destructive" : "text-sm"}
						>
							{feedback.text}
						</p>
					) : null}
				</CardContent>
				<CardFooter className="flex flex-wrap gap-3 border-t pt-4">
					<Button type="submit" disabled={!available || fetching || readError || operation.working}>
						{operation.working ? (
							<IconLoader2
								aria-hidden="true"
								className="size-4 animate-spin motion-reduce:animate-none"
							/>
						) : null}
						{t("admin:admin.settings.actions.saveChanges", "Save Changes")}
					</Button>
					{operation.working ? (
						<span role="status" className="text-sm text-muted-foreground">
							{t("admin:admin.settings.cookieConsent.saving", "Saving global configuration…")}
						</span>
					) : null}
				</CardFooter>
			</form>
		</Card>
	);
}
