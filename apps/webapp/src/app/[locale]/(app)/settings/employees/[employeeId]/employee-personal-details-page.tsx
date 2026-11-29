"use client";

import { useTranslate } from "@tolgee/react";
import { PersonalDetailsCard } from "@/components/settings/personal-details/personal-details-card";
import { PageHeader } from "@/components/ui/page-header";
import type { PersonalDetailsView } from "@/lib/organization/personal-details/types";

/**
 * The employee page for a viewer whose only right to this employee is deciding
 * their personal details (#2071): a payroll access holder without settings access
 * to the employee record sees the personal details card and nothing else of it.
 */
export function EmployeePersonalDetailsPage({
	organizationId,
	employeeName,
	view,
}: {
	organizationId: string;
	/** The employee's display name; empty when none is on record. */
	employeeName: string;
	view: PersonalDetailsView;
}) {
	const { t } = useTranslate();
	const title = t("settings.personalDetails.title", "Personal details");
	// An External Contractor holds no health insurance: the card shows none.
	const description = view.healthInsurance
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
				<PersonalDetailsCard key={`${organizationId}:${view.employeeId}`} view={view} />
			</div>
		</div>
	);
}
