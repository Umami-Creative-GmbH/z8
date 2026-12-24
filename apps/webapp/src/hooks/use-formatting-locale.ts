"use client";

import { useTolgee } from "@tolgee/react";

/** The app's language, for date, number and currency formatting; never the browser's. */
export function useFormattingLocale(): string {
	return useTolgee(["language"]).getLanguage() ?? "en";
}
