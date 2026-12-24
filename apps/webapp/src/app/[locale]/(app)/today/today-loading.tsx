import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { TodayTitle } from "./today-title";

const TODAY_SUMMARY_LOADING_KEYS = [
	"critical",
	"approvals",
	"attendance",
	"payroll",
	"coverage",
	"overtime",
] as const;

const TODAY_ACTION_LOADING_KEYS = ["needs-action", "approval-inbox"] as const;

const TODAY_SUPPORTING_LOADING_KEYS = [
	"attendance",
	"absences",
	"coverage",
	"overtime",
	"payroll",
] as const;

export function TodayPageLoading() {
	return (
		<LoadingRegion
			label={{
				labelKey: "common.loadingRegions.todaySManagerBriefing",
				labelDefault: "Loading today's manager briefing",
			}}
			className="page-wide flex flex-1 flex-col gap-6"
			role="status"
		>
			<div className="space-y-2">
				<Skeleton aria-hidden="true" className="h-5 w-36" />
				<TodayTitle />
				<Skeleton aria-hidden="true" className="h-10 w-full max-w-2xl" />
			</div>

			<section className="grid items-start gap-4 @4xl/main:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
				{TODAY_ACTION_LOADING_KEYS.map((key) => (
					<Skeleton aria-hidden="true" className="h-72 w-full" key={key} />
				))}
			</section>

			<section className="grid overflow-hidden rounded-xl border bg-card @xl/main:grid-cols-2 @4xl/main:grid-cols-6">
				{TODAY_SUMMARY_LOADING_KEYS.map((key) => (
					<div className="p-4" key={key}>
						<Skeleton aria-hidden="true" className="h-24 w-full" />
					</div>
				))}
			</section>

			<section className="grid gap-4 @2xl/main:grid-cols-2 @4xl/main:grid-cols-3">
				{TODAY_SUPPORTING_LOADING_KEYS.map((key) => (
					<Skeleton aria-hidden="true" className="h-52 w-full" key={key} />
				))}
			</section>
		</LoadingRegion>
	);
}
