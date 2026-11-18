"use client";

import { IconLoader2, IconTrash } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useLayoutEffect, useRef, useState } from "react";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogDescription,
	AlertDialogFooter,
} from "@/components/ui/alert-dialog";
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
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import type { DeletedApprovalRecords } from "@/lib/approvals/maintenance";
import type { ServerActionResult } from "@/lib/effect/result";
import { forceDeleteApprovalAction } from "./approval-maintenance-actions";
import { useSettingsOperation } from "./use-settings-operation";

type Target = { organizationId: string; approvalId: string };
type DeletionCompletion = {
	scope: string;
	target: Target;
	result: ServerActionResult<DeletedApprovalRecords>;
};
const defaultMeta: { activation: object | null; target: Target | null; confirm: boolean } = {
	activation: null,
	target: null,
	confirm: false,
};

const APPROVAL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function deletionError(t: ReturnType<typeof useTranslate>["t"], code?: string) {
	switch (code) {
		case "UNAUTHORIZED":
			return t(
				"admin:admin.settings.approvalMaintenance.errors.unauthorized",
				"Platform admin access required.",
			);
		case "APPROVAL_NOT_FOUND":
			return t(
				"admin:admin.settings.approvalMaintenance.errors.notFound",
				"Approval not found in this organization.",
			);
		case "APPROVAL_AMBIGUOUS":
			return t(
				"admin:admin.settings.approvalMaintenance.errors.ambiguous",
				"This ID exists in both approval stores. No approval was deleted.",
			);
		case "INVALID_INPUT":
			return t(
				"admin:admin.settings.approvalMaintenance.errors.invalidInput",
				"Enter an organization ID and a valid approval UUID.",
			);
		default:
			return t(
				"admin:admin.settings.approvalMaintenance.errors.failed",
				"Could not complete deletion. Check the approval ID before trying again.",
			);
	}
}

export function ApprovalMaintenanceCard({ scope }: { scope: string | null }) {
	const { t } = useTranslate();
	const operation = useSettingsOperation(scope);
	const [confirmation, setConfirmation] = useState<{ activation: object; target: Target } | null>(
		null,
	);
	const [completion, setCompletion] = useState<DeletionCompletion | null>(null);
	const formElement = useRef<HTMLFormElement>(null);
	const form = useForm({
		defaultValues: { organizationId: "", approvalId: "" },
		onSubmitMeta: defaultMeta,
		onSubmit: async ({ meta }) => {
			if (!scope || !meta.target || !meta.activation || !operation.current(meta.activation)) return;
			if (!meta.confirm) {
				setConfirmation({ activation: meta.activation, target: meta.target });
				return;
			}
			if (
				!confirmation ||
				confirmation.target !== meta.target ||
				!operation.current(confirmation.activation)
			)
				return;
			setCompletion(null);
			const response = await forceDeleteApprovalAction(meta.target).catch(() => null);
			if (!operation.current(meta.activation)) return;
			setCompletion({
				scope,
				target: meta.target,
				result: response ?? { success: false, code: "DELETE_FAILED", error: "Deletion failed" },
			});
			setConfirmation(null);
		},
	});
	const previousScope = useRef(scope);
	useLayoutEffect(() => {
		setConfirmation(null);
		if (previousScope.current !== scope) {
			previousScope.current = scope;
			form.reset();
			setCompletion(null);
		}
	}, [scope, form]);
	const currentCompletion = completion?.scope === scope ? completion : null;
	const result = currentCompletion?.result;
	const resultTarget = currentCompletion?.target;
	const deletedRecords = result?.success
		? [
				...result.data.legacyRequests.map((id) => ({
					id,
					kind: "legacy",
					label: t("admin:admin.settings.approvalMaintenance.legacy", "Legacy request"),
				})),
				...result.data.workflows.map((id) => ({
					id,
					kind: "workflow",
					label: t("admin:admin.settings.approvalMaintenance.workflow", "Workflow"),
				})),
				...result.data.chains.map((id) => ({
					id,
					kind: "chain",
					label: t("admin:admin.settings.approvalMaintenance.chain", "Approval chain"),
				})),
				...result.data.evidence.submittedRevisions.map((id) => ({
					id,
					kind: "submitted_revision",
					label: t(
						"admin:admin.settings.approvalMaintenance.submittedRevision",
						"Submitted revision",
					),
				})),
				...result.data.evidence.decisionEvidence.map((id) => ({
					id,
					kind: "decision_evidence",
					label: t(
						"admin:admin.settings.approvalMaintenance.decisionEvidence",
						"Decision evidence",
					),
				})),
				...result.data.evidence.reviewBindings.map((id) => ({
					id,
					kind: "review_binding",
					label: t("admin:admin.settings.approvalMaintenance.reviewBinding", "Review binding"),
				})),
				...result.data.escalationTransfers.map((id) => ({
					id,
					kind: "escalation_transfer",
					label: t(
						"admin:admin.settings.approvalMaintenance.escalationTransfer",
						"Escalation transfer",
					),
				})),
				...result.data.delivery.messages.map((id) => ({
					id,
					kind: "delivery_message",
					label: t("admin:admin.settings.approvalMaintenance.deliveryMessage", "Delivered message"),
				})),
				...result.data.delivery.work.map((id) => ({
					id,
					kind: "delivery_work",
					label: t("admin:admin.settings.approvalMaintenance.deliveryWork", "Delivery work"),
				})),
				...result.data.delivery.intents.map((id) => ({
					id,
					kind: "delivery_intent",
					label: t("admin:admin.settings.approvalMaintenance.deliveryIntent", "Delivery intent"),
				})),
				...result.data.attention.map((id) => ({
					id,
					kind: "escalation_attention",
					label: t(
						"admin:admin.settings.approvalMaintenance.escalationAttention",
						"Escalation attention",
					),
				})),
			]
		: [];

	return (
		<Card className="min-w-0">
			<CardHeader>
				<div className="flex items-start gap-3">
					<div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
						<IconTrash className="size-5 text-muted-foreground" aria-hidden="true" />
					</div>
					<div className="space-y-1">
						<CardTitle>
							<h2>
								{t("admin:admin.settings.approvalMaintenance.title", "Force delete approval")}
							</h2>
						</CardTitle>
						<CardDescription>
							{t(
								"admin:admin.settings.approvalMaintenance.description",
								"Permanently remove an approval and its linked approval records. Source records and their statuses are preserved.",
							)}
						</CardDescription>
					</div>
				</div>
			</CardHeader>
			<p className="px-6 pb-4 text-sm text-muted-foreground">
				{t(
					"admin:admin.settings.approvalMaintenance.authority",
					"Platform maintenance only. This does not approve or reject an organization’s request. Only explicitly linked approval records are removed.",
				)}
			</p>
			<form
				ref={formElement}
				noValidate
				aria-label={t("admin:admin.settings.approvalMaintenance.title", "Force delete approval")}
				onSubmit={(event) => {
					event.preventDefault();
					event.stopPropagation();
					const target = {
						organizationId: form.state.values.organizationId.trim(),
						approvalId: form.state.values.approvalId.trim(),
					};
					operation.submit(async (activation) => {
						await form.handleSubmit({ activation, target, confirm: false });
						requestAnimationFrame(() => {
							if (operation.current(activation))
								formElement.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
						});
					});
				}}
			>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(formSubmitting) => {
						const isSubmitting = formSubmitting || operation.working;
						return (
							<>
								<CardContent className="space-y-4">
									<fieldset
										disabled={isSubmitting || !scope}
										className="grid min-w-0 gap-4 sm:grid-cols-2"
									>
										<form.Field
											name="organizationId"
											validators={{
												onChange: ({ value }) =>
													value.trim()
														? undefined
														: t(
																"admin:admin.settings.approvalMaintenance.errors.organizationRequired",
																"Enter an organization ID.",
															),
											}}
										>
											{(field) => (
												<TFormItem>
													<TFormLabel required hasError={fieldHasError(field)}>
														{t(
															"admin:admin.settings.approvalMaintenance.organizationId",
															"Organization ID",
														)}
													</TFormLabel>
													<TFormControl hasError={fieldHasError(field)}>
														<Input
															name={field.name}
															value={field.state.value}
															onBlur={field.handleBlur}
															onChange={(event) => {
																setCompletion(null);
																operation.invalidate();
																setConfirmation(null);
																field.handleChange(event.target.value);
															}}
															autoComplete="off"
															autoCapitalize="none"
															spellCheck={false}
															maxLength={255}
															required
														/>
													</TFormControl>
													<TFormDescription>
														{t(
															"admin:admin.settings.approvalMaintenance.organizationHint",
															"The organization that owns the approval.",
														)}
													</TFormDescription>
													<TFormMessage field={field} />
												</TFormItem>
											)}
										</form.Field>
										<form.Field
											name="approvalId"
											validators={{
												onChange: ({ value }) =>
													APPROVAL_ID_PATTERN.test(value.trim())
														? undefined
														: t(
																"admin:admin.settings.approvalMaintenance.errors.approvalInvalid",
																"Enter a valid approval UUID.",
															),
											}}
										>
											{(field) => (
												<TFormItem>
													<TFormLabel required hasError={fieldHasError(field)}>
														{t(
															"admin:admin.settings.approvalMaintenance.approvalId",
															"Approval ID",
														)}
													</TFormLabel>
													<TFormControl hasError={fieldHasError(field)}>
														<Input
															name={field.name}
															value={field.state.value}
															onBlur={field.handleBlur}
															onChange={(event) => {
																setCompletion(null);
																operation.invalidate();
																setConfirmation(null);
																field.handleChange(event.target.value);
															}}
															autoComplete="off"
															autoCapitalize="none"
															spellCheck={false}
															className="font-mono"
															required
														/>
													</TFormControl>
													<TFormDescription>
														{t(
															"admin:admin.settings.approvalMaintenance.approvalHint",
															"A legacy approval request or canonical workflow UUID.",
														)}
													</TFormDescription>
													<TFormMessage field={field} />
												</TFormItem>
											)}
										</form.Field>
									</fieldset>
									{resultTarget && result ? (
										<dl className="grid gap-2 rounded-lg border p-3 text-sm sm:grid-cols-2">
											<div>
												<dt>
													{t(
														"admin:admin.settings.approvalMaintenance.organizationId",
														"Organization ID",
													)}
												</dt>
												<dd className="break-all font-mono">{resultTarget.organizationId}</dd>
											</div>
											<div>
												<dt>
													{t("admin:admin.settings.approvalMaintenance.approvalId", "Approval ID")}
												</dt>
												<dd className="break-all font-mono">{resultTarget.approvalId}</dd>
											</div>
										</dl>
									) : null}
									{result && !result.success && (
										<p role="alert" className="text-sm text-destructive">
											{deletionError(t, result.code)}
										</p>
									)}
									{result?.success && (
										<div role="status" className="space-y-3 rounded-lg border bg-muted/30 p-4">
											<p className="text-sm font-medium">
												{t(
													"admin:admin.settings.approvalMaintenance.success",
													"Approval deleted. Removed records:",
												)}
											</p>
											<ul className="max-h-64 space-y-2 overflow-auto text-sm">
												{deletedRecords.map((record) => (
													<li
														key={`${record.kind}:${record.id}`}
														className="flex flex-col gap-1 sm:flex-row sm:gap-3"
													>
														<span className="text-muted-foreground">{record.label}</span>
														<code className="break-all text-xs" translate="no">
															{record.id}
														</code>
													</li>
												))}
											</ul>
										</div>
									)}
								</CardContent>
								<CardFooter className="border-t bg-muted/30 px-6 py-4">
									<Button type="submit" variant="destructive" disabled={isSubmitting || !scope}>
										{isSubmitting && (
											<IconLoader2
												className="mr-2 size-4 animate-spin motion-reduce:animate-none"
												aria-hidden="true"
											/>
										)}
										{isSubmitting
											? t("admin:admin.settings.approvalMaintenance.deleting", "Deleting…")
											: t("admin:admin.settings.approvalMaintenance.review", "Review deletion")}
									</Button>
								</CardFooter>
							</>
						);
					}}
				</form.Subscribe>
			</form>
			<AlertDialog
				open={!!confirmation && !!scope}
				onOpenChange={(open) => {
					if (!open && !operation.pending.current) setConfirmation(null);
				}}
			>
				<AlertDialogContent
					onEscapeKeyDown={(event) => {
						if (operation.pending.current) event.preventDefault();
					}}
				>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{t(
								"admin:admin.settings.approvalMaintenance.confirmTitle",
								"Permanently delete linked approval records?",
							)}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{t(
								"admin:admin.settings.approvalMaintenance.description",
								"Permanently remove an approval and its linked approval records. Source records and their statuses are preserved.",
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<dl className="space-y-3 text-sm">
						<div>
							<dt>
								{t("admin:admin.settings.approvalMaintenance.organizationId", "Organization ID")}
							</dt>
							<dd className="break-all font-mono" translate="no">
								{confirmation?.target.organizationId}
							</dd>
						</div>
						<div>
							<dt>{t("admin:admin.settings.approvalMaintenance.approvalId", "Approval ID")}</dt>
							<dd className="break-all font-mono" translate="no">
								{confirmation?.target.approvalId}
							</dd>
						</div>
					</dl>
					<AlertDialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={operation.working}
							onClick={() => setConfirmation(null)}
						>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={operation.working || !scope}
							onClick={() => {
								if (!confirmation || !operation.current(confirmation.activation)) return;
								const target = confirmation.target;
								operation.submit((activation) =>
									form.handleSubmit({ activation, target, confirm: true }),
								);
							}}
						>
							{operation.working
								? t("admin:admin.settings.approvalMaintenance.deleting", "Deleting…")
								: t("admin:admin.settings.approvalMaintenance.delete", "Force delete")}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}
