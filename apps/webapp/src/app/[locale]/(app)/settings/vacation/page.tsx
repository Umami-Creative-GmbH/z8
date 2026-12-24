import { IconCalendar } from "@tabler/icons-react";
import { Suspense } from "react";
import { HolidayManagement } from "@/components/settings/holiday/holiday-management";
import { SettingsPageSkeleton } from "@/components/settings/settings-skeletons";
import { AbsenceSettingsTabs } from "@/components/settings/vacation/absence-settings-tabs";
import { EmployeeSickNoteSetting } from "@/components/settings/vacation/employee-sick-note-setting";
import { HistoricalLeaveLossReview } from "@/components/settings/vacation/historical-leave-loss-review";
import { RetiredPoliciesAwaitingDesignation } from "@/components/settings/vacation/retired-policies-awaiting-designation";
import { ProrationNotice } from "@/components/settings/vacation/proration-notice";
import { WorkingWeekNotice } from "@/components/settings/vacation/working-week-notice";
import { VacationManagement } from "@/components/settings/vacation/vacation-management";
import { VacationPoliciesTable } from "@/components/settings/vacation/vacation-policies-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { db } from "@/db";
import { loadAbsenceSettings } from "@/lib/absences/absence-settings";
import { ensureDefaultAbsenceCategoriesForOrganization } from "@/lib/absences/default-absence-categories";
import { loadProrationNoticeForPage } from "@/lib/absences/proration-notice-store";
import { loadWorkingWeekNoticeForPage } from "@/lib/absences/working-week-notice-store";
import { getCurrentSettingsAccess } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";
import { isPersonnelFilesEnabled } from "@/lib/personnel-file/access-store";
import { getTranslate } from "@/tolgee/server";

async function VacationSettingsContent() {
	const [t, caller] = await Promise.all([getTranslate(), getCurrentSettingsAccess()]);

	if (!caller?.settingsAccess || !meetsSettingsAccess(caller.settingsAccess, "scopedManager")) {
		return redirectWithLocale("/settings");
	}

	const { organizationId, settingsAccess } = caller;
	const canManagePolicies = meetsSettingsAccess(settingsAccess, "orgAdmin");

	// Owners and admins only: managers can open this page too (#1112).
	const [absenceSettings, personnelFilesEnabled, , prorationNotice, workingWeekNotice] =
		canManagePolicies
			? await Promise.all([
					loadAbsenceSettings(db, organizationId),
					isPersonnelFilesEnabled(db, organizationId),
					ensureDefaultAbsenceCategoriesForOrganization(organizationId),
					loadProrationNoticeForPage(db, { organizationId }),
					loadWorkingWeekNoticeForPage(db, { organizationId }),
				])
			: [null, false, undefined, null, null];

	const allowedAssignmentTypes = canManagePolicies
		? (["team", "employee"] as const)
		: (["employee"] as const);

	return (
		<AbsenceSettingsTabs
			key={organizationId}
			panels={{
				vacation: (
					<VacationManagement
						organizationId={organizationId}
						allowedAssignmentTypes={allowedAssignmentTypes}
						canManageCategories={canManagePolicies}
						notice={
							prorationNotice?.length || workingWeekNotice?.length ? (
								<>
									{prorationNotice?.length ? <ProrationNotice rows={prorationNotice} /> : null}
									{workingWeekNotice?.length ? (
										<WorkingWeekNotice rows={workingWeekNotice} />
									) : null}
								</>
							) : null
						}
						absenceSettings={
							absenceSettings ? (
								<EmployeeSickNoteSetting
									enabled={absenceSettings.employeeSickNoteUpload}
									personnelFilesEnabled={personnelFilesEnabled}
								/>
							) : null
						}
					>
						<div className="grid gap-4">
							<Card>
								<CardHeader>
									<CardTitle className="flex items-center gap-2">
										<IconCalendar className="size-5" />
										{t("settings.vacation.vacationPolicies", "Vacation Policies")}
									</CardTitle>
									<CardDescription>
										{t(
											"settings.vacation.createDifferentPoliciesForVariousTeamsOrEmployeeGroups",
											"Create different policies for various teams or employee groups",
										)}
									</CardDescription>
								</CardHeader>
								<CardContent>
									<VacationPoliciesTable
										organizationId={organizationId}
										canManagePolicies={canManagePolicies}
									/>
								</CardContent>
							</Card>
							{canManagePolicies ? (
								<>
									<RetiredPoliciesAwaitingDesignation organizationId={organizationId} />
									<HistoricalLeaveLossReview organizationId={organizationId} />
								</>
							) : null}
						</div>
					</VacationManagement>
				),
				holidays: (
					<HolidayManagement organizationId={organizationId} canManage={canManagePolicies} />
				),
			}}
		/>
	);
}

function VacationSettingsLoading() {
	return (
		<SettingsPageSkeleton
			width="standard"
			variant="list"
			label={{
				labelKey: "common.loadingRegions.vacationSettings",
				labelDefault: "Loading vacation settings",
			}}
		/>
	);
}

export default function VacationSettingsPage() {
	return (
		<Suspense fallback={<VacationSettingsLoading />}>
			<VacationSettingsContent />
		</Suspense>
	);
}
