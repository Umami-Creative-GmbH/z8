"use client";
import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { getApprovalTriageSettingsAction } from "@/app/[locale]/(app)/settings/approval-policies/triage-actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useGuardedApprovalRead } from "./approval-capability";
import { ApprovalCapabilityBoundary } from "./approval-capability-boundary";
import { useApprovalReadKey } from "./approval-task";
import { ApprovalTriageSettingsForm } from "./triage-settings-form";

export function ApprovalTriageSettingsPanel() {
	return (
		<ApprovalCapabilityBoundary capability="policies" scope="standalone">
			<ApprovalTriageSettingsRead />
		</ApprovalCapabilityBoundary>
	);
}

function ApprovalTriageSettingsRead() {
	const { t } = useTranslate();
	const readKey = useApprovalReadKey();
	const read = useGuardedApprovalRead();
	const query = useQuery({
		queryKey: ["approval-triage-settings", readKey],
		queryFn: () => read(getApprovalTriageSettingsAction),
	});
	return (
		<div className="max-w-4xl space-y-4">
			{query.isError ? (
				<Alert variant="destructive">
					<AlertDescription className="space-y-3">
						<p>
							{t(
								"settings.approvalTriage.loadError",
								"Unable to load approval triage settings. Previously loaded values are retained.",
							)}
						</p>
						<Button
							variant="outline"
							disabled={query.isFetching}
							onClick={() => void query.refetch()}
						>
							{t("common.retry", "Retry")}
						</Button>
					</AlertDescription>
				</Alert>
			) : null}
			{query.isLoading ? (
				<Skeleton className="h-64 w-full" />
			) : query.data ? (
				<fieldset disabled={query.isError}>
					<ApprovalTriageSettingsForm policy={query.data} />
				</fieldset>
			) : null}
		</div>
	);
}
