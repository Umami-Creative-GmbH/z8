import { eq } from "drizzle-orm";
import { Suspense } from "react";
import { actionData } from "@/components/settings/enterprise/action-data";
import { DomainsAndBrandingTabs } from "@/components/settings/enterprise/domains-branding-tabs";
import { SettingsPageSkeleton } from "@/components/settings/settings-skeletons";
import { db } from "@/db";
import { organization } from "@/db/auth-schema";
import { getOrganizationPlatformOrigins } from "@/lib/auth-domain-config";
import { requireOrgAdminSettingsAccess } from "@/lib/auth-helpers";
import { getPlatformRootDomain } from "@/lib/domain/platform-domain";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { getBrandingAction, getPlatformAuthConfigAction, listDomainsAction } from "../actions";

async function DomainSettingsContent({
	searchParams,
}: {
	searchParams: Promise<{ tab?: string }>;
}) {
	const { organizationId } = await requireOrgAdminSettingsAccess();

	const { tab } = await searchParams;
	if (tab === "sso" || tab === "social-oauth")
		return redirectWithLocale(`/settings/enterprise/identity-setup?tab=${tab}`);
	const [domains, branding, platformAuth, organizationRecord] = await Promise.all([
		actionData(listDomainsAction()),
		actionData(getBrandingAction()),
		actionData(getPlatformAuthConfigAction()),

		db.query.organization.findFirst({
			where: eq(organization.id, organizationId),
			columns: { id: true, slug: true },
		}),
	]);
	const [canonicalDefaultUrl] = getOrganizationPlatformOrigins({
		id: organizationId,
		slug: organizationRecord?.slug ?? organizationId,
	});

	return (
		<DomainsAndBrandingTabs
			initialDomains={domains}
			initialBranding={branding}
			initialPlatformAuth={platformAuth}
			organizationId={organizationId}
			defaultUrls={{ canonical: canonicalDefaultUrl }}
			platformDomain={getPlatformRootDomain()}
		/>
	);
}

export default function CustomDomainsPage(props: { searchParams: Promise<{ tab?: string }> }) {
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
			<DomainSettingsContent {...props} />
		</Suspense>
	);
}
