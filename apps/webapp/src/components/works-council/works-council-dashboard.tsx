import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	formatInstant,
	formatPlainDate,
	localeDefaultTimeFormat,
} from "@/lib/datetime/temporal-format";
import { isValidTimeZone } from "@/lib/timezone/validation";
import type { PositionCaptureReview } from "@/lib/works-council/position-capture-review";
import type { SuppressedValue } from "@/lib/works-council/privacy";
import type { WorksCouncilPortalModel } from "@/lib/works-council/review-data";
import type { VehicleUseReview } from "@/lib/works-council/vehicle-use-review";
import { getTranslate } from "@/tolgee/server";
import { PositionCaptureReviewSection } from "./position-capture-review-section";
import { VehicleUseReviewSection } from "./vehicle-use-review-section";

function resolveDisplayTimezone(timezone?: string): string {
	return timezone && isValidTimeZone(timezone) ? timezone : "UTC";
}

function formatTimestamp(timestamp: string, locale: string, timezone: string) {
	try {
		return formatInstant(
			parseInstant(timestamp),
			{
				locale,
				timezone: resolveDisplayTimezone(timezone),
				timeFormat: localeDefaultTimeFormat(locale),
			},
			"dateTimeMedium",
		);
	} catch {
		return timestamp;
	}
}

function formatDateRange(range: { start: string; end: string }, locale: string) {
	try {
		const start = formatPlainDate(
			parseInstant(range.start).toZonedDateTimeISO("UTC").toPlainDate(),
			locale,
			"dateMedium",
		);
		const end = formatPlainDate(
			parseInstant(range.end).toZonedDateTimeISO("UTC").toPlainDate(),
			locale,
			"dateMedium",
		);
		return `${start} - ${end}`;
	} catch {
		return `${range.start} - ${range.end}`;
	}
}

function formatDateInput(value: string) {
	try {
		return parseInstant(value).toZonedDateTimeISO("UTC").toPlainDate().toString();
	} catch {
		return "";
	}
}

function buildExportHref(range: { start: string; end: string }) {
	const params = new URLSearchParams({
		from: formatDateInput(range.start),
		to: formatDateInput(range.end),
	});
	return `/works-council/export?${params.toString()}`;
}

function formatIdentityLabel(
	entry: { employeeName: string | null; identityState: string },
	t: Awaited<ReturnType<typeof getTranslate>>,
) {
	if (entry.employeeName) return entry.employeeName;
	if (entry.identityState === "insufficient_data")
		return t("common.worksCouncil.insufficientData", "Insufficient data");
	return t("common.worksCouncil.identityHidden", "Identity hidden");
}

function MetricCard({
	label,
	value,
	t,
}: {
	label: string;
	value: SuppressedValue<number>;
	t: Awaited<ReturnType<typeof getTranslate>>;
}) {
	return (
		<section
			aria-label={label}
			className="rounded-lg border bg-card p-4 text-card-foreground shadow-sm"
		>
			<p className="text-sm font-medium text-muted-foreground">{label}</p>
			{value.state === "available" ? (
				<p className="mt-2 font-semibold text-2xl tabular-nums tracking-tight">{value.value}</p>
			) : (
				<p className="mt-2 font-medium text-muted-foreground text-sm">
					{t("common.worksCouncil.insufficientData", "Insufficient data")}
				</p>
			)}
		</section>
	);
}

export async function WorksCouncilDashboard({
	model,
	locale: providedLocale,
	timezone = "UTC",
	positionCapture,
	vehicleUse,
}: {
	model: WorksCouncilPortalModel;
	locale?: string;
	timezone?: string;
	/** The read-only position capture section (#834). */
	positionCapture?: { review: PositionCaptureReview; locale: string };
	/** The read-only vehicle use section (#1130). */
	vehicleUse?: { review: VehicleUseReview };
}) {
	const t = await getTranslate();
	const locale = providedLocale ?? positionCapture?.locale ?? "en";
	const displayTimezone = resolveDisplayTimezone(timezone);
	if (model.state === "disabled") {
		return (
			<section className="page-standard space-y-2" aria-labelledby="works-council-title">
				<h1 id="works-council-title" className="text-balance text-2xl font-semibold tracking-tight">
					{t("common.worksCouncil.title", "Works Council")}
				</h1>
				<p className="text-muted-foreground">
					{t(
						"common.worksCouncil.disabledDescription",
						"Works Council Mode is not enabled for this organization.",
					)}
				</p>
			</section>
		);
	}

	const fromValue = formatDateInput(model.dateRange.start);
	const toValue = formatDateInput(model.dateRange.end);

	return (
		<section className="page-standard space-y-6" aria-labelledby="works-council-title">
			<div className="flex flex-col gap-4 @xl/main:flex-row @xl/main:items-start @xl/main:justify-between">
				<div className="space-y-1">
					<h1
						id="works-council-title"
						className="text-balance text-2xl font-semibold tracking-tight"
					>
						{t("common.worksCouncil.title", "Works Council")}
					</h1>
					<p className="text-muted-foreground">
						{t(
							"common.worksCouncil.description",
							"Privacy-filtered workforce review for the selected period.",
						)}
					</p>
					<p className="font-medium text-sm">{formatDateRange(model.dateRange, locale)}</p>
				</div>
				{model.exportEnabled && (
					<form method="post" action={buildExportHref(model.dateRange)}>
						<button
							type="submit"
							className="inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground text-sm shadow-xs hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							{t("common.worksCouncil.exportReviewPack", "Export review pack")}
						</button>
					</form>
				)}
			</div>

			<form method="get" className="rounded-lg border bg-card p-4 text-card-foreground shadow-sm">
				<div className="grid gap-4 @xl/main:grid-cols-[repeat(2,minmax(0,14rem))_auto] @xl/main:items-end @xl/main:justify-start">
					<div className="space-y-2">
						<label className="font-medium text-sm" htmlFor="works-council-from">
							{t("common.worksCouncil.from", "From")}
						</label>
						<input
							id="works-council-from"
							name="from"
							type="date"
							aria-label={t("common.worksCouncil.from", "From")}
							autoComplete="off"
							defaultValue={fromValue}
							className="flex h-10 w-full rounded-md border border-input px-3 py-2 text-sm text-foreground"
						/>
					</div>
					<div className="space-y-2">
						<label className="font-medium text-sm" htmlFor="works-council-to">
							{t("common.worksCouncil.to", "To")}
						</label>
						<input
							id="works-council-to"
							name="to"
							type="date"
							aria-label={t("common.worksCouncil.to", "To")}
							autoComplete="off"
							defaultValue={toValue}
							className="flex h-10 w-full rounded-md border border-input px-3 py-2 text-sm text-foreground"
						/>
					</div>
					<button
						type="submit"
						className="inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 py-2 font-medium text-sm shadow-xs hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						{t("common.worksCouncil.updateRange", "Update Range")}
					</button>
				</div>
			</form>

			<div className="grid gap-4 @2xl/main:grid-cols-3">
				<MetricCard
					t={t}
					label={t("common.worksCouncil.policyChanges", "Policy changes")}
					value={model.dashboard.policyChangeCount}
				/>
				<MetricCard
					t={t}
					label={t("common.worksCouncil.scheduleChanges", "Schedule changes")}
					value={model.dashboard.scheduleChangeCount}
				/>
				<MetricCard
					t={t}
					label={t("common.worksCouncil.complianceFindings", "Compliance findings")}
					value={model.dashboard.complianceFindingCount}
				/>
			</div>

			<Card layout="split">
				<CardHeader>
					<CardTitle as="h2">
						{t("common.worksCouncil.changeReviewLog", "Change review log")}
					</CardTitle>
					<CardDescription>
						{t(
							"common.worksCouncil.changeLogDescription",
							"Workforce-impacting changes scoped to this organization and period.",
						)}
					</CardDescription>
				</CardHeader>
				<CardContent>
					{model.changeLog.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							{t("common.worksCouncil.changeLogEmpty", "No changes found for this period.")}
						</p>
					) : (
						<ul className="divide-y rounded-md border">
							{model.changeLog.map((entry) => (
								<li key={entry.id} className="px-4 py-3">
									<p className="break-words font-medium">{entry.summary}</p>
									<p className="text-sm text-muted-foreground">
										{entry.actorLabel} - {formatTimestamp(entry.timestamp, locale, displayTimezone)}
									</p>
								</li>
							))}
						</ul>
					)}
				</CardContent>
			</Card>

			<Card layout="split">
				<CardHeader>
					<CardTitle as="h2">
						{t("common.worksCouncil.scheduleReview", "Schedule review")}
					</CardTitle>
					<CardDescription>
						{t(
							"common.worksCouncil.scheduleDescription",
							"Privacy-filtered schedule entries for the selected period.",
						)}
					</CardDescription>
				</CardHeader>
				<CardContent>
					{model.scheduleReview.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							{t("common.worksCouncil.scheduleEmpty", "No schedule entries found for this period.")}
						</p>
					) : (
						<ul className="divide-y rounded-md border">
							{model.scheduleReview.map((entry) => (
								<li key={entry.id} className="px-4 py-3">
									<p className="break-words font-medium">
										{entry.teamName ?? t("common.worksCouncil.unassignedTeam", "Unassigned team")}
									</p>
									<p className="text-sm text-muted-foreground">
										{t("common.worksCouncil.scheduleEntry", "{identity} - {start} to {end}", {
											identity: formatIdentityLabel(entry, t),
											start: formatTimestamp(entry.startsAt, locale, displayTimezone),
											end: formatTimestamp(entry.endsAt, locale, displayTimezone),
										})}
									</p>
								</li>
							))}
						</ul>
					)}
				</CardContent>
			</Card>

			{positionCapture && (
				<PositionCaptureReviewSection
					review={positionCapture.review}
					locale={positionCapture.locale}
					t={t}
				/>
			)}

			{vehicleUse && <VehicleUseReviewSection review={vehicleUse.review} t={t} />}
		</section>
	);
}
