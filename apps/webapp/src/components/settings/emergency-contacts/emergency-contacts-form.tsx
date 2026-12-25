"use client";

import { IconLoader2, IconPlus, IconTrash } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import { saveEmployeeEmergencyContacts } from "@/app/[locale]/(app)/settings/employees/emergency-contacts-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type {
	EmergencyContactsRefusalDetails,
	EmergencyContactsSaveOutcome,
	EmergencyContactsView,
} from "@/lib/organization/emergency-contacts/types";
import {
	EMERGENCY_CONTACT_NAME_MAX_LENGTH,
	EMERGENCY_CONTACT_RELATIONSHIP_MAX_LENGTH,
	EMERGENCY_CONTACTS_MAX,
	type EmergencyContactErrors,
	type EmergencyContactInput,
	parseEmergencyContact,
	PHONE_NUMBER_MAX_LENGTH,
	parsePrivatePhoneNumber,
} from "@/lib/organization/emergency-contacts/validation";
import {
	EMERGENCY_CONTACTS_REFUSALS,
	emergencyContactFieldMessage,
} from "./emergency-contacts-copy";

type FormValues = {
	emergencyContacts: EmergencyContactInput[];
	privatePhoneNumber: string;
};

type ContactField = keyof EmergencyContactErrors;

const EMPTY_CONTACT: EmergencyContactInput = { name: "", relationship: "", phoneNumber: "" };

/** The longest value each field accepts, as the module checks it. */
const CONTACT_FIELD_MAX_LENGTH: Record<ContactField, number> = {
	name: EMERGENCY_CONTACT_NAME_MAX_LENGTH,
	relationship: EMERGENCY_CONTACT_RELATIONSHIP_MAX_LENGTH,
	phoneNumber: PHONE_NUMBER_MAX_LENGTH,
};

/**
 * Changes an employee's emergency contacts (at most two) and private phone
 * number directly, with no request (#2110): the employee for themselves, or an
 * org admin. Each field is checked as it is typed with the module's own rules;
 * the server checks again.
 */
export function EmergencyContactsForm({
	view,
	onSaved,
	onCancel,
}: {
	view: EmergencyContactsView;
	onSaved: () => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const [error, setError] = useState<string | null>(null);
	const [serverErrors, setServerErrors] = useState<{
		emergencyContacts?: Record<number, EmergencyContactErrors>;
		privatePhoneNumber?: string;
	}>({});
	const failed = () =>
		t("settings.emergencyContacts.saveFailed", "Could not save the emergency contacts. Try again.");
	const savedMessage = (outcome: EmergencyContactsSaveOutcome) => {
		if (!outcome.changed) return t("settings.emergencyContacts.unchanged", "Nothing changed.");
		return outcome.notified
			? t(
					"settings.emergencyContacts.saved",
					"Emergency contacts saved. The employee has been notified.",
				)
			: t("settings.emergencyContacts.savedOwn", "Emergency contacts saved.");
	};

	// The draft is of the contacts as they were when it started: it is saved
	// against that revision, so a refresh while it is open can't make an old draft
	// overwrite newer contacts; the server refuses it as stale instead.
	const [draft] = useState(() => ({
		employeeId: view.employeeId,
		revision: view.revision,
		values: {
			emergencyContacts: view.emergencyContacts.map(({ id, name, relationship, phoneNumber }) => ({
				id,
				name,
				relationship,
				phoneNumber,
			})),
			privatePhoneNumber: view.privatePhoneNumber ?? "",
		} satisfies FormValues as FormValues,
	}));

	const form = useForm({
		defaultValues: draft.values,
		onSubmit: async ({ value }) => {
			setError(null);
			setServerErrors({});
			try {
				const result = await saveEmployeeEmergencyContacts({
					employeeId: draft.employeeId,
					revision: draft.revision,
					emergencyContacts: value.emergencyContacts,
					privatePhoneNumber: value.privatePhoneNumber,
				});
				if (result.success) {
					toast.success(savedMessage(result.data));
					onSaved();
					return;
				}
				const fields = (result.details as EmergencyContactsRefusalDetails | undefined)?.fields;
				if (fields) {
					setServerErrors({
						emergencyContacts: fields.emergencyContacts,
						privatePhoneNumber: fields.privatePhoneNumber
							? emergencyContactFieldMessage(t, fields.privatePhoneNumber)
							: undefined,
					});
				}
				setError(actionErrorMessage(t, result, EMERGENCY_CONTACTS_REFUSALS, failed));
			} catch {
				setError(failed());
			}
		},
	});

	// A server message stands for the value it refused: editing the field drops it.
	const clearServerError = (index: number, name: ContactField) =>
		setServerErrors((current) => {
			const contact = current.emergencyContacts?.[index];
			if (!contact?.[name]) return current;
			return {
				...current,
				emergencyContacts: {
					...current.emergencyContacts,
					[index]: { ...contact, [name]: undefined },
				},
			};
		});
	const serverError = (index: number, name: ContactField) => {
		const code = serverErrors.emergencyContacts?.[index]?.[name];
		return code ? emergencyContactFieldMessage(t, code) : undefined;
	};
	const checkField = (name: ContactField) => (value: string) => {
		const contact = { ...EMPTY_CONTACT, [name]: value };
		const parsed = parseEmergencyContact(contact);
		const code = parsed.ok ? undefined : parsed.errors[name];
		return code ? emergencyContactFieldMessage(t, code) : undefined;
	};

	const contactLabels: Record<ContactField, string> = {
		name: t("settings.emergencyContacts.name", "Name"),
		relationship: t("settings.emergencyContacts.relationship", "Relationship"),
		phoneNumber: t("settings.emergencyContacts.phoneNumber", "Phone number"),
	};

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="space-y-4 rounded-lg border p-4"
		>
			<form.Field name="emergencyContacts" mode="array">
				{(contactsField) => (
					<div className="space-y-4">
						{contactsField.state.value.map((_, index) => (
							<fieldset
								// oxlint-disable-next-line react/no-array-index-key -- a contact is its position; new ones have no id
								key={index}
								className="space-y-3 rounded-md border p-3"
							>
								<div className="flex items-center justify-between gap-2">
									<legend className="text-sm font-medium">
										{t("settings.emergencyContacts.contactNumber", "Emergency contact {number}", {
											number: index + 1,
										})}
									</legend>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onClick={() => {
											// The server's field messages are by position, which a removal shifts.
											setServerErrors({});
											contactsField.removeValue(index);
										}}
									>
										<IconTrash className="size-4" aria-hidden="true" />
										{t("settings.emergencyContacts.remove", "Remove")}
									</Button>
								</div>
								<div className="grid gap-3 @xl:grid-cols-3">
									{(["name", "relationship", "phoneNumber"] as const).map((name) => (
										<form.Field
											key={name}
											name={`emergencyContacts[${index}].${name}`}
											validators={{ onChange: ({ value }) => checkField(name)(value) }}
										>
											{(field) => (
												<TFormItem>
													<TFormLabel
														hasError={fieldHasError(field) || !!serverError(index, name)}
														required
													>
														{contactLabels[name]}
													</TFormLabel>
													<TFormControl
														hasError={fieldHasError(field) || !!serverError(index, name)}
													>
														<Input
															name={`emergencyContacts.${index}.${name}`}
															autoComplete="off"
															type={name === "phoneNumber" ? "tel" : "text"}
															inputMode={name === "phoneNumber" ? "tel" : undefined}
															placeholder={
																name === "relationship"
																	? t(
																			"settings.emergencyContacts.relationshipPlaceholder",
																			"e.g. partner, mother",
																		)
																	: undefined
															}
															maxLength={CONTACT_FIELD_MAX_LENGTH[name]}
															value={field.state.value}
															onChange={(event) => {
																field.handleChange(event.target.value);
																clearServerError(index, name);
															}}
															onBlur={field.handleBlur}
														/>
													</TFormControl>
													<TFormMessage field={field}>{serverError(index, name)}</TFormMessage>
												</TFormItem>
											)}
										</form.Field>
									))}
								</div>
							</fieldset>
						))}
						{contactsField.state.value.length < EMERGENCY_CONTACTS_MAX ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => contactsField.pushValue({ ...EMPTY_CONTACT })}
							>
								<IconPlus className="size-4" aria-hidden="true" />
								{t("settings.emergencyContacts.add", "Add emergency contact")}
							</Button>
						) : (
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.emergencyContacts.maxReached",
									"Two emergency contacts is the most that can be recorded.",
								)}
							</p>
						)}
					</div>
				)}
			</form.Field>
			<form.Field
				name="privatePhoneNumber"
				validators={{
					onChange: ({ value }) => {
						const parsed = parsePrivatePhoneNumber(value);
						return parsed.ok ? undefined : emergencyContactFieldMessage(t, parsed.code);
					},
				}}
			>
				{(field) => (
					<TFormItem className="border-t pt-4">
						<TFormLabel hasError={fieldHasError(field) || !!serverErrors.privatePhoneNumber}>
							{t(
								"settings.emergencyContacts.privatePhoneNumberOptional",
								"Private phone number (optional)",
							)}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field) || !!serverErrors.privatePhoneNumber}>
							<Input
								name="privatePhoneNumber"
								type="tel"
								inputMode="tel"
								autoComplete="tel"
								maxLength={PHONE_NUMBER_MAX_LENGTH}
								className="sm:max-w-xs"
								value={field.state.value}
								onChange={(event) => {
									field.handleChange(event.target.value);
									setServerErrors((current) => ({ ...current, privatePhoneNumber: undefined }));
								}}
								onBlur={field.handleBlur}
							/>
						</TFormControl>
						<TFormDescription>
							{t(
								"settings.emergencyContacts.privatePhoneNumberHelp",
								"Voluntary. For reaching the employee outside work channels.",
							)}
						</TFormDescription>
						<TFormMessage field={field}>{serverErrors.privatePhoneNumber}</TFormMessage>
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
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="button" variant="outline" onClick={onCancel} disabled={isSubmitting}>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" disabled={!canSubmit || isSubmitting}>
							{isSubmitting ? (
								<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							{t("settings.emergencyContacts.save", "Save emergency contacts")}
						</Button>
					</div>
				)}
			</form.Subscribe>
		</form>
	);
}
