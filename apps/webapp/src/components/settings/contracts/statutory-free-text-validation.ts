import type { Translate } from "@/lib/organization-action/action-error-message";
import { STATUTORY_FREE_TEXT_MAX_LENGTH } from "@/lib/statutory/documenting/free-text-schema";

/**
 * Refuses a reason or legal note that is longer than the documenting command takes once trimmed
 * (#2219), with the generic text the server's refusal would show. Not a native `maxLength`: that
 * counts the whitespace the server trims and would silently cut a pasted text.
 */
export function statutoryFreeTextTooLong(t: Translate, value: string): string | undefined {
	return value.trim().length > STATUTORY_FREE_TEXT_MAX_LENGTH
		? t("common.actionErrors.invalidInput", "Check your input and try again.")
		: undefined;
}
