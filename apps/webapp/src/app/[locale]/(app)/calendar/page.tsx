import { Suspense } from "react";
import { CalendarPageHeader } from "@/components/calendar/calendar-page-header";
import { CalendarSkeleton } from "@/components/calendar/calendar-skeleton";
import { CalendarView } from "@/components/calendar/calendar-view";
import { NoEmployeeError } from "@/components/errors/no-employee-error";
import { getAuthContext } from "@/lib/auth-helpers";
import { resolveAuthorizedCalendarEmployeeContext } from "@/lib/calendar/calendar-employee-context";
import { resolveCalendarInitialDate } from "@/lib/calendar/initial-date";
import { getTranslate } from "@/tolgee/server";

async function CalendarNoEmployee() {
	const t = await getTranslate();
	return <NoEmployeeError feature={t("calendar.featureName", "view the calendar")} />;
}

export async function CalendarPageContent({
	selectedEmployeeId,
	requestedDate,
}: {
	selectedEmployeeId?: string;
	requestedDate?: string;
} = {}) {
	const authContext = await getAuthContext();

	if (!authContext?.employee) {
		return <CalendarNoEmployee />;
	}
	const calendarEmployeeContext = await resolveAuthorizedCalendarEmployeeContext({
		userId: authContext.user.id,
		isPlatformAdmin: authContext.user.role === "admin",
		organizationId: authContext.employee.organizationId,
		currentEmployeeId: authContext.employee.id,
		requestedEmployeeId: selectedEmployeeId,
	});

	if (!calendarEmployeeContext) {
		return <CalendarNoEmployee />;
	}

	return (
		<CalendarView
			organizationId={authContext.employee.organizationId}
			currentEmployeeId={authContext.employee.id}
			initialSelectedEmployeeId={calendarEmployeeContext.employeeId}
			initialEmployeeName={calendarEmployeeContext.employeeName}
			initialDateKey={resolveCalendarInitialDate(
				requestedDate,
				calendarEmployeeContext.initialDateKey,
			)}
			initialTimezone={calendarEmployeeContext.timezone}
		/>
	);
}

function CalendarPageLoading() {
	return (
		<div className="flex flex-1 flex-col">
			<CalendarSkeleton />
		</div>
	);
}

export default function CalendarPage() {
	return (
		<div className="page-canvas flex min-h-0 flex-1 flex-col gap-4">
			<CalendarPageHeader />
			<Suspense fallback={<CalendarPageLoading />}>
				<CalendarPageContent />
			</Suspense>
		</div>
	);
}
