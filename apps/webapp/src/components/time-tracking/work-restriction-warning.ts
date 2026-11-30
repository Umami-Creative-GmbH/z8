import type { useTranslate } from "@tolgee/react";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";
import { workRestrictionLimitText } from "@/lib/scheduling/compliance/work-restriction-limit-text";

type Translate = ReturnType<typeof useTranslate>["t"];

/**
 * A neutral clock-out warning (#2115, #2117): that the work conflicts with a work restriction, and
 * the operative limit. Never the law or the reason.
 */
export function workRestrictionWarningMessage(
	warning: Pick<ComplianceWarning, "restriction" | "limitValue">,
	t: Translate,
	locale: string,
): string {
	return t(
		"timeTracking.compliance.workRestrictionLimit",
		"This work conflicts with a work restriction: {limit}.",
		{
			limit: workRestrictionLimitText(
				warning.restriction ?? "no_work",
				warning.limitValue,
				t,
				locale,
			),
		},
	);
}
