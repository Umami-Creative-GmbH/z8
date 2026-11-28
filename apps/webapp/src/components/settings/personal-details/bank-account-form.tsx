"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	changeEmployeeBankAccount,
	requestOwnBankAccountChange,
} from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import {
	PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH,
	type PersonalDetailsRefusalDetails,
} from "@/lib/organization/personal-details/types";
import {
	parseAccountHolder,
	parseBic,
	parseIban,
	parseValidFrom,
} from "@/lib/organization/personal-details/validation";
import { fieldRefusalMessage, PERSONAL_DETAILS_REFUSALS } from "./personal-details-copy";

type BankAccountFormValues = {
	validFrom: string;
	accountHolder: string;
	iban: string;
	bic: string;
	/** Request mode only: the employee's optional note for the decider. */
	reason: string;
};

type FieldName = keyof BankAccountFormValues;

/**
 * Records an employee's bank account from a valid-from day (#2069), or, in
 * request mode, asks for a change to one's own from today or later with an
 * optional note (#2072). Each field is checked as it is typed with the module's
 * own rules; the server checks again.
 */
export function BankAccountForm({
	today,
	onSaved,
	onCancel,
	...target
}: (
	| { mode?: "change"; employeeId: string }
	/** The employee's own request: someone who may decide approves it. */
	| { mode: "request" }
) & {
	/** Today in the organization's timezone, YYYY-MM-DD: the default valid-from. */
	today: string;
	onSaved: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const requesting = target.mode === "request";
	const [error, setError] = useState<string | null>(null);
	const [serverErrors, setServerErrors] = useState<Partial<Record<FieldName, string>>>({});

	const form = useForm({
		defaultValues: {
			validFrom: today,
			accountHolder: "",
			iban: "",
			bic: "",
			reason: "",
		} satisfies BankAccountFormValues as BankAccountFormValues,
		onSubmit: async ({ value }) => {
			setError(null);
			setServerErrors({});
			const account = {
				validFrom: value.validFrom,
				accountHolder: value.accountHolder,
				iban: value.iban,
				bic: value.bic,
			};
			try {
				const result =
					target.mode === "request"
						? await requestOwnBankAccountChange({ ...account, reason: value.reason })
						: await changeEmployeeBankAccount({ ...account, employeeId: target.employeeId });
				if (result.success) {
					toast.success(
						target.mode !== "request"
							? t(
									"settings.personalDetails.bankAccount.saved",
									"Bank account saved. The employee has been notified.",
								)
							: "status" in result.data && result.data.status === "approved"
								? t(
										"settings.profile.personalDetails.request.approvedAtOnce",
										"Your bank account was changed. No one else in your organization approves these requests, so it was approved at once.",
									)
								: t(
										"settings.profile.personalDetails.request.sent",
										"Request sent. You'll be told once it is decided.",
									),
					);
					onSaved();
					return;
				}
				const fields = (result.details as PersonalDetailsRefusalDetails | undefined)?.fields;
				if (fields) {
					setServerErrors(
						Object.fromEntries(
							Object.entries(fields).map(([name, code]) => [name, fieldRefusalMessage(t, code)]),
						),
					);
				}
				setError(
					requesting
						? actionErrorMessage(t, result, PERSONAL_DETAILS_REFUSALS, [
								"settings.profile.personalDetails.request.failed",
								"Could not send the request. Try again.",
							])
						: actionErrorMessage(t, result, PERSONAL_DETAILS_REFUSALS, [
								"settings.personalDetails.bankAccount.saveFailed",
								"Could not save the bank account. Try again.",
							]),
				);
			} catch {
				setError(
					requesting
						? t(
								"settings.profile.personalDetails.request.failed",
								"Could not send the request. Try again.",
							)
						: t(
								"settings.personalDetails.bankAccount.saveFailed",
								"Could not save the bank account. Try again.",
							),
				);
			}
		},
	});

	const check = <Code extends Parameters<typeof fieldRefusalMessage>[1]>(
		parsed: { ok: true } | { ok: false; code: Code },
	) => (parsed.ok ? undefined : fieldRefusalMessage(t, parsed.code));

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="space-y-4 rounded-lg border p-4"
		>
			<div className="grid gap-4 sm:grid-cols-2">
				<form.Field
					name="accountHolder"
					validators={{ onChange: ({ value }) => check(parseAccountHolder(value)) }}
				>
					{(field) => (
						<TFormItem className="sm:col-span-2">
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.accountHolder} required>
								{t("settings.personalDetails.bankAccount.accountHolder", "Account holder")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.accountHolder}>
								<Input
									name="accountHolder"
									autoComplete="off"
									maxLength={200}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							</TFormControl>
							<TFormMessage field={field}>{serverErrors.accountHolder}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="iban" validators={{ onChange: ({ value }) => check(parseIban(value)) }}>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.iban} required>
								{t("settings.personalDetails.bankAccount.iban", "IBAN")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.iban}>
								<Input
									name="iban"
									autoComplete="off"
									spellCheck={false}
									inputMode="text"
									className="font-mono"
									placeholder="DE89 3704 0044 0532 0130 00"
									maxLength={60}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							</TFormControl>
							<TFormDescription>
								{t(
									"settings.personalDetails.bankAccount.ibanHelp",
									"With or without spaces. SEPA countries only.",
								)}
							</TFormDescription>
							<TFormMessage field={field}>{serverErrors.iban}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="bic" validators={{ onChange: ({ value }) => check(parseBic(value)) }}>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.bic}>
								{t("settings.personalDetails.bankAccount.bicOptional", "BIC (optional)")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.bic}>
								<Input
									name="bic"
									autoComplete="off"
									spellCheck={false}
									className="font-mono"
									maxLength={20}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							</TFormControl>
							<TFormMessage field={field}>{serverErrors.bic}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				<form.Field
					name="validFrom"
					validators={{
						onChange: ({ value }) =>
							check(parseValidFrom(value)) ??
							(requesting && value < today ? fieldRefusalMessage(t, "valid_from_past") : undefined),
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.validFrom} required>
								{t("settings.personalDetails.validFrom", "Valid from")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.validFrom}>
								<Input
									name="validFrom"
									type="date"
									autoComplete="off"
									min={requesting ? today : undefined}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							</TFormControl>
							<TFormDescription>
								{requesting
									? t(
											"settings.profile.personalDetails.request.validFromHelp",
											"Today or later. Your next salary goes to the account in force on payday.",
										)
									: t(
											"settings.personalDetails.validFromHelp",
											"A past date corrects the history; the same date replaces that entry.",
										)}
							</TFormDescription>
							<TFormMessage field={field}>{serverErrors.validFrom}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				{requesting ? (
					<form.Field
						name="reason"
						validators={{
							onChange: ({ value }) =>
								value.trim().length > PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH
									? fieldRefusalMessage(t, "reason_too_long")
									: undefined,
						}}
					>
						{(field) => (
							<TFormItem className="sm:col-span-2">
								<TFormLabel hasError={fieldHasError(field) || !!serverErrors.reason}>
									{t("settings.profile.personalDetails.request.reason", "Note (optional)")}
								</TFormLabel>
								<TFormControl hasError={fieldHasError(field) || !!serverErrors.reason}>
									<Textarea
										name="reason"
										rows={2}
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
									/>
								</TFormControl>
								<TFormDescription>
									{t(
										"settings.profile.personalDetails.request.reasonHelp",
										"Anything the person approving it should know, such as why you're switching banks.",
									)}
								</TFormDescription>
								<TFormMessage field={field}>{serverErrors.reason}</TFormMessage>
							</TFormItem>
						)}
					</form.Field>
				) : null}
			</div>
			{error ? (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			) : null}
			<form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
				{([canSubmit, isSubmitting]) => (
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="button" variant="outline" onClick={onCancel} disabled={isSubmitting}>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" disabled={!canSubmit || isSubmitting}>
							{isSubmitting ? (
								<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							{requesting
								? t("settings.profile.personalDetails.request.submit", "Send request")
								: t("settings.personalDetails.bankAccount.save", "Save bank account")}
						</Button>
					</div>
				)}
			</form.Subscribe>
		</form>
	);
}
