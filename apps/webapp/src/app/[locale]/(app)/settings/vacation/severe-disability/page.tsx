import { Suspense } from "react";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/db";
import { listSevereDisabilityPickerEmployees } from "@/lib/absences/severe-disability/picker";
import { getCurrentSettingsAccess, requireUser } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { getTranslate } from "@/tolgee/server";
import { SevereDisabilityPicker } from "./severe-disability-picker";

/**
 * The navigation entry to the severe disability card for a holder of the permission (#2160).
 * The picker read decides access itself; anyone without the permission is sent back to the
 * settings hub, like the card's page.
 */
async function SevereDisabilityPickerContent() {
	const authContext = await requireUser();
	const caller = await getCurrentSettingsAccess();
	if (
		!caller?.settingsAccess ||
		caller.organizationId !== authContext.session.activeOrganizationId
	) {
		return redirectWithLocale("/settings");
	}
	const [employees, t] = await Promise.all([
		listSevereDisabilityPickerEmployees(
			{ organizationId: caller.organizationId, actorUserId: caller.userId },
			{ database: db },
		),
		getTranslate(),
	]);
	if (employees === null) return redirectWithLocale("/settings");

	return (
		<div className="page-frame">
			<div className="page-measure space-y-6">
				<PageHeader
					title={t("settings.vacation.severeDisability.pageTitle", "Severe disability status")}
					description={t(
						"settings.vacation.severeDisability.picker.description",
						"Choose an employee to open their severe disability status.",
					)}
				/>
				<SevereDisabilityPicker employees={employees} />
			</div>
		</div>
	);
}

export default function SevereDisabilityPickerPage() {
	return (
		<Suspense fallback={<SettingsContentLoading />}>
			<SevereDisabilityPickerContent />
		</Suspense>
	);
}
