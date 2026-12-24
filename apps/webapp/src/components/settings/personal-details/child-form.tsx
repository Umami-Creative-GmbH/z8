"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useMemo, useState } from "react";
import { Temporal } from "temporal-polyfill";
import {
	addEmployeeChild,
	correctEmployeeChild,
	requestOwnChildChange,
} from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Button } from "@/components/ui/button";
import { fieldSurfaceClassName } from "@/components/ui/field-trigger";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import {
	CHILD_GENDERS,
	CHILD_NAME_MAX_LENGTH,
	type ChildErrors,
	enteredChildChanges,
	parseChild,
} from "@/lib/organization/personal-details/child";
import {
	type ChildView,
	PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH,
} from "@/lib/organization/personal-details/types";
import { FORM_ACTIONS } from "./action-row";
import { childGenderLabel, fieldRefusalMessage } from "./personal-details-copy";
import { usePersonalDetailsSubmit } from "./use-personal-details-submit";

type ChildFormValues = {
	firstName: string;
	lastName: string;
	dateOfBirth: string;
	gender: string;
	/** Request mode only: the employee's optional note for the decider. */
	reason: string;
};

type FieldName = keyof ChildFormValues;
type ChildField = keyof ChildErrors;

/**
 * Adds or corrects one child (#2109): a decider directly, or the employee by a
 * request with an optional note. A correction starts from the child as
 * recorded and sends only the fields changed. Each field is checked as it is entered with the module's own rules
 * (a date of birth not after today in the organization's timezone); the server
 * checks again.
 */
export function ChildForm({
	today,
	onSaved,
	onCancel,
	...target
}: (
	| { mode: "add"; employeeId: string }
	| { mode: "correct"; employeeId: string; child: ChildView }
	| { mode: "requestAdd" }
	| { mode: "requestCorrect"; child: ChildView }
) & {
	/** Today in the organization's timezone, YYYY-MM-DD: the latest date of birth. */
	today: string;
	onSaved: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const requesting = target.mode === "requestAdd" || target.mode === "requestCorrect";
	const child = target.mode === "correct" || target.mode === "requestCorrect" ? target.child : null;
	const { error, serverErrors, submit } = usePersonalDetailsSubmit<FieldName>(onSaved);
	// The prop is the server's calendar day as text; the rules take it as a day.
	const latestDateOfBirth = useMemo(() => Temporal.PlainDate.from(today), [today]);
	const failed = () =>
		requesting
			? t(
					"settings.profile.personalDetails.request.failed",
					"Could not send the request. Try again.",
				)
			: t("settings.personalDetails.children.saveFailed", "Could not save the child. Try again.");

	// The values the form opened with, kept while it is open: a correction sends what differs.
	const [started] = useState<ChildFormValues>(() => ({
		firstName: child?.firstName ?? "",
		lastName: child?.lastName ?? "",
		dateOfBirth: child?.dateOfBirth ?? "",
		gender: child?.gender ?? "",
		reason: "",
	}));
	const form = useForm({
		defaultValues: started,
		onSubmit: async ({ value }) => {
			const entered = {
				firstName: value.firstName,
				lastName: value.lastName,
				dateOfBirth: value.dateOfBirth,
				gender: value.gender === "" ? null : value.gender,
			};
			// A correction sends only the fields changed here: one someone else changed
			// since this form opened keeps their value.
			const { gender, ...changed } = enteredChildChanges(started, value);
			const changes = gender === undefined ? changed : { ...changed, gender: gender || null };
			await submit(
				async () => {
					switch (target.mode) {
						case "add":
							return await addEmployeeChild({ ...entered, employeeId: target.employeeId });
						case "correct":
							return await correctEmployeeChild({
								...changes,
								employeeId: target.employeeId,
								childId: target.child.id,
							});
						case "requestAdd":
							return await requestOwnChildChange({
								...entered,
								action: "add",
								reason: value.reason,
							});
						case "requestCorrect":
							return await requestOwnChildChange({
								...changes,
								action: "correct",
								childId: target.child.id,
								reason: value.reason,
							});
					}
				},
				{
					saved: (data) =>
						!requesting
							? t(
									"settings.personalDetails.children.saved",
									"Child saved. The employee has been notified.",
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
					failed,
				},
			);
		},
	});

	/** The field's refusal as the module words it, checked against the whole child. */
	const childValidators = (name: ChildField) => {
		const validate = ({
			fieldApi,
		}: {
			fieldApi: { form: { state: { values: ChildFormValues } } };
		}) => {
			const parsed = parseChild(fieldApi.form.state.values, latestDateOfBirth);
			const code = parsed.ok ? undefined : parsed.errors[name];
			return code ? fieldRefusalMessage(t, code) : undefined;
		};
		return { onChange: validate, onSubmit: validate };
	};

	const textField = (
		name: "firstName" | "lastName",
		label: string,
		options: { required?: boolean; autoComplete: string },
	) => (
		<form.Field name={name} validators={childValidators(name)}>
			{(field) => (
				<TFormItem>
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
							maxLength={CHILD_NAME_MAX_LENGTH * 2}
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

	const formLabel = (() => {
		switch (target.mode) {
			case "add":
				return t("settings.personalDetails.children.add", "Add child");
			case "correct":
				return t("settings.personalDetails.children.correct", "Correct child");
			case "requestAdd":
				return t(
					"settings.profile.personalDetails.request.childAddFormLabel",
					"Request to add a child",
				);
			case "requestCorrect":
				return t(
					"settings.profile.personalDetails.request.childCorrectFormLabel",
					"Request a correction of this child",
				);
		}
	})();

	return (
		<form
			noValidate
			aria-label={formLabel}
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="space-y-4 rounded-lg border p-4"
		>
			<div className="grid gap-4 @lg/main:grid-cols-2">
				{textField("firstName", t("settings.personalDetails.children.firstName", "First name"), {
					required: true,
					autoComplete: "off",
				})}
				{textField(
					"lastName",
					t("settings.personalDetails.children.lastName", "Last name (optional)"),
					{ autoComplete: "off" },
				)}
				<form.Field name="dateOfBirth" validators={childValidators("dateOfBirth")}>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.dateOfBirth} required>
								{t("settings.personalDetails.children.dateOfBirth", "Date of birth")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.dateOfBirth}>
								<Input
									name="dateOfBirth"
									type="date"
									autoComplete="off"
									max={today}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							</TFormControl>
							<TFormMessage field={field}>{serverErrors.dateOfBirth}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="gender" validators={childValidators("gender")}>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || !!serverErrors.gender}>
								{t("settings.personalDetails.children.gender", "Gender (optional)")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || !!serverErrors.gender}>
								<select
									name="gender"
									className={`${fieldSurfaceClassName} h-9 w-full bg-card px-3 text-card-foreground text-sm dark:bg-card`}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								>
									<option value="">
										{t("settings.personalDetails.children.genderNone", "Not given")}
									</option>
									{CHILD_GENDERS.map((gender) => (
										<option key={gender} value={gender}>
											{childGenderLabel(t, gender)}
										</option>
									))}
								</select>
							</TFormControl>
							<TFormMessage field={field}>{serverErrors.gender}</TFormMessage>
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
								: t("settings.personalDetails.children.save", "Save child")}
						</Button>
					</div>
				)}
			</form.Subscribe>
		</form>
	);
}
