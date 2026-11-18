import { Suspense } from "react";
import { ApprovalPoliciesLoading } from "@/components/settings/approval-settings/approval-settings-loading";
import { getAbility, getAuthContext } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";

async function ApprovalEscalationSettingsContent() {
	const authContext = await getAuthContext();
	const organizationId = authContext?.session.activeOrganizationId;

	if (!organizationId) {
		return redirectWithLocale("/settings");
	}

	const ability = await getAbility();

	if (!ability || ability.cannot("manage", "Approval")) {
		return redirectWithLocale("/settings");
	}

	return redirectWithLocale("/settings/approval-policies?tab=escalation");
}

function ApprovalEscalationSettingsLoading() {
	return <ApprovalPoliciesLoading />;
}

export default function ApprovalEscalationSettingsPage() {
	return (
		<Suspense fallback={<ApprovalEscalationSettingsLoading />}>
			<ApprovalEscalationSettingsContent />
		</Suspense>
	);
}
