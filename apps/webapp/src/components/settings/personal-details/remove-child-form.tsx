"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import {
	removeEmployeeChild,
	requestOwnChildChange,
} from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Button } from "@/components/ui/button";
import { fieldSurfaceClassName } from "@/components/ui/field-trigger";
import { Textarea } from "@/components/ui/textarea";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { childDisplayName } from "@/lib/organization/personal-details/child";
import {
	CHILD_REMOVAL_REASONS,
	type ChildView,
	PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH,
} from "@/lib/organization/personal-details/types";
import { FORM_ACTIONS } from "./action-row";
import { childRemovalReasonLabel, fieldRefusalMessage } from "./personal-details-copy";
import { usePersonalDetailsSubmit } from "./use-personal-details-submit";

type RemoveChildFormValues = { reason: string };

/**
 * Removes one child (#2109), always with a reason: a decider picks why (the
 * audit entry, the removal's only trail, keeps the reason and never a name); the
 * employee asks for it with a reason for the decider.
 */
export function RemoveChildForm({
	child,
	onSaved,
	onCancel,
	...target
}: ({ mode: "remove"; employeeId: string } | { mode: "requestRemove" }) & {
	child: ChildView;
	onSaved: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const requesting = target.mode === "requestRemove";
	const { error, serverErrors, submit } = usePersonalDetailsSubmit<"reason">(onSaved);
	const name = childDisplayName(child);

	const form = useForm({
		defaultValues: { reason: "" } satisfies RemoveChildFormValues as RemoveChildFormValues,
		onSubmit: async ({ value }) => {
			await submit(
				async () =>
					target.mode === "remove"
						? await removeEmployeeChild({
								employeeId: target.employeeId,
								childId: child.id,
								reason: value.reason as (typeof CHILD_REMOVAL_REASONS)[number],
							})
						: await requestOwnChildChange({
								action: "remove",
								childId: child.id,
								reason: value.reason,
							}),
				{
					saved: (data) =>
						!requesting
							? t(
									"settings.personalDetails.children.removed",
									"Child removed. The employee has been notified.",
								)
							: data && "status" in data && data.status === "approved"
								? t(
										"settings.profile.personalDetails.request.childApprovedAtOnce",
										"Your children were changed. No one else in your organization approves these requests, so it was approved at once.",
									)
								: t(
										"settings.profile.personalDetails.request.sent",
										"Request sent. You'll be told once it is decided.",
									),
					failed: () =>
						requesting
							? t(
									"settings.profile.personalDetails.request.failed",
									"Could not send the request. Try again.",
								)
							: t(
									"settings.personalDetails.children.removeFailed",
									"Could not remove the child. Try again.",
								),
				},
			);
		},
	});

	return (
		<form
			noValidate
			aria-label={
				requesting
					? t(
							"settings.profile.personalDetails.request.childRemoveFormLabel",
							"Request to remove {name}",
							{
								name,
							},
						)
					: t("settings.personalDetails.children.removeFormLabel", "Remove {name}", { name })
			}
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="space-y-4 rounded-lg border p-4"
		>
			<form.Field
				name="reason"
				validators={{
					onSubmit: ({ value }) =>
						value.trim() === "" ? fieldRefusalMessage(t, "reason_required") : undefined,
					onChange: ({ value }) =>
						value.trim().length > PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH
							? fieldRefusalMessage(t, "reason_too_long")
							: undefined,
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field) || !!serverErrors.reason} required>
							{t("settings.personalDetails.children.removeReason", "Reason")}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field) || !!serverErrors.reason}>
							{requesting ? (
								<Textarea
									name="reason"
									rows={2}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							) : (
								<select
									name="reason"
									className={`${fieldSurfaceClassName} h-9 w-full bg-card px-3 text-card-foreground text-sm dark:bg-card`}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								>
									<option value="">
										{t("settings.personalDetails.children.chooseReason", "Choose a reason")}
									</option>
									{CHILD_REMOVAL_REASONS.map((reason) => (
										<option key={reason} value={reason}>
											{childRemovalReasonLabel(t, reason)}
										</option>
									))}
								</select>
							)}
						</TFormControl>
						<TFormDescription>
							{requesting
								? t(
										"settings.profile.personalDetails.request.childRemoveHelp",
										"Tell HR why this child should be removed, for example because it was recorded twice.",
									)
								: t(
										"settings.personalDetails.children.removeHelp",
										"The child's record is deleted. The employee is told that a child was removed.",
									)}
						</TFormDescription>
						<TFormMessage field={field}>{serverErrors.reason}</TFormMessage>
					</TFormItem>
				)}
			</form.Field>
			{error ? (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			) : null}
			<form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
				{([canSubmit, isSubmitting]) => (
					<div className={FORM_ACTIONS}>
						<Button type="button" variant="outline" onClick={onCancel} disabled={isSubmitting}>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button
							type="submit"
							variant={requesting ? "default" : "destructive"}
							disabled={!canSubmit || isSubmitting}
						>
							{isSubmitting ? (
								<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							{requesting
								? t("settings.profile.personalDetails.request.submit", "Send request")
								: t("settings.personalDetails.children.remove", "Remove child")}
						</Button>
					</div>
				)}
			</form.Subscribe>
		</form>
	);
}
