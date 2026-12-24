"use client";

import { useTranslate } from "@tolgee/react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useRouter } from "@/navigation";

function RegionLoading({ height }: { height: string }) {
	const { t } = useTranslate();
	return (
		<div role="status" aria-label={t("common.loading", "Loading...")}>
			<Skeleton className={`${height} w-full`} />
		</div>
	);
}

/** The page title, so the loaded page does not move it. */
export function HeadingLoading() {
	const { t } = useTranslate();
	return (
		<div className="space-y-2">
			<Skeleton aria-hidden="true" className="h-5 w-48" />
			<h1 className="text-2xl font-semibold tracking-tight">
				{t("timeTracking.title", "Time Tracking")}
			</h1>
		</div>
	);
}
export function ClockLoading() {
	return <RegionLoading height="h-50" />;
}
export function TimelineLoading() {
	return <RegionLoading height="h-64" />;
}
export function HistoryLoading() {
	return <RegionLoading height="h-80" />;
}
export function PeriodsLoading() {
	return <RegionLoading height="h-32" />;
}
/** The calendar beside the timeline and entries. */
export function AsideLoading() {
	return <Skeleton aria-hidden="true" className="h-96 w-full" />;
}
/** The driving details notice (#1127) is usually absent, so it reserves no space while loading. */
export function DrivingLoading() {
	return null;
}

export function SummaryLoading() {
	const { t } = useTranslate();
	return (
		<div
			role="status"
			aria-label={t("common.loading", "Loading...")}
			className="grid grid-cols-1 gap-5 rounded-xl border bg-card p-5 min-[380px]:grid-cols-2 @5xl/main:grid-cols-4"
		>
			{["week", "hours", "breaks", "balance"].map((key) => (
				<Skeleton key={key} className="h-32 w-full" />
			))}
		</div>
	);
}

export function RegionLoadError({ label }: { label: string }) {
	const { t } = useTranslate();
	const router = useRouter();
	return (
		<div
			role="alert"
			className="flex min-h-40 flex-col items-start justify-center gap-3 rounded-lg border p-6"
		>
			<p className="font-medium">{label}</p>
			<p className="text-sm text-muted-foreground">
				{t("common.error-occurred", "An error occurred")}
			</p>
			<Button variant="outline" onClick={() => router.refresh()}>
				{t("common.retry", "Retry")}
			</Button>
		</div>
	);
}
