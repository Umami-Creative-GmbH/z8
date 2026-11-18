"use client";
import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { use } from "react";
import {
	getAuditConfigAction,
	getAuditPackagesAction,
} from "@/app/[locale]/(app)/settings/audit-export/actions";
import { useViewRefresh } from "@/components/providers/view-refresh-provider";
import { Button } from "@/components/ui/button";
import { assertAuditReadCurrent, readAuditData } from "./audit-access";
import { AuditConfigForm } from "./audit-config-form";
import { AuditPackagesTable } from "./audit-packages-table";
import { AuditScope } from "./audit-scope";
import { KeyManagement } from "./key-management";

export function AuditConfiguration({
	organizationId,
	section,
}: {
	organizationId: string;
	section: "config" | "keys";
}) {
	const { t } = useTranslate();
	const scope = use(AuditScope);
	const query = useQuery({
		queryKey: ["audit-config", organizationId, scope?.userId, scope?.dataId ?? scope?.readId],
		enabled: scope?.active ?? true,
		queryFn: async ({ signal }) => {
			assertAuditReadCurrent(scope?.readAccess, signal);
			const result = await getAuditConfigAction();
			assertAuditReadCurrent(scope?.readAccess, signal);
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
		retry: false,
	});
	useViewRefresh(async () => {
		await query.refetch();
	});
	return (
		<div className="space-y-4">
			{query.isError && (
				<div role="alert" className="space-y-3 rounded-lg border p-4">
					<p>
						{t(
							"settings.auditExport.config.readFailed",
							"Configuration could not be loaded. Previously loaded data is retained.",
						)}
					</p>
					<Button variant="outline" onClick={() => void query.refetch()}>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			)}
			{query.isPending ? (
				<p role="status">{t("common.loading", "Loading…")}</p>
			) : (
				query.data !== undefined &&
				(section === "config" ? (
					<AuditConfigForm initialConfig={query.data} />
				) : query.data?.signingKeyFingerprint ? (
					<KeyManagement
						organizationId={organizationId}
						activeKeyFingerprint={query.data.signingKeyFingerprint}
						activeKeyVersion={query.data.signingKeyVersion}
					/>
				) : (
					<p className="rounded-lg border p-4 text-sm">
						{t(
							"settings.auditExport.keys.unavailable",
							"No active signing key is available. Check audit export configuration before generating signed packages.",
						)}
					</p>
				))
			)}
		</div>
	);
}

export function AuditPackageRecords({ organizationId }: { organizationId: string }) {
	const { t } = useTranslate();
	const scope = use(AuditScope);
	const query = useQuery({
		queryKey: ["audit-packages", organizationId, scope?.userId, scope?.dataId ?? scope?.readId],
		enabled: scope?.active ?? true,
		queryFn: async (context) =>
			(await readAuditData(scope?.readAccess, context, () => getAuditPackagesAction({}))).data,
		retry: false,
	});
	useViewRefresh(async () => {
		await query.refetch();
	});
	return (
		<div className="space-y-4">
			{query.isError && (
				<div role="alert" className="space-y-3 rounded-lg border p-4">
					<p>
						{t(
							"settings.auditExport.packages.readFailed",
							"Packages could not be loaded. Previously loaded records are retained.",
						)}
					</p>
					<Button variant="outline" onClick={() => void query.refetch()}>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			)}
			{query.isPending ? (
				<p role="status">{t("common.loading", "Loading…")}</p>
			) : (
				query.data && <AuditPackagesTable packages={query.data} />
			)}
		</div>
	);
}
