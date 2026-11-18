"use client";

import { useTranslate } from "@tolgee/react";
import { Skeleton } from "@/components/ui/skeleton";

export function ApprovalPoliciesLoading() {
	const { t } = useTranslate();
	return (
		<div className="min-w-0 space-y-4 p-4 md:p-6">
			<h1 className="text-2xl font-semibold tracking-tight">
				{t("settings.approvalPolicies.title", "Approval Policies")}
			</h1>
			<p role="status" className="text-sm text-muted-foreground">
				{t("settings.approvalPolicies.checking", "Checking approval settings access…")}
			</p>
			<Skeleton className="h-64 w-full" />
		</div>
	);
}
