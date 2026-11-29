"use client";

import { useTranslate } from "@tolgee/react";
import { EmergencyContactsCard } from "@/components/settings/emergency-contacts/emergency-contacts-card";
import { PersonalDetailsCard } from "@/components/settings/personal-details/personal-details-card";
import { PageHeader } from "@/components/ui/page-header";
import type { EmergencyContactsView } from "@/lib/organization/emergency-contacts/types";
import type { PersonalDetailsView } from "@/lib/organization/personal-details/types";

/**
 * The employee page for a viewer without the employee record: a payroll access
 * holder who decides the employee's personal details (#2071) sees that card,
 * and a manager or team lead who reads their emergency contacts (#2110) sees
 * that one, and nothing else of the employee.
 */
export function EmployeePersonalDetailsPage({
	organizationId,
	employeeName,
	view,
	emergencyContacts = null,
}: {
	organizationId: string;
	/** The employee's display name; empty when none is on record. */
	employeeName: string;
	/** The personal details the viewer decides; null when they decide none. */
	view: PersonalDetailsView | null;
	/** The emergency contacts the viewer reads; null when they read none. */
	emergencyContacts?: EmergencyContactsView | null;
}) {
	const { t } = useTranslate();
	const title = view
		? t("settings.personalDetails.title", "Personal details")
		: t("settings.emergencyContacts.title", "Emergency contacts");
	// An External Contractor holds no health insurance: the card shows none.
	const description = !view
		? t(
				"settings.emergencyContacts.pageDescription",
				"Who to call if something happens to this employee at work.",
			)
		: view.healthInsurance
			? t(
					"settings.personalDetails.pageDescriptionWithHealthInsurance",
					"The bank account and health insurance on file for this employee. The employee is told about every change.",
				)
			: t(
					"settings.personalDetails.pageDescription",
					"The bank account on file for this employee. The employee is told about every change.",
				);
	return (
		<div className="page-frame">
			<div className="page-measure flex flex-col gap-6">
				<PageHeader title={employeeName.trim() || title} description={description} />
				{view ? (
					<PersonalDetailsCard key={`${organizationId}:${view.employeeId}`} view={view} />
				) : null}
				{emergencyContacts ? (
					<EmergencyContactsCard
						key={`${organizationId}:${emergencyContacts.employeeId}:emergency`}
						view={emergencyContacts}
					/>
				) : null}
			</div>
		</div>
	);
}
