import { IconAlertTriangle } from "@tabler/icons-react";
import type { useTranslate } from "@tolgee/react";
import { toast } from "sonner";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";
import { workRestrictionWarningMessage } from "./work-restriction-warning";

type Translate = ReturnType<typeof useTranslate>["t"];

/** Shows what a committed clock-out warns about, on every clock the employee can use. */
export function showClockOutWarnings(
	result: { readonly complianceWarnings?: readonly ComplianceWarning[] },
	t: Translate,
) {
	for (const warning of result.complianceWarnings ?? []) {
		if (warning.type === "work_restriction") {
			// Neutral by design (#2115): never names why the work is restricted.
			toast.warning(t("timeTracking.compliance.violation", "Compliance Violation"), {
				description: workRestrictionWarningMessage(
					warning,
					t,
					document.documentElement.lang || "en",
				),
				duration: 8000,
				icon: <IconAlertTriangle className="size-5 text-orange-500" />,
			});
		} else if (warning.severity === "violation") {
			toast.warning(t("timeTracking.compliance.violation", "Compliance Violation"), {
				description: warning.message,
				duration: 8000,
				icon: <IconAlertTriangle className="size-5 text-orange-500" />,
			});
		} else {
			toast.info(t("timeTracking.compliance.warning", "Compliance Notice"), {
				description: warning.message,
				duration: 6000,
			});
		}
	}
}
