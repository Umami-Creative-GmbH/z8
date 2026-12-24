import { Suspense } from "react";
import { OrganizationMfaPolicyPanel } from "@/components/organization-mfa/settings";
import { actionData } from "@/components/settings/enterprise/action-data";
import { IdentitySetupWizard } from "@/components/settings/enterprise/identity-setup-wizard";
import { SocialOAuthManagement } from "@/components/settings/enterprise/social-oauth-management";
import { SSOProviderManagement } from "@/components/settings/enterprise/sso-provider-management";
import { SettingsPageSkeleton } from "@/components/settings/settings-skeletons";
import { SettingsTabbedPage } from "@/components/settings/settings-tabbed-page";
import { getOrganizationBaseUrl } from "@/lib/app-url";
import { requireOrgAdminSettingsAccess } from "@/lib/auth-helpers";
import { getTranslate } from "@/tolgee/server";
import {
	getEnterpriseIdentitySetupAction,
	listSocialOAuthConfigsAction,
	listSSOProvidersAction,
} from "../actions";

async function IdentitySettingsContent() {
	const [{ organizationId }, t, setup] = await Promise.all([
		requireOrgAdminSettingsAccess(),
		getTranslate(),
		actionData(getEnterpriseIdentitySetupAction()),
	]);

	const [providers, socialOAuthConfigs, callbackBaseUrl] = await Promise.all([
		actionData(listSSOProvidersAction()),
		actionData(listSocialOAuthConfigsAction()),
		getOrganizationBaseUrl(organizationId),
	]);
	return (
		<SettingsTabbedPage
			key={organizationId}
			width="standard"
			title={t("settings.navigation.identityAccess.title", "Identity & Access")}
			defaultTab="setup"
			tabs={[
				{
					value: "local-mfa",
					label: t("mfa.policy.tab", "Local MFA"),
					description: t(
						"mfa.policy.tabDescription",
						"Require verified local authentication with controlled enrollment deadlines",
					),
					panel: <OrganizationMfaPolicyPanel organizationId={organizationId} />,
				},
				{
					value: "setup",
					label: t("settings.enterprise.domains.guidedSetup.title", "Guided setup"),
					description: t(
						"settings.enterpriseIdentitySetup.description",
						"Guide SSO, SCIM provisioning, domain restrictions, invite policy, and default roles for this organization.",
					),
					panel: (
						<IdentitySetupWizard
							callbackBaseUrl={callbackBaseUrl}
							initialSetup={setup}
							organizationId={organizationId}
							ssoProviders={providers}
						/>
					),
				},
				{
					value: "sso",
					label: t("settings.enterprise.tab.sso", "SSO Providers"),
					description: t(
						"settings.navigation.identityAccess.ssoDescription",
						"Manage single sign-on providers for your organization",
					),
					panel: (
						<SSOProviderManagement initialProviders={providers} callbackBaseUrl={callbackBaseUrl} />
					),
				},
				{
					value: "social-oauth",
					label: t("settings.enterprise.tab.social-oauth", "Social Login"),
					description: t(
						"settings.navigation.identityAccess.socialDescription",
						"Configure the social login providers available to your organization",
					),
					panel: (
						<SocialOAuthManagement
							initialConfigs={socialOAuthConfigs}
							callbackBaseUrl={callbackBaseUrl}
						/>
					),
				},
			]}
		/>
	);
}
export default function EnterpriseIdentitySetupPage() {
	return (
		<Suspense
			fallback={
				<SettingsPageSkeleton
					width="standard"
					label={{
						labelKey: "settings.loading",
						labelDefault: "Loading settings",
					}}
				/>
			}
		>
			<IdentitySettingsContent />
		</Suspense>
	);
}
