"use client";

import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import type { ServerActionResult } from "@/lib/effect/result";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { PersonalDetailsRefusalDetails } from "@/lib/organization/personal-details/types";
import { fieldRefusalMessage, PERSONAL_DETAILS_REFUSALS } from "./personal-details-copy";

/**
 * How a personal details form sends a change or a request (#2069–#2073): a
 * success is toasted and closes the form; a refusal is worded as the form's
 * error, with each refused field's message next to that field.
 */
export function usePersonalDetailsSubmit<FieldName extends string>(onSaved: () => void) {
	const { t } = useTranslate();
	const [error, setError] = useState<string | null>(null);
	const [serverErrors, setServerErrors] = useState<Partial<Record<FieldName, string>>>({});

	async function submit<Result extends ServerActionResult<unknown>>(
		send: () => Promise<Result>,
		copy: {
			/** The success toast, which may depend on the outcome (a request approved at once). */
			saved: (data: Extract<Result, { success: true }>["data"]) => string;
			/** The error when the server refuses without a more precise wording, or fails. */
			failed: () => string;
		},
	) {
		setError(null);
		setServerErrors({});
		try {
			const result = await send();
			if (result.success) {
				toast.success(copy.saved(result.data));
				onSaved();
				return;
			}
			const fields = (result.details as PersonalDetailsRefusalDetails | undefined)?.fields;
			if (fields) {
				setServerErrors(
					Object.fromEntries(
						Object.entries(fields).map(([name, code]) => [name, fieldRefusalMessage(t, code)]),
					) as Partial<Record<FieldName, string>>,
				);
			}
			setError(actionErrorMessage(t, result, PERSONAL_DETAILS_REFUSALS, copy.failed));
		} catch {
			setError(copy.failed());
		}
	}

	return { error, serverErrors, submit };
}
