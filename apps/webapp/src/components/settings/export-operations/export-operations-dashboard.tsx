import type { ReactNode } from "react";
import { ExportOperationsDateTime } from "@/components/settings/export-operations/export-operations-date-time";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import type {
	ExportOperationsActivityItem,
	ExportOperationsAlert,
	ExportOperationsCockpitData,
	ExportOperationsUpcomingRun,
} from "@/lib/export-operations/get-export-operations-cockpit";
import { Link } from "@/navigation";

type TranslateFn = (
	key: string,
	defaultValue?: string,
	params?: Record<string, string | number>,
) => string;

interface ExportOperationsDashboardProps {
	t: TranslateFn;
	data: ExportOperationsCockpitData;
}

export function ExportOperationsDashboard({ t, data }: ExportOperationsDashboardProps) {
	return (
		<div className="space-y-6">
			{data.errors.summary ? (
				<Alert>
					<AlertTitle>{t("settings.exportOperations.partialData", "Partial data")}</AlertTitle>
					<AlertDescription>{data.errors.summary}</AlertDescription>
				</Alert>
			) : null}

			<dl className="grid gap-px overflow-hidden rounded-lg border bg-border @xl/main:grid-cols-2 @5xl/main:grid-cols-4">
				<SummaryCard
					title={t("settings.exportOperations.summary.activeSchedules", "Active schedules")}
					value={String(data.summary.activeSchedules)}
					description={t(
						"settings.exportOperations.summary.activeSchedulesDescription",
						"Enabled recurring export schedules.",
					)}
				/>
				<SummaryCard
					title={t("settings.exportOperations.summary.failedRuns", "Failed runs (7 days)")}
					value={String(data.summary.failedRunsLast7Days)}
					description={t(
						"settings.exportOperations.summary.failedRunsDescription",
						"Failed payroll, audit, and scheduled runs in the last week.",
					)}
				/>
				<SummaryCard
					title={t("settings.exportOperations.summary.lastPayrollExport", "Last payroll export")}
					value={
						<ExportOperationsDateTime
							value={data.summary.lastPayrollExportAt}
							emptyLabel={t("settings.exportOperations.summary.none", "Never")}
						/>
					}
					description={t(
						"settings.exportOperations.summary.lastPayrollExportDescription",
						"Most recent payroll export completion.",
					)}
				/>
				<SummaryCard
					title={t("settings.exportOperations.summary.lastAuditPack", "Last audit pack")}
					value={
						<ExportOperationsDateTime
							value={data.summary.lastAuditPackageAt}
							emptyLabel={t("settings.exportOperations.summary.none", "Never")}
						/>
					}
					description={t(
						"settings.exportOperations.summary.lastAuditPackDescription",
						"Most recent audit package generation.",
					)}
				/>
			</dl>

			<div className="grid gap-6 @5xl/main:grid-cols-2">
				<AlertsCard t={t} alerts={data.alerts} error={data.errors.alerts} />
				<UpcomingRunsCard t={t} runs={data.upcomingRuns} error={data.errors.upcomingRuns} />
			</div>

			<RecentActivityCard t={t} items={data.recentActivity} error={data.errors.recentActivity} />
		</div>
	);
}

function SummaryCard({
	title,
	value,
	description,
}: {
	title: string;
	value: ReactNode;
	description: string;
}) {
	// One shared summary surface rather than a card around every number.
	return (
		<div className="min-w-0 space-y-1 bg-card p-4">
			<dt className="font-medium text-sm">{title}</dt>
			<dd className="text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
			<dd className="text-muted-foreground text-xs">{description}</dd>
		</div>
	);
}

function AlertsCard({
	t,
	alerts,
	error,
}: {
	t: TranslateFn;
	alerts: ExportOperationsAlert[];
	error: string | null;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2 className="text-base font-semibold">
						{t("settings.exportOperations.alerts.title", "Alerts")}
					</h2>
				</CardTitle>
				<CardDescription>
					{t(
						"settings.exportOperations.alerts.description",
						"Export issues that may need administrator attention.",
					)}
				</CardDescription>
				{error ? <p className="text-muted-foreground text-sm">{error}</p> : null}
			</CardHeader>
			<CardContent>
				{alerts.length === 0 ? (
					error ? null : (
						<p className="text-muted-foreground text-sm">
							{t("settings.exportOperations.alerts.empty", "No alerts right now")}
						</p>
					)
				) : (
					<div className="space-y-3">
						{alerts.map((alert) => (
							<Alert key={alert.id}>
								<AlertTitle className="flex items-center justify-between gap-3">
									<span className="min-w-0 break-words">{alert.title}</span>
									<Badge variant={alert.severity === "error" ? "destructive" : "outline"}>
										{getSeverityLabel(alert.severity, t)}
									</Badge>
								</AlertTitle>
								<AlertDescription>
									<div className="space-y-2">
										<p className="break-words">{alert.description}</p>
										<p className="text-muted-foreground text-xs">
											<ExportOperationsDateTime value={alert.occurredAt} />
										</p>
										<Link className={settingsLinkClassName} href={alert.href}>
											{getSettingsLinkLabel(alert.href, t)}
										</Link>
									</div>
								</AlertDescription>
							</Alert>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

function UpcomingRunsCard({
	t,
	runs,
	error,
}: {
	t: TranslateFn;
	runs: ExportOperationsUpcomingRun[];
	error: string | null;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2 className="text-base font-semibold">
						{t("settings.exportOperations.upcomingRuns.title", "Upcoming runs")}
					</h2>
				</CardTitle>
				<CardDescription>
					{t(
						"settings.exportOperations.upcomingRuns.description",
						"The next scheduled exports queued for this organization.",
					)}
				</CardDescription>
				{error ? <p className="text-muted-foreground text-sm">{error}</p> : null}
			</CardHeader>
			<CardContent>
				{error ? null : runs.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						{t("settings.exportOperations.upcomingRuns.empty", "No upcoming runs")}
					</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>{t("settings.exportOperations.upcomingRuns.name", "Name")}</TableHead>
								<TableHead>
									{t("settings.exportOperations.upcomingRuns.when", "Scheduled for")}
								</TableHead>
								<TableHead>
									{t("settings.exportOperations.upcomingRuns.link", "Settings")}
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{runs.map((run) => (
								<TableRow key={run.id}>
									<TableCell className="min-w-40 whitespace-normal break-words">
										{run.name}
									</TableCell>
									<TableCell>
										<ExportOperationsDateTime value={run.scheduledFor} />
									</TableCell>
									<TableCell className="whitespace-normal">
										<Link className={settingsLinkClassName} href={run.href}>
											{getSettingsLinkLabel(run.href, t)}
										</Link>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}

function RecentActivityCard({
	t,
	items,
	error,
}: {
	t: TranslateFn;
	items: ExportOperationsActivityItem[];
	error: string | null;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2 className="text-base font-semibold">
						{t("settings.exportOperations.recentActivity.title", "Recent activity")}
					</h2>
				</CardTitle>
				<CardDescription>
					{t(
						"settings.exportOperations.recentActivity.description",
						"Latest payroll, audit, and scheduled export events.",
					)}
				</CardDescription>
				{error ? <p className="text-muted-foreground text-sm">{error}</p> : null}
			</CardHeader>
			<CardContent>
				{items.length === 0 ? (
					error ? null : (
						<p className="text-muted-foreground text-sm">
							{t("settings.exportOperations.recentActivity.empty", "No recent export activity")}
						</p>
					)
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>
									{t("settings.exportOperations.recentActivity.export", "Export")}
								</TableHead>
								<TableHead>
									{t("settings.exportOperations.recentActivity.status", "Status")}
								</TableHead>
								<TableHead>
									{t("settings.exportOperations.recentActivity.when", "Occurred")}
								</TableHead>
								<TableHead>
									{t("settings.exportOperations.recentActivity.link", "Settings")}
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{items.map((item) => (
								<TableRow key={item.id}>
									<TableCell className="min-w-48 whitespace-normal">
										<div className="min-w-0 space-y-1">
											<p className="font-medium">{item.title}</p>
											<p className="text-muted-foreground text-sm break-words">
												{item.description}
											</p>
										</div>
									</TableCell>
									<TableCell>
										<Badge variant={getStatusVariant(item.status)}>
											{getStatusLabel(item.status, t)}
										</Badge>
									</TableCell>
									<TableCell>
										<ExportOperationsDateTime value={item.occurredAt} />
									</TableCell>
									<TableCell>
										<Link className={settingsLinkClassName} href={item.href}>
											{getSettingsLinkLabel(item.href, t)}
										</Link>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}

const settingsLinkClassName =
	"rounded-sm text-sm font-medium underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

function getSettingsLinkLabel(
	href:
		| ExportOperationsAlert["href"]
		| ExportOperationsUpcomingRun["href"]
		| ExportOperationsActivityItem["href"],
	t: TranslateFn,
) {
	switch (href) {
		case "/settings/payroll-export":
			return t("settings.exportOperations.links.payroll", "Open payroll export settings");
		case "/settings/scheduled-exports":
			return t("settings.exportOperations.links.scheduled", "Open scheduled export settings");
		case "/settings/audit-export":
			return t("settings.exportOperations.links.audit", "Open audit export settings");
	}
}

function getSeverityLabel(severity: ExportOperationsAlert["severity"], t: TranslateFn) {
	switch (severity) {
		case "error":
			return t("settings.exportOperations.severity.error", "Error");
		case "warning":
			return t("settings.exportOperations.severity.warning", "Warning");
	}
}

/** Failure stands out; completion and in-flight states stay calm. The label carries the meaning. */
function getStatusVariant(status: ExportOperationsActivityItem["status"]) {
	switch (status) {
		case "failed":
			return "destructive" as const;
		case "completed":
			return "secondary" as const;
		default:
			return "outline" as const;
	}
}

function getStatusLabel(status: ExportOperationsActivityItem["status"], t: TranslateFn) {
	switch (status) {
		case "completed":
			return t("settings.exportOperations.status.completed", "Completed");
		case "failed":
			return t("settings.exportOperations.status.failed", "Failed");
		case "pending":
			return t("settings.exportOperations.status.pending", "Pending");
		case "processing":
			return t("settings.exportOperations.status.processing", "Processing");
		case "requested":
			return t("settings.exportOperations.status.requested", "Requested");
		case "collecting":
			return t("settings.exportOperations.status.collecting", "Collecting data");
		case "lineage_expanding":
			return t("settings.exportOperations.status.lineageExpanding", "Expanding lineage");
		case "assembling":
			return t("settings.exportOperations.status.assembling", "Assembling package");
		case "hardening":
			return t("settings.exportOperations.status.hardening", "Applying hardening");
		default:
			return status.replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());
	}
}
