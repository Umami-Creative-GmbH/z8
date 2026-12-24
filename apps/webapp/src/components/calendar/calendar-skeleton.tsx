import { Skeleton } from "@/components/ui/skeleton";

/** The calendar's own layout: whose calendar, the calendar, and the balance and filters beside it. */
export function CalendarSkeleton() {
	return (
		<div aria-hidden="true" className="flex flex-1 flex-col gap-4">
			<Skeleton className="h-6 w-80 max-w-full" />
			<div className="grid flex-1 grid-cols-1 gap-4 @4xl/main:grid-cols-[minmax(0,1fr)_15rem]">
				<Skeleton className="min-h-[36rem] w-full" />
				<Skeleton className="h-80 w-full" />
			</div>
		</div>
	);
}
