import "server-only";

import { db } from "@/db";
import { holdsSevereDisabilityPermission } from "@/lib/absences/severe-disability/access";
import { getCurrentSettingsAccess, requireUser } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";

export type EmployeeVacationPageView =
	| { view: "allowance"; organizationId: string }
	| { view: "severeDisabilityOnly"; organizationId: string };

/**
 * Who may open an employee's vacation settings page, and what they see there. Org admins get the
 * whole allowance editor. A holder of the severe disability permission through a custom role
 * (#2138) who is no org admin gets only the severe disability card. Everyone else is sent back to
 * the settings hub, like `requireOrgAdminSettingsAccess`.
 */
export async function resolveEmployeeVacationPageView(): Promise<EmployeeVacationPageView> {
	const authContext = await requireUser();
	// A refusal redirects; a failed database read still throws.
	const caller = await getCurrentSettingsAccess();
	if (
		!caller?.settingsAccess ||
		caller.organizationId !== authContext.session.activeOrganizationId
	) {
		return redirectWithLocale("/settings");
	}
	const organizationId = caller.organizationId;
	if (meetsSettingsAccess(caller.settingsAccess, "orgAdmin")) {
		return { view: "allowance", organizationId };
	}
	if (await holdsSevereDisabilityPermission(db, { organizationId, userId: caller.userId })) {
		return { view: "severeDisabilityOnly", organizationId };
	}
	return redirectWithLocale("/settings");
}
