"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useMemo } from "react";
import {
	changeEmployeeHomeAddress,
	requestOwnHomeAddressChange,
} from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Button } from "@/components/ui/button";
import { fieldSurfaceClassName } from "@/components/ui/field-trigger";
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
import {
	ADDITIONAL_LINE_MAX_LENGTH,
	CITY_MAX_LENGTH,
	HOME_ADDRESS_COUNTRIES,
	type HomeAddressErrors,
	type HomeAddressInput,
	POSTAL_CODE_MAX_LENGTH,
	parseHomeAddress,
	STREET_MAX_LENGTH,
} from "@/lib/organization/personal-details/home-address";
import { PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH } from "@/lib/organization/personal-details/types";
import { parseValidFrom } from "@/lib/organization/personal-details/validation";
import { formatCountry } from "@/lib/travel-expenses/country-name";
import { FORM_ACTIONS } from "./action-row";
import { fieldRefusalMessage } from "./personal-details-copy";
import { usePersonalDetailsSubmit } from "./use-personal-details-submit";

/** Every address field as typed, a blank optional one as empty text. */
type HomeAddressFormValues = Record<keyof HomeAddressInput, string> & {
	validFrom: string;
	/** Request mode only: the employee's optional note for the decider. */
	reason: string;
};

type FieldName = keyof HomeAddressFormValues;
type AddressField = keyof HomeAddressErrors;

/** Most addresses Z8 records are in Germany: a new one starts there. */
const DEFAULT_COUNTRY = "DE";

/**
 * Records an employee's home address from a valid-from day (#2108), the whole
 * address at once, or, in request mode, asks for a change to one's own from
 * today or later with an optional note. Each field is checked as it is entered
 * with the module's own rules (a German postal code has five digits); the
 * server checks again.
 */
export function HomeAddressForm({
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
	const tolgee = useTolgee(["language"]);
	const locale = tolgee.getLanguage() ?? "en";
	const requesting = target.mode === "request";
	const { error, serverErrors, submit } = usePersonalDetailsSubmit<FieldName>(onSaved);
	const countries = useMemo(
		() =>
			HOME_ADDRESS_COUNTRIES.map((code) => ({ code, name: formatCountry(locale, code) })).sort(
				(left, right) => left.name.localeCompare(right.name, locale),
			),
		[locale],
	);
	const failed = () =>
		requesting
			? t(
					"settings.profile.personalDetails.request.failed",
					"Could not send the request. Try again.",
				)
			: t(
					"settings.personalDetails.homeAddress.saveFailed",
					"Could not save the home address. Try again.",
				);

	const form = useForm({
		defaultValues: {
			validFrom: today,
			street: "",
			additionalLine: "",
			postalCode: "",
			city: "",
			country: DEFAULT_COUNTRY,
			reason: "",
		} satisfies HomeAddressFormValues as HomeAddressFormValues,
		onSubmit: async ({ value }) => {
			const { reason, ...address } = value;
			await submit(
				async () =>
					target.mode === "request"
						? await requestOwnHomeAddressChange({ ...address, reason })
						: await changeEmployeeHomeAddress({ ...address, employeeId: target.employeeId }),
				{
					saved: (data) =>
						!requesting
							? t(
									"settings.personalDetails.homeAddress.saved",
									"Home address saved. The employee has been notified.",
								)
							: "status" in data && data.status === "approved"
								? t(
										"settings.profile.personalDetails.request.homeAddressApprovedAtOnce",
										"Your home address was changed. No one else in your organization approves these requests, so it was approved at once.",
									)
								: t(
										"settings.profile.personalDetails.request.sent",
										"Request sent. You'll be told once it is decided.",
									),
					failed,
				},
			);
		},
	});

	/** The field's refusal as the module words it, checked against the whole address. */
	const addressError = (name: AddressField, values: HomeAddressFormValues) => {
		const parsed = parseHomeAddress(values);
		const code = parsed.ok ? undefined : parsed.errors[name];
		return code ? fieldRefusalMessage(t, code) : undefined;
	};
	const addressValidators = (name: AddressField) => {
		const validate = ({
			fieldApi,
		}: {
			fieldApi: { form: { state: { values: HomeAddressFormValues } } };
		}) => addressError(name, fieldApi.form.state.values);
		return { onChange: validate, onSubmit: validate };
	};

	const textField = (
		name: Exclude<AddressField, "country">,
		label: string,
		options: { required?: boolean; autoComplete: string; maxLength: number; wide?: boolean },
	) => (
		<form.Field
			name={name}
			validators={{
				...addressValidators(name),
				// A German postal code is checked again when the country changes.
				...(name === "postalCode" ? { onChangeListenTo: ["country"] } : {}),
			}}
		>
			{(field) => (
				<TFormItem className={options.wide ? "@lg/main:col-span-2" : undefined}>
					<TFormLabel
						hasError={fieldHasError(field) || !!serverErrors[name]}
						required={options.required}
					>
						{label}
					</TFormLabel>
					<TFormControl hasError={fieldHasError(field) || !!serverErrors[name]}>
						<Input
							name={name}
							autoComplete={options.autoComplete}
							maxLength={options.maxLength}
							value={field.state.value}
							onChange={(event) => field.handleChange(event.target.value)}
							onBlur={field.handleBlur}
						/>
					</TFormControl>
					<TFormMessage field={field}>{serverErrors[name]}</TFormMessage>
				</TFormItem>
			)}
		</form.Field>
	);

	return (
		<form
			noValidate
			aria-label={
				requesting
					? t(
							"settings.profile.personalDetails.request.homeAddressFormLabel",
							"Request a home address change",
						)
					: t("settings.personalDetails.homeAddress.change", "Change home address")
			}
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="space-y-4 rounded-lg border p-4"
		>
			<div className="grid gap-4 @lg/main:grid-cols-2">
				{textField(
					"street",
					t("settings.personalDetails.homeAddress.street", "Street and house number"),
					{ autoComplete: "address-line1", maxLength: STREET_MAX_LENGTH, wide: true },
				)}
				{textField(
					"additionalLine",
					t("settings.personalDetails.homeAddress.additionalLine", "Additional line (optional)"),
					{ autoComplete: "address-line2", maxLength: ADDITIONAL_LINE_MAX_LENGTH, wide: true },
				)}
				{textField(
					"postalCode",
					t("settings.personalDetails.homeAddress.postalCode", "Postal code"),
					{
						required: true,
						autoComplete: "postal-code",
						maxLength: POSTAL_CODE_MAX_LENGTH,
					},
				)}
				{textField("city", t("settings.personalDetails.homeAddress.city", "City"), {
					required: true,
					autoComplete: "address-level2",
					maxLength: CITY_MAX_LENGTH,
				})}
				<form.Field name="country" validators={addressValidators("country")}>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.country} required>
								{t("settings.personalDetails.homeAddress.country", "Country")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.country}>
								<select
									name="country"
									autoComplete="country"
									className={`${fieldSurfaceClassName} h-9 w-full bg-card px-3 text-card-foreground text-sm dark:bg-card`}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								>
									<option value="">
										{t("settings.personalDetails.homeAddress.chooseCountry", "Choose a country")}
									</option>
									{countries.map(({ code, name }) => (
										<option key={code} value={code}>
											{name}
										</option>
									))}
								</select>
							</TFormControl>
							<TFormMessage field={field}>{serverErrors.country}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				<form.Field
					name="validFrom"
					validators={{
						onChange: ({ value }) => {
							const parsed = parseValidFrom(value);
							if (!parsed.ok) return fieldRefusalMessage(t, parsed.code);
							return requesting && value < today
								? fieldRefusalMessage(t, "valid_from_past")
								: undefined;
						},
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
											"settings.profile.personalDetails.request.homeAddressValidFromHelp",
											"The day you move, today or later. The whole address changes from that day.",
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
							<TFormItem className="@lg/main:col-span-2">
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
					<div className={FORM_ACTIONS}>
						<Button type="button" variant="outline" onClick={onCancel} disabled={isSubmitting}>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" disabled={!canSubmit || isSubmitting}>
							{isSubmitting ? (
								<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							{requesting
								? t("settings.profile.personalDetails.request.submit", "Send request")
								: t("settings.personalDetails.homeAddress.save", "Save home address")}
						</Button>
					</div>
				)}
			</form.Subscribe>
		</form>
	);
}
