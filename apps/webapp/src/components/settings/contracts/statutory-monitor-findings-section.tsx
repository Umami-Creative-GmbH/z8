"use client";

import { IconExternalLink, IconGauge, IconInfoCircle } from "@tabler/icons-react";
import { useTolgee, useTranslate } from "@tolgee/react";
import { statutoryWarningText } from "@/components/scheduling/statutory-warning-text";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import type { MaternityLimit } from "@/lib/statutory/maternity/monitor-limits";
import {
	type StatutoryReviewDomain,
	statutoryReviewPageDomains,
} from "@/lib/statutory/review-domains";
import { reviewItemsWith, type StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { Link } from "@/navigation";
import { useStatutoryReviewDomains } from "./statutory-review-inbox-query";
import { reviewDomainLabel } from "./statutory-review-labels";

type Translate = ReturnType<typeof useTranslate>["t"];
type LimitItem = StatutoryReviewItemWith<"scheduling_limit" | "maternity_limit">;

/** Org admins read the MuSchG detail (#2115, #2117), never Scheduling's neutral work restriction. */
function maternityLimitText(limit: MaternityLimit, t: Translate): string {
	switch (limit) {
		case "muschg_work_ban":
			return t(
				"settings.contracts.reviews.monitor.maternityWorkBan",
				"Work planned or recorded in a maternity protection work-ban period",
			);
		case "muschg_daily_hours":
			return t(
				"settings.contracts.reviews.monitor.maternityDailyHours",
				"Work past the daily hours of maternity protection",
			);
		case "muschg_14_day_hours":
			return t(
				"settings.contracts.reviews.monitor.maternity14DayHours",
				"Work past the hours of maternity protection in 14 consecutive days",
			);
		case "muschg_rest":
			return t(
				"settings.contracts.reviews.monitor.maternityRest",
				"Less than the uninterrupted rest of maternity protection",
			);
		case "muschg_night_work":
			return t(
				"settings.contracts.reviews.monitor.maternityNightWork",
				"Work between 22:00 and 06:00 in a maternity protection limits period",
			);
		case "muschg_monthly_average":
			return t(
				"settings.contracts.reviews.monitor.maternityMonthlyAverage",
				"Work in the month past the contractual weekly hours on monthly average",
			);
		case "muschg_weekly_hours_missing":
			return t(
				"settings.contracts.reviews.monitor.maternityWeeklyHoursMissing",
				"No contractual weekly hours in the effective terms: the monthly average of maternity protection cannot be checked",
			);
	}
}

function limitText({ detail }: LimitItem, t: Translate, locale: string): string {
	return detail.type === "maternity_limit"
		? maternityLimitText(detail.limit, t)
		: statutoryWarningText(detail.warning, t, locale);
}
/**
 * Statutory findings an org admin cannot acknowledge, only act on (#1994): Minijob tiers and the
 * rolling 12-month cap, short-term day and month limits, JArbSchG hard limits and apprentice
 * release conflicts, in the planning horizon. Each links to the employee.
 */
export function StatutoryMonitorFindingsSection({
	organizationId,
	domain,
	includeResolved = false,
	showWhenEmpty = false,
}: {
	readonly organizationId: string;
	/** Only this domain's findings; null for every domain. */
	readonly domain: StatutoryReviewDomain | null;
	/** The page's "Show resolved": these findings are never resolved, but the read is shared. */
	readonly includeResolved?: boolean;
	/** Show the card with an empty note instead of nothing. */
	readonly showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const domains = statutoryReviewPageDomains.filter((candidate) => !domain || candidate === domain);
	const queries = useStatutoryReviewDomains({ organizationId, domains, includeResolved });
	const items = queries.flatMap((query) =>
		reviewItemsWith(query.data?.items ?? [], "scheduling_limit", "maternity_limit"),
	);
	const unavailable = domains.filter((_, index) => queries[index]?.data?.unavailable);
	const errors = new Set(queries.flatMap((query) => (query.isError ? [query.error.message] : [])));
	const failed = unavailable.length > 0 || errors.size > 0;
	const pending = queries.some((query) => query.isPending);
	if (items.length === 0 && !failed && (pending || !showWhenEmpty)) return null;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconGauge className="size-5 text-primary" aria-hidden="true" />
					{t("settings.contracts.reviews.monitor.title", "Statutory limits to act on")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.reviews.monitor.description",
						"Limits approaching or exceeded in the last week and the next eight weeks that cannot be acknowledged: change the schedule or the contract instead. Shown until the figures are back within the limit.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-3">
				{[...errors].map((message) => (
					<p key={message} className="text-destructive text-sm" role="alert">
						{message}
					</p>
				))}
				{unavailable.map((failedDomain) => (
					<p key={failedDomain} className="text-destructive text-sm" role="alert">
						{t(
							"settings.contracts.reviews.monitor.domainUnavailable",
							"Could not load the findings for {area}. There may be limits to act on that are not shown here.",
							{ area: reviewDomainLabel(failedDomain, t) },
						)}
					</p>
				))}
				{items.length === 0 ? (
					failed ? null : (
						<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
							<IconInfoCircle className="size-4" aria-hidden="true" />
							{t(
								"settings.contracts.reviews.monitor.empty",
								"No statutory limits approaching or exceeded.",
							)}
						</div>
					)
				) : (
					<ul className="space-y-2">
						{items.map((item) => (
							<li key={item.id} className="space-y-1 rounded-lg border p-3 text-sm">
								<div className="flex flex-wrap items-center gap-2">
									<Badge variant={item.severity === "critical" ? "destructive" : "secondary"}>
										{item.severity === "critical"
											? t("settings.contracts.reviews.severity.critical", "Critical")
											: t("settings.contracts.reviews.severity.warning", "Warning")}
									</Badge>
									<Link
										href={`/settings/employees/${item.employeeId}#contract`}
										className="inline-flex items-center gap-1 font-medium hover:underline"
									>
										{item.employeeName}
										<IconExternalLink className="size-3.5" aria-hidden="true" />
									</Link>
									<Badge variant="outline">{reviewDomainLabel(item.reviewDomain, t)}</Badge>
									<span className="text-muted-foreground tabular-nums">
										{formatPlainDate(parsePlainDate(item.periodStart), locale, "dateMedium")}
									</span>
								</div>
								<p>{limitText(item, t, locale)}</p>

								<p className="text-muted-foreground text-xs">{item.legalReference}</p>
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}
