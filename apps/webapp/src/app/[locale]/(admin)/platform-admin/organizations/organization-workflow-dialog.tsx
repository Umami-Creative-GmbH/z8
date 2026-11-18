"use client";

import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useLayoutEffect, useRef, useState } from "react";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { Textarea } from "@/components/ui/textarea";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import type { PlatformOrganization } from "@/lib/effect/services/platform-admin.service";
import type {
	OrganizationActivation,
	OrganizationDraft,
	useOrganizationCommands,
} from "./use-organization-commands";

export function OrganizationWorkflowDialog({
	organization,
	mode,
	commands,
	onClose,
	onSuccess,
}: {
	organization: PlatformOrganization;
	mode: "suspend" | "delete";
	commands: ReturnType<typeof useOrganizationCommands>;
	onClose: () => void;
	onSuccess: (activation: OrganizationActivation, draft: OrganizationDraft) => Promise<void>;
}) {
	const { t } = useTranslate();
	const [error, setError] = useState<string | null>(null);
	const reasonRef = useRef<HTMLTextAreaElement>(null);
	const confirmationRef = useRef<HTMLInputElement>(null);
	const initiating = useRef<{
		activation: OrganizationActivation;
		scope: string;
		draft: OrganizationDraft;
	} | null>(null);
	// Retire queued validation and late feedback, while the parent's transport lock survives.
	useLayoutEffect(() => {
		const scope = commands.scope;
		return () => {
			if (initiating.current?.scope === scope) initiating.current = null;
		};
	}, [commands.scope]);
	const title =
		mode === "suspend"
			? t("admin:admin.organizations.suspendDialog.title", "Suspend Organization")
			: t("admin:admin.organizations.deleteDialog.title", "Delete Organization");
	const defaults: OrganizationDraft = {
		reason: "",
		confirmation: "",
		immediate: false,
		skipNotification: false,
	};
	const form = useForm({
		defaultValues: defaults,
		onSubmitInvalid: () => {
			(mode === "suspend" ? reasonRef.current : confirmationRef.current)?.focus();
		},
		onSubmit: async () => {
			const captured = initiating.current;
			if (!captured?.activation.current()) return;
			const { activation, draft } = captured;
			setError(null);
			try {
				const result = await commands.execute(activation, draft);
				if (!result) return;
				if (result.success) {
					await onSuccess(activation, draft);
					return;
				}
				if (!activation.current()) return;
				if (!result.success) {
					setError(result.error);
					return;
				}
			} catch {
				if (activation.current())
					setError(
						t(
							"admin:admin.organizations.commandError",
							"The request could not be completed. Check the organization state before retrying.",
						),
					);
			}
		},
	});
	const pending = !!commands.pending;
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !commands.isReserved()) onClose();
			}}
		>
			<AlertDialogContent
				className="max-h-[85dvh] overflow-y-auto"
				onEscapeKeyDown={(event) => {
					if (commands.isReserved()) event.preventDefault();
				}}
			>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						const activation = commands.reserve(organization, mode);
						if (!activation) return;
						// Snapshot the initiating DOM submit, before TanStack's queued validation.
						initiating.current = {
							activation,
							scope: commands.scope,
							draft: { ...form.state.values },
						};
						void runWithCleanup(
							async () => {
								await form.handleSubmit();
							},
							() => {
								activation.release();
							},
						).catch(() => {
							if (activation.current())
								setError(
									t(
										"admin:admin.organizations.commandError",
										"The request could not be completed. Check the organization state before retrying.",
									),
								);
						});
					}}
					className="space-y-6"
				>
					<AlertDialogHeader>
						<AlertDialogTitle>{title}</AlertDialogTitle>
						<p className="break-words font-semibold">{organization.name}</p>
						<AlertDialogDescription>
							{mode === "suspend"
								? t(
										"admin:admin.organizations.suspendDialog.description",
										'Suspend "{name}" and put it in read-only mode. Members will be able to view data but not create or edit anything.',
										{ name: organization.name },
									)
								: t(
										"admin:admin.organizations.deleteDialog.description",
										'This action will delete "{name}" and all associated data. This cannot be undone.',
										{ name: organization.name },
									)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<fieldset disabled={!commands.allowed} aria-busy={pending} className="min-w-0 space-y-4">
						{mode === "suspend" ? (
							<form.Field
								name="reason"
								validators={{
									onSubmit: ({ value }) =>
										value
											? undefined
											: t("admin:admin.organizations.reasonRequired", "Enter a suspension reason"),
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel>
											{t("admin:admin.organizations.suspendDialog.reason", "Reason")}
										</TFormLabel>
										<TFormControl>
											<Textarea
												readOnly={pending}
												ref={reasonRef}
												name={field.name}
												autoComplete="off"
												aria-invalid={field.state.meta.errors.length > 0}
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) => field.handleChange(event.target.value)}
												placeholder={t(
													"admin:admin.organizations.suspendDialog.reasonPlaceholder",
													"Enter the reason for suspending this organization…",
												)}
											/>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : (
							<>
								<form.Field name="immediate">
									{(field) => (
										<TFormItem className="flex items-start gap-3">
											<TFormControl>
												<Checkbox
													disabled={pending}
													checked={field.state.value}
													onCheckedChange={(value) => field.handleChange(value === true)}
												/>
											</TFormControl>
											<TFormLabel className="font-normal leading-relaxed">
												{t(
													"admin:admin.organizations.deleteDialog.immediateDelete",
													"Delete immediately (skip 5-day grace period)",
												)}
											</TFormLabel>
										</TFormItem>
									)}
								</form.Field>
								<form.Field name="skipNotification">
									{(field) => (
										<TFormItem className="flex items-start gap-3">
											<TFormControl>
												<Checkbox
													disabled={pending}
													checked={field.state.value}
													onCheckedChange={(value) => field.handleChange(value === true)}
												/>
											</TFormControl>
											<TFormLabel className="font-normal leading-relaxed">
												{t(
													"admin:admin.organizations.deleteDialog.skipNotification",
													"Skip deletion notification to org members",
												)}
											</TFormLabel>
										</TFormItem>
									)}
								</form.Field>
								<form.Field
									name="confirmation"
									validators={{
										onSubmit: ({ value }) =>
											value === organization.name
												? undefined
												: t(
														"admin:admin.organizations.exactNameRequired",
														"Enter the exact organization name",
													),
									}}
								>
									{(field) => (
										<TFormItem>
											<TFormLabel>
												{t(
													"admin:admin.organizations.deleteDialog.confirmLabel",
													'Type "{name}" to confirm',
													{ name: organization.name },
												)}
											</TFormLabel>
											<TFormControl>
												<Input
													readOnly={pending}
													ref={confirmationRef}
													name={field.name}
													aria-invalid={field.state.meta.errors.length > 0}
													autoComplete="off"
													value={field.state.value}
													onBlur={field.handleBlur}
													onChange={(event) => field.handleChange(event.target.value)}
												/>
											</TFormControl>
											<TFormMessage field={field} />
										</TFormItem>
									)}
								</form.Field>
							</>
						)}
					</fieldset>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<AlertDialogFooter>
						<Button type="button" variant="outline" disabled={pending} onClick={onClose}>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button
							type="submit"
							variant={mode === "delete" ? "destructive" : "default"}
							disabled={pending || !commands.allowed}
						>
							{pending ? t("common.processing", "Processing…") : title}
						</Button>
					</AlertDialogFooter>
				</form>
			</AlertDialogContent>
		</AlertDialog>
	);
}
