import "server-only";

import { db } from "@/db";
import { holdsSevereDisabilityPermission } from "@/lib/absences/severe-disability/access";
import { getCurrentSettingsAccess, requireUser } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import {
	meetsSettingsAccess,
	type SettingsAccess,
} from "@/lib/organization-action/settings-access-level";

export type EmployeeVacationPageView =
	| { view: "allowance"; organizationId: string }
	| { view: "severeDisabilityOnly"; organizationId: string };

/**
 * The signed-in caller with Settings access in their active organization, or a redirect to the
 * settings hub. The severe disability pages (the card and its picker, #2138, #2160) start here
 * and decide the permission themselves. A failed database read still throws.
 */
export async function resolveSettingsCallerOfActiveOrganization(): Promise<{
	organizationId: string;
	userId: string;
	settingsAccess: SettingsAccess;
}> {
	const authContext = await requireUser();
	const caller = await getCurrentSettingsAccess();
	if (
		!caller?.settingsAccess ||
		caller.organizationId !== authContext.session.activeOrganizationId
	) {
		return redirectWithLocale("/settings");
	}
	return {
		organizationId: caller.organizationId,
		userId: caller.userId,
		settingsAccess: caller.settingsAccess,
	};
}

/**
 * Who may open an employee's vacation settings page, and what they see there. Org admins get the
 * whole allowance editor. A holder of the severe disability permission through a custom role
 * (#2138) who is no org admin gets only the severe disability card. Everyone else is sent back to
 * the settings hub, like `requireOrgAdminSettingsAccess`.
 */
export async function resolveEmployeeVacationPageView(): Promise<EmployeeVacationPageView> {
	const caller = await resolveSettingsCallerOfActiveOrganization();
	const organizationId = caller.organizationId;
	if (meetsSettingsAccess(caller.settingsAccess, "orgAdmin")) {
		return { view: "allowance", organizationId };
	}
	if (await holdsSevereDisabilityPermission(db, { organizationId, userId: caller.userId })) {
		return { view: "severeDisabilityOnly", organizationId };
	}
	return redirectWithLocale("/settings");
}
