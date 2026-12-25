import { Suspense } from "react";
import type { TimeTrackingPageSearchParams } from "./page-data";
import {
	AsideLoading,
	ClockLoading,
	HeadingLoading,
	HistoryLoading,
	SummaryLoading,
	TimelineLoading,
} from "./region-fallbacks";
import { TimeTrackingPageContent } from "./regions";

export const instant = true;

interface TimeTrackingPageProps {
	searchParams: Promise<TimeTrackingPageSearchParams>;
}

function TimeTrackingPageLoading() {
	return (
		<div data-testid="time-tracking-shell" className="page-wide flex flex-1 flex-col gap-6">
			<HeadingLoading />
			<ClockLoading />
			<SummaryLoading />
			<div className="grid min-w-0 gap-6 @5xl/main:grid-cols-[minmax(0,1fr)_19rem]">
				<div className="min-w-0 space-y-6">
					<TimelineLoading />
					<HistoryLoading />
				</div>
				<AsideLoading />
			</div>
		</div>
	);
}

export default function TimeTrackingPage(props: TimeTrackingPageProps) {
	return (
		<Suspense fallback={<TimeTrackingPageLoading />}>
			<TimeTrackingPageContent {...props} />
		</Suspense>
	);
}
