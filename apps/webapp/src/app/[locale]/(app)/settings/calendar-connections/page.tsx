import { Suspense } from "react";
import { CalendarConnectionsPanel } from "@/components/settings/calendar-connections/calendar-connections-panel";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth-helpers";
import { parseConnectionResult } from "@/lib/calendar-sync/connection-result";
import { getTranslate } from "@/tolgee/server";
import { getOwnCalendarConnectionsAction } from "./actions";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function CalendarConnectionsPageContent({ searchParams }: { searchParams: SearchParams }) {
	await requireUser();
	const [t, result, params] = await Promise.all([
		getTranslate(),
		getOwnCalendarConnectionsAction(),
		searchParams,
	]);

	return (
		<div className="page-standard min-w-0 space-y-6">
			<PageHeader
				title={t("settings.calendarConnections.title", "Calendar connections")}
				description={t(
					"settings.calendarConnections.description",
					"Show your absences in your own calendar",
				)}
			/>
			{result.success ? (
				<CalendarConnectionsPanel data={result.data} result={parseConnectionResult(params)} />
			) : result.refusal === "employee_profile_required" ? (
				<p className="max-w-xl rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
					{t(
						"settings.calendarConnections.unavailable",
						"You can connect a calendar once you have an employee profile in this organization.",
					)}
				</p>
			) : (
				<div className="max-w-xl">
					<SettingsLoadError
						message={t(
							"settings.calendarConnections.loadFailed",
							"Your calendar connections could not be loaded.",
						)}
					/>
				</div>
			)}
		</div>
	);
}

function CalendarConnectionsPageLoading() {
	return (
		<div className="page-standard min-w-0 space-y-6">
			<div className="space-y-2">
				<Skeleton className="h-8 w-56" />
				<Skeleton className="h-5 w-full max-w-xl" />
			</div>
			<Skeleton className="h-56 w-full" />
			<Skeleton className="h-40 w-full" />
		</div>
	);
}

export default function CalendarConnectionsPage({ searchParams }: { searchParams: SearchParams }) {
	return (
		<Suspense fallback={<CalendarConnectionsPageLoading />}>
			<CalendarConnectionsPageContent searchParams={searchParams} />
		</Suspense>
	);
}
