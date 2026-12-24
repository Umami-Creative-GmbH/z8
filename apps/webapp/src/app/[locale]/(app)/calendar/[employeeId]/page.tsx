import { Suspense } from "react";
import { CalendarPageHeader } from "@/components/calendar/calendar-page-header";
import { CalendarSkeleton } from "@/components/calendar/calendar-skeleton";
import { LocalizedLoadingLabel } from "@/components/shells/localized-loading-label";
import { CalendarPageContent } from "../page";

function CalendarPageLoading() {
	return (
		<div
			className="flex flex-1 flex-col"
			data-testid="calendar-page-loading"
			role="status"
			aria-busy="true"
		>
			<LocalizedLoadingLabel
				translationKey="common:loading.calendar"
				fallback="Loading calendar"
			/>
			<CalendarSkeleton />
		</div>
	);
}

type CalendarEmployeePageProps = {
	params: Promise<{ employeeId: string }>;
	searchParams: Promise<{ date?: string }>;
};

export default function CalendarEmployeePage(props: CalendarEmployeePageProps) {
	return (
		<div className="page-canvas flex min-h-0 flex-1 flex-col gap-4">
			<CalendarPageHeader />
			<Suspense fallback={<CalendarPageLoading />}>
				<CalendarEmployeeContent {...props} />
			</Suspense>
		</div>
	);
}

async function CalendarEmployeeContent({
	params,
	searchParams,
}: CalendarEmployeePageProps) {
	const [{ employeeId }, { date }] = await Promise.all([params, searchParams]);

	return (
		<CalendarPageContent requestedDate={date} selectedEmployeeId={employeeId} />
	);
}
