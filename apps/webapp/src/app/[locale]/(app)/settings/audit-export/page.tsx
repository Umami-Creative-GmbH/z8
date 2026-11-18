import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Suspense } from "react";
import { AuditPackGeneratorCard } from "@/components/settings/audit-export/audit-pack-generator-card";
import {
	AuditConfiguration,
	AuditPackageRecords,
} from "@/components/settings/audit-export/audit-resources";
import { AuditWorkspace } from "@/components/settings/audit-export/audit-workspace";
import { AuditLogViewer } from "@/components/settings/audit-log-viewer";
import { SettingsPageSkeleton } from "@/components/settings/settings-skeletons";
import { db } from "@/db";
import { organization } from "@/db/auth-schema";
import { requireOrgAdminSettingsAccess } from "@/lib/auth-helpers";
import { getTranslate } from "@/tolgee/server";

export const metadata = {
	title: "Audit Settings",
	description: "Configure GoBD-compliant audit export hardening with cryptographic proofs",
};

async function AuditExportSettingsContent() {
	// Parallelize all initial fetches to avoid waterfalls
	const [t, orgAccess] = await Promise.all([getTranslate(), requireOrgAdminSettingsAccess()]);
	const { organizationId } = orgAccess;
	const ownedOrganization = await db.query.organization.findFirst({
		where: eq(organization.id, organizationId),
		columns: { timezone: true },
	});
	const organizationTimezone = ownedOrganization?.timezone ?? "UTC";

	return (
		<AuditWorkspace
			key={organizationId}
			userId={orgAccess.authContext.user.id}
			organizationId={organizationId}
			readId={randomUUID()}
			tabs={[
				{
					value: "activity",
					label: t("settings.navigation.audit.activity", "Activity"),
					description: t(
						"settings.auditLog.description",
						"View and search all actions performed in your organization",
					),
					panel: (
						<AuditLogViewer
							organizationId={organizationId}
							organizationTimezone={organizationTimezone}
						/>
					),
				},
				{
					value: "config",
					label: t("settings.auditExport.tabs.configuration", "Configuration"),
					description: t(
						"settings.auditExport.description",
						"GoBD-compliant export hardening with digital signatures and WORM retention",
					),
					panel: <AuditConfiguration organizationId={organizationId} section="config" />,
				},
				{
					value: "packages",
					label: t("settings.auditExport.tabs.packages", "Audit Packages"),
					description: t(
						"settings.navigation.audit.packagesDescription",
						"Generate and review signed audit packages",
					),
					panel: (
						<div className="space-y-6">
							<AuditPackGeneratorCard
								organizationId={organizationId}
								organizationTimezone={organizationTimezone}
							/>
							<AuditPackageRecords organizationId={organizationId} />
						</div>
					),
				},
				{
					value: "keys",
					label: t("settings.auditExport.tabs.keys", "Signing Keys"),
					description: t(
						"settings.navigation.audit.keysDescription",
						"Manage the signing keys used by audit exports",
					),
					panel: <AuditConfiguration organizationId={organizationId} section="keys" />,
				},
			]}
		/>
	);
}

function AuditExportSettingsLoading() {
	return (
		<SettingsPageSkeleton
			label={{
				labelKey: "common.loadingRegions.auditExportSettings",
				labelDefault: "Loading audit export settings",
			}}
		/>
	);
}

export default function AuditExportSettingsPage() {
	return (
		<Suspense fallback={<AuditExportSettingsLoading />}>
			<AuditExportSettingsContent />
		</Suspense>
	);
}
