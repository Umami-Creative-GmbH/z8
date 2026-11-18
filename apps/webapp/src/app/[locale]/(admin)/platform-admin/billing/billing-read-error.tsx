"use client";

import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { type ReactNode, useTransition } from "react";
import {
	type PlatformReadIdentity,
	usePlatformReadStatus,
} from "@/components/platform-admin/use-platform-read-status";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";

export function BillingLoadingTitle() {
	const { t } = useTranslate();
	return (
		<h1 className="text-2xl font-semibold tracking-tight">
			{t("admin:admin.billing.title", "Billing Dashboard")}
		</h1>
	);
}

/** Retry the existing server route; never substitute failed billing reads with zero. */
export function BillingReadError() {
	const { t } = useTranslate();
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	return (
		<div
			role="status"
			className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5"
		>
			<p className="text-sm text-muted-foreground">
				{t("common:common.refreshDataFailed", "Could not refresh data. Please try again.")}
			</p>
			<Button
				type="button"
				variant="outline"
				disabled={pending}
				aria-busy={pending}
				onClick={() => startTransition(() => router.refresh())}
			>
				{pending ? t("common:common.loading", "Loading...") : t("common:common.retry", "Retry")}
			</Button>
		</div>
	);
}

export function BillingReadSnapshot({
	children,
	...identity
}: PlatformReadIdentity & { children: ReactNode }) {
	const status = usePlatformReadStatus(identity);
	if (status === "available") return children;
	if (status === "retired") return <BillingReadError />;
	return (
		<LoadingRegion
			label={{
				labelKey: "common.loadingRegions.platformBilling",
				labelDefault: "Loading platform billing",
			}}
		/>
	);
}
