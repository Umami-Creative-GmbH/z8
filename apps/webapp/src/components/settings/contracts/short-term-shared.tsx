"use client";

import { useTolgee, type useTranslate } from "@tolgee/react";
import { Badge } from "@/components/ui/badge";
import type { StatutoryAcknowledgementReviewStatus } from "@/lib/statutory/acknowledgement-history";

export type Translate = ReturnType<typeof useTranslate>["t"];

/** The UI language, for month and currency formatting. */
export function useFormattingLocale(): string {
	return useTolgee(["language"]).getLanguage() ?? "en";
}

/** Where a Berufsmäßigkeit prompt stands. */
export function VerificationStatusBadge({
	status,
	t,
}: {
	status: StatutoryAcknowledgementReviewStatus | null | undefined;
	t: Translate;
}) {
	switch (status) {
		case "current":
			return (
				<Badge variant="secondary">
					{t("settings.contracts.shortTerm.verification.verified", "Verified")}
				</Badge>
			);
		case "stale":
			return (
				<Badge variant="destructive">
					{t(
						"settings.contracts.shortTerm.verification.stale",
						"Verify again: work or shifts changed",
					)}
				</Badge>
			);
		default:
			return (
				<Badge variant="destructive">
					{t("settings.contracts.shortTerm.verification.needed", "Verification needed")}
				</Badge>
			);
	}
}
