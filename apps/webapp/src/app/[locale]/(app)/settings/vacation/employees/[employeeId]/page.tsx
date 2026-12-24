import { Suspense } from "react";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { EmployeeAllowanceEditPageClient } from "./employee-allowance-edit-page-client";
import { resolveEmployeeVacationPageView } from "./page-access";
import { SevereDisabilityPageClient } from "./severe-disability-page-client";

async function GuardedEmployeeAllowanceContent({
	params,
}: {
	params: Promise<{ employeeId: string }>;
}) {
	// Org admins get the allowance editor; a non-admin holder of the severe disability
	// permission only its card (#2138); anyone else is redirected.
	const access = await resolveEmployeeVacationPageView();
	if (access.view === "severeDisabilityOnly") {
		return <SevereDisabilityPageClient params={params} />;
	}
	return <EmployeeAllowanceEditPageClient params={params} organizationId={access.organizationId} />;
}

export default function EmployeeAllowanceEditPage({
	params,
}: {
	params: Promise<{ employeeId: string }>;
}) {
	return (
		<Suspense fallback={<SettingsContentLoading width="standard" />}>
			<GuardedEmployeeAllowanceContent params={params} />
		</Suspense>
	);
}
