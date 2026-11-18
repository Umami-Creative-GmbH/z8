import { type ReactNode, Suspense } from "react";
import { ApprovalEscalationManagement } from "@/components/settings/approval-escalation/approval-escalation-management";
import { DeputyDecisionsSetting } from "@/components/settings/approval-escalation/deputy-decisions-setting";
import { ApprovalPolicyManagement } from "@/components/settings/approval-policy/approval-policy-management";
import { ApprovalPoliciesLoading } from "@/components/settings/approval-settings/approval-settings-loading";
import { ApprovalSettingsReadFailure } from "@/components/settings/approval-settings/approval-settings-read-failure";
import {
	type ApprovalSettingsTab,
	ApprovalSettingsTabs,
} from "@/components/settings/approval-settings/approval-settings-tabs";
import { ApprovalTriageSettingsPanel } from "@/components/settings/approval-settings/triage-settings-panel";
import { EmployeeGroupManagement } from "@/components/settings/employee-group-management";
import { db } from "@/db";
import { loadApprovalSettings } from "@/lib/approvals/approval-settings";
import { getAbility, getCurrentSettingsRouteContext } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";

async function ApprovalPoliciesSettingsContent() {
	const context = await getCurrentSettingsRouteContext();
	const organizationId = context?.authContext.session.activeOrganizationId;
	if (!context || !organizationId) return redirectWithLocale("/settings");

	const sessionScope = {
		userId: context.authContext.user.id,
		sessionId: context.sessionId,
		organizationId,
	};
	const ability = await getAbility(sessionScope);
	const canConfigurePolicies = context.accessTier === "orgAdmin";
	const canManageEscalation = ability?.can("manage", "Approval") ?? false;
	if (!canConfigurePolicies && !canManageEscalation) {
		return redirectWithLocale("/settings");
	}

	const panels: Partial<Record<ApprovalSettingsTab, ReactNode>> = {};
	if (canConfigurePolicies) {
		panels.policies = <ApprovalPolicyManagement organizationId={organizationId} />;
		panels.groups = <EmployeeGroupManagement organizationId={organizationId} />;
		panels.triage = <ApprovalTriageSettingsPanel />;
	}
	if (canManageEscalation) {
		const settings = await loadApprovalSettings(db, organizationId).catch(() => null);
		panels.escalation = (
			<div className="space-y-4">
				<ApprovalEscalationManagement organizationId={organizationId} section="escalation" />
				{settings ? (
					<DeputyDecisionsSetting enabled={settings.deputyDecisionsEnabled} />
				) : (
					<ApprovalSettingsReadFailure />
				)}
			</div>
		);
		panels.attention = (
			<ApprovalEscalationManagement organizationId={organizationId} section="attention" />
		);
		panels.channels = (
			<ApprovalEscalationManagement organizationId={organizationId} section="channels" />
		);
		panels.history = (
			<ApprovalEscalationManagement organizationId={organizationId} section="history" />
		);
	}
	const readId = crypto.randomUUID();
	return (
		<ApprovalSettingsTabs
			key={JSON.stringify([organizationId, context.sessionId])}
			panels={panels}
			admission={{
				...sessionScope,
				employeeId: context.authContext.employee?.id ?? null,
				employeeRole: context.authContext.employee?.role ?? null,
			}}
			readId={readId}
		/>
	);
}

function ApprovalPoliciesSettingsLoading() {
	return <ApprovalPoliciesLoading />;
}

export default function ApprovalPoliciesSettingsPage() {
	return (
		<Suspense fallback={<ApprovalPoliciesSettingsLoading />}>
			<ApprovalPoliciesSettingsContent />
		</Suspense>
	);
}
