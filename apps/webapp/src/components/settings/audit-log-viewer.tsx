"use client";

import {
	IconChevronLeft,
	IconChevronRight,
	IconDownload,
	IconEye,
	IconLoader2,
	IconSearch,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Temporal } from "temporal-polyfill";
import {
	exportAuditLogsAction,
	getAuditLogsAction,
} from "@/app/[locale]/(app)/settings/audit-log/actions";
import { useViewRefresh } from "@/components/providers/view-refresh-provider";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelHeader,
	ActionPanelTitle,
	ActionPanelTrigger,
} from "@/components/ui/action-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { useDisplayContext } from "@/hooks/use-display-context";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { type DisplayContext, formatInstant } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { AuditLogResult } from "@/lib/query/audit.queries";
import { readAuditData } from "./audit-export/audit-access";
import { AuditScope, useAuditCommand } from "./audit-export/audit-scope";

const ENTITY_TYPES = [
	{
		value: "all",
		labelKey: "settings.auditLog.entityType.all",
		fallback: "All Types",
	},
	{
		value: "employee",
		labelKey: "settings.auditLog.entityType.employee",
		fallback: "Employee",
	},
	{
		value: "team",
		labelKey: "settings.auditLog.entityType.team",
		fallback: "Team",
	},
	{
		value: "organization",
		labelKey: "settings.auditLog.entityType.organization",
		fallback: "Organization",
	},
	{
		value: "permission",
		labelKey: "settings.auditLog.entityType.permission",
		fallback: "Permission",
	},
	{
		value: "schedule",
		labelKey: "settings.auditLog.entityType.schedule",
		fallback: "Schedule",
	},
	{
		value: "time_entry",
		labelKey: "settings.auditLog.entityType.timeEntry",
		fallback: "Time Entry",
	},
	{
		value: "absence",
		labelKey: "settings.auditLog.entityType.absence",
		fallback: "Absence",
	},
	{
		value: "approval",
		labelKey: "settings.auditLog.entityType.approval",
		fallback: "Approval",
	},
	{
		value: "vacation",
		labelKey: "settings.auditLog.entityType.vacation",
		fallback: "Vacation",
	},
];

const ACTION_CATEGORIES = [
	{
		value: "all",
		labelKey: "settings.auditLog.actionCategory.all",
		fallback: "All Actions",
	},
	{
		value: "manager",
		labelKey: "settings.auditLog.actionCategory.manager",
		fallback: "Manager",
	},
	{
		value: "permission",
		labelKey: "settings.auditLog.actionCategory.permission",
		fallback: "Permission",
	},
	{
		value: "schedule",
		labelKey: "settings.auditLog.actionCategory.schedule",
		fallback: "Schedule",
	},
	{
		value: "team",
		labelKey: "settings.auditLog.actionCategory.team",
		fallback: "Team",
	},
	{
		value: "employee",
		labelKey: "settings.auditLog.actionCategory.employee",
		fallback: "Employee",
	},
	{
		value: "time_entry",
		labelKey: "settings.auditLog.actionCategory.timeEntry",
		fallback: "Time Entry",
	},
	{
		value: "absence",
		labelKey: "settings.auditLog.actionCategory.absence",
		fallback: "Absence",
	},
	{
		value: "approval",
		labelKey: "settings.auditLog.actionCategory.approval",
		fallback: "Approval",
	},
	{
		value: "vacation",
		labelKey: "settings.auditLog.actionCategory.vacation",
		fallback: "Vacation",
	},
	{
		value: "auth",
		labelKey: "settings.auditLog.actionCategory.auth",
		fallback: "Authentication",
	},
];

type Translate = ReturnType<typeof useTranslate>["t"];
type ActivityFilters = {
	search: string;
	entityType: string;
	actionCategory: string;
	startDate: string;
	endDate: string;
};

function getActionBadgeVariant(
	action: string,
): "default" | "secondary" | "destructive" | "outline" {
	if (action.includes("created") || action.includes("granted") || action.includes("approved")) {
		return "default";
	}
	if (
		action.includes("removed") ||
		action.includes("revoked") ||
		action.includes("rejected") ||
		action.includes("deleted")
	) {
		return "destructive";
	}
	if (action.includes("updated") || action.includes("changed")) {
		return "secondary";
	}
	return "outline";
}

function formatAction(action: string): string {
	return action
		.replace(/\./g, " ")
		.replace(/_/g, " ")
		.split(" ")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

export function AuditLogViewer({
	organizationId,
	organizationTimezone,
}: {
	organizationId: string;
	organizationTimezone: string;
}) {
	return (
		<AuditLogViewerForOrganization
			key={organizationId}
			organizationId={organizationId}
			organizationTimezone={organizationTimezone}
		/>
	);
}

function AuditLogViewerForOrganization({
	organizationId,
	organizationTimezone,
}: {
	organizationId: string;
	organizationTimezone: string;
}) {
	const { t } = useTranslate();
	const userDisplayContext = useDisplayContext();
	const displayContext = {
		...userDisplayContext,
		timezone: organizationTimezone,
	};
	const command = useAuditCommand("activity-export");
	const scope = use(AuditScope);
	const params = useSearchParams();
	const [exportError, setExportError] = useState(false);
	const [exporting, setExporting] = useState(false);
	const operationRef = useRef({ organizationId, exportId: 0, active: true });

	const search = params.get("search") ?? "";
	const entityType = params.get("entityType") ?? "all";
	const actionCategory = params.get("actionCategory") ?? params.get("action") ?? "all";
	const page = Math.max(0, Number.parseInt(params.get("page") ?? "0", 10) || 0);
	const pageSize = 25;
	const today = Temporal.Now.plainDateISO(organizationTimezone);
	const startDate = params.get("startDate") ?? today.subtract({ days: 30 }).toString();
	const endDate = params.get("endDate") ?? today.toString();
	function updateFilter(key: string, value: string) {
		const url = new URL(window.location.href);
		url.searchParams.set(key, value);
		url.searchParams.delete("page");
		window.history.replaceState(null, "", url.pathname + url.search + url.hash);
	}
	const setSearch = (value: string) => updateFilter("search", value);
	const setEntityType = (value: string) => updateFilter("entityType", value);
	const setActionCategory = (value: string) => updateFilter("actionCategory", value);
	const setStartDate = (value: string) => updateFilter("startDate", value);
	const setEndDate = (value: string) => updateFilter("endDate", value);
	const setPage: React.Dispatch<React.SetStateAction<number>> = (value) => {
		const next = typeof value === "function" ? value(page) : value;
		const url = new URL(window.location.href);
		url.searchParams.set("page", String(next));
		window.history.replaceState(null, "", url.pathname + url.search + url.hash);
	};
	const selection = JSON.stringify([
		search,
		entityType,
		actionCategory,
		startDate,
		endDate,
		page,
		scope?.dataId ?? scope?.readId,
	]);
	const selectionRef = useRef(selection);
	useLayoutEffect(() => {
		selectionRef.current = selection;
	}, [selection]);

	useEffect(() => {
		return () => {
			operationRef.current.active = false;
			operationRef.current.exportId += 1;
		};
	}, []);

	const {
		data: logsResult,
		isLoading: loading,
		error: queryError,
		refetch,
	} = useQuery({
		queryKey: [
			"audit-logs",
			organizationId,
			scope?.userId,
			scope?.dataId ?? scope?.readId,
			entityType,
			actionCategory,
			search,
			startDate,
			endDate,
			page,
		] as const,

		retry: false,
		enabled: scope?.active ?? true,
		queryFn: (context) =>
			readAuditData(scope?.readAccess, context, () =>
				getAuditLogsAction({
					entityType: entityType !== "all" ? entityType : undefined,
					action: actionCategory !== "all" ? actionCategory : undefined,
					search: search || undefined,
					startDate: startDate,
					endDate: endDate,
					limit: pageSize,
					offset: page * pageSize,
				}),
			),
	});

	useViewRefresh(async () => {
		await refetch();
	});

	const logs: AuditLogResult[] = logsResult?.data.logs ?? [];
	const total = logsResult?.data.total ?? 0;
	const loadError = queryError
		? logs.length
			? t(
					"settings.auditLog.readRetained",
					"Audit activity could not be refreshed. Showing the last loaded entries.",
				)
			: t("settings.auditLog.fetchFailed", "Failed to fetch audit logs")
		: null;

	const handleExport = async () => {
		const ticket = command.reserve();
		if (!ticket) return;
		const selected = selection;
		setExportError(false);
		const operation = {
			organizationId,
			exportId: operationRef.current.exportId + 1,
			active: true,
		};
		operationRef.current = operation;
		setExporting(true);
		const result = await exportAuditLogsAction({ startDate, endDate }).catch(() => null);
		command.release();
		if (!command.current(ticket) || selectionRef.current !== selected) {
			setExporting(false);
			return;
		}
		if (
			!operation.active ||
			operationRef.current.organizationId !== operation.organizationId ||
			operationRef.current.exportId !== operation.exportId
		) {
			return;
		}
		if (!result) {
			setExportError(true);
			toast.error(t("settings.auditLog.exportFailed", `Failed to export audit logs`));
			setExporting(false);
			return;
		}

		if (result.success) {
			// Create and download JSON file
			const blob = new Blob([JSON.stringify(result.data, null, 2)], {
				type: "application/json",
			});
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `audit-log-${startDate}-to-${endDate}.json`;
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			URL.revokeObjectURL(url);

			toast.success(
				t("settings.auditLog.exportSuccess", "Exported {count} audit log entries", {
					count: result.data.length,
				}),
			);
		} else {
			setExportError(true);
			toast.error(
				actionErrorMessage(t, result, {}, [
					"settings.auditLog.exportFailed",
					`Failed to export audit logs`,
				]),
			);
		}

		setExporting(false);
	};

	const handleSearch = (filters: ActivityFilters) => {
		const url = new URL(window.location.href);
		for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
		url.searchParams.delete("page");
		window.history.replaceState(null, "", url.pathname + url.search + url.hash);
		void refetch();
	};

	const totalPages = Math.ceil(total / pageSize);

	return (
		<div className="space-y-6">
			<AuditLogFilters
				actionCategory={actionCategory}
				endDate={endDate}
				entityType={entityType}
				exporting={exporting || command.busy}
				search={search}
				startDate={startDate}
				onActionCategoryChange={(value) => {
					setActionCategory(value);
				}}
				onEndDateChange={(value) => {
					setEndDate(value);
				}}
				onEntityTypeChange={(value) => {
					setEntityType(value);
				}}
				onExport={handleExport}
				onSearch={handleSearch}
				onSearchChange={(value) => setSearch(value)}
				onStartDateChange={(value) => {
					setStartDate(value);
				}}
				t={t}
			/>

			{exportError && (
				<div role="alert">
					<p>{t("settings.auditLog.exportFailed", "Failed to export audit logs")}</p>
					<Button variant="outline" onClick={() => void handleExport()}>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			)}
			<AuditLogResults
				displayContext={displayContext}
				loadError={loadError}
				onRetry={() => void refetch()}
				loading={loading}
				logs={logs}
				page={page}
				setPage={setPage}
				t={t}
				total={total}
				totalPages={totalPages}
			/>
		</div>
	);
}

function AuditLogResults({
	onRetry,
	displayContext,
	loadError,
	loading,
	logs,
	page,
	setPage,
	t,
	total,
	totalPages,
}: {
	onRetry: () => void;
	displayContext: DisplayContext;
	loadError: string | null;
	loading: boolean;
	logs: AuditLogResult[];
	page: number;
	setPage: React.Dispatch<React.SetStateAction<number>>;
	t: Translate;
	total: number;
	totalPages: number;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>{t("settings.auditLog.entriesTitle", "Audit Log Entries")}</CardTitle>
				<CardDescription>
					{loading
						? t("common.loading", "Loading…")
						: loadError
							? t("settings.auditLog.readUnavailable", "Current audit activity is unavailable")
							: total > 0
								? t("settings.auditLog.entriesFound", "{count} entries found", {
										count: total,
									})
								: t("settings.auditLog.noEntries", "No entries found")}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{loadError && (
					<div role="alert" className="mb-4 space-y-2">
						<p>{loadError}</p>
						<Button variant="outline" onClick={onRetry}>
							{t("common.retry", "Retry")}
						</Button>
					</div>
				)}
				{loading ? (
					<div className="flex items-center justify-center py-12">
						<IconLoader2 className="size-8 animate-spin text-muted-foreground" />
					</div>
				) : loadError && logs.length === 0 ? null : logs.length === 0 ? (
					<div className="text-center py-12 text-muted-foreground">
						{t(
							"settings.auditLog.noEntriesForFilters",
							"No audit log entries found for the selected filters.",
						)}
					</div>
				) : (
					<>
						<Table mobileLayout="stacked">
							<TableHeader>
								<TableRow>
									<TableHead>{t("settings.auditLog.timestamp", "Timestamp")}</TableHead>
									<TableHead>{t("settings.auditLog.action", "Action")}</TableHead>
									<TableHead>{t("settings.auditLog.user", "User")}</TableHead>
									<TableHead>{t("settings.auditLog.entity", "Entity")}</TableHead>
									<TableHead>{t("settings.auditLog.ipAddress", "IP Address")}</TableHead>
									<TableHead className="w-[80px]">
										{t("settings.auditLog.details", "Details")}
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{logs.map((log) => {
									const instant = instantFromDate(log.timestamp);
									return (
										<TableRow key={log.id}>
											<TableCell className="whitespace-nowrap">
												<div className="text-sm">
													{formatInstant(instant, displayContext, "dateMedium")}
												</div>
												<div className="text-xs text-muted-foreground">
													{formatInstant(instant, displayContext, "timeWithSeconds")}
												</div>
											</TableCell>
											<TableCell>
												<Badge variant={getActionBadgeVariant(log.action)}>
													{formatAction(log.action)}
												</Badge>
											</TableCell>
											<TableCell>
												<div className="text-sm">
													{log.performedByName || t("settings.auditLog.unknown", "Unknown")}
												</div>
												<div className="text-xs text-muted-foreground">{log.performedByEmail}</div>
											</TableCell>
											<TableCell>
												<div className="text-sm capitalize">{log.entityType}</div>
												<div className="text-xs text-muted-foreground font-mono truncate max-w-[120px]">
													{log.entityId}
												</div>
											</TableCell>
											<TableCell className="text-sm text-muted-foreground">
												{log.ipAddress || "-"}
											</TableCell>
											<TableCell>
												<AuditLogDetails displayContext={displayContext} log={log} t={t} />
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
						{totalPages > 1 && (
							<div className="flex items-center justify-between mt-4">
								<div className="text-sm text-muted-foreground">
									{t("settings.auditLog.pageOf", "Page {page} of {totalPages}", {
										page: page + 1,
										totalPages,
									})}
								</div>
								<div className="flex gap-2">
									<Button
										variant="outline"
										size="sm"
										onClick={() => setPage((value) => Math.max(0, value - 1))}
										disabled={page === 0}
									>
										<IconChevronLeft className="size-4 mr-1" />
										{t("common.previous", "Previous")}
									</Button>
									<Button
										variant="outline"
										size="sm"
										onClick={() => setPage((value) => Math.min(totalPages - 1, value + 1))}
										disabled={page >= totalPages - 1}
									>
										{t("common.next", "Next")}
										<IconChevronRight className="size-4 ml-1" />
									</Button>
								</div>
							</div>
						)}
					</>
				)}
			</CardContent>
		</Card>
	);
}

function AuditLogFilters({
	actionCategory,
	endDate,
	entityType,
	exporting,
	search,
	startDate,
	onActionCategoryChange,
	onEndDateChange,
	onEntityTypeChange,
	onExport,
	onSearch,
	onSearchChange,
	onStartDateChange,
	t,
}: {
	actionCategory: string;
	endDate: string;
	entityType: string;
	exporting: boolean;
	search: string;
	startDate: string;
	onActionCategoryChange: (value: string) => void;
	onEndDateChange: (value: string) => void;
	onEntityTypeChange: (value: string) => void;
	onExport: () => Promise<void>;
	onSearch: (filters: ActivityFilters) => void;
	onSearchChange: (value: string) => void;
	onStartDateChange: (value: string) => void;
	t: Translate;
}) {
	const defaults: ActivityFilters = { search, entityType, actionCategory, startDate, endDate };
	const form = useForm({
		defaultValues: defaults,
		onSubmit: ({ value }) => onSearch({ ...value }),
	});
	useEffect(() => {
		form.reset({ search, entityType, actionCategory, startDate, endDate });
	}, [form, search, entityType, actionCategory, startDate, endDate]);
	return (
		<Card>
			<CardHeader>
				<CardTitle>{t("settings.auditLog.filters", "Filters")}</CardTitle>
				<CardDescription>
					{t("settings.auditLog.filtersDescription", "Search and filter audit log entries")}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					aria-label={t("settings.auditLog.filters", "Filters")}
					onSubmit={(event) => {
						event.preventDefault();
						void form.handleSubmit();
					}}
					className="space-y-4"
				>
					<div className="flex flex-wrap gap-4">
						<div className="flex-1 min-w-[200px]">
							<Input
								name="search"
								autoComplete="off"
								aria-label={t("settings.auditLog.search", "Search")}
								placeholder={t(
									"settings.auditLog.searchPlaceholder",
									"Search actions, users, or metadata…",
								)}
								value={search}
								onChange={(event) => {
									form.setFieldValue("search", event.target.value);
									onSearchChange(event.target.value);
								}}
								className="w-full"
							/>
						</div>
						<Select
							name="entityType"
							value={entityType}
							onValueChange={(value) => {
								form.setFieldValue("entityType", value);
								onEntityTypeChange(value);
							}}
						>
							<SelectTrigger
								aria-label={t("settings.auditLog.entityTypePlaceholder", "Entity Type")}
								className="w-[180px]"
							>
								<SelectValue
									placeholder={t("settings.auditLog.entityTypePlaceholder", "Entity Type")}
								/>
							</SelectTrigger>
							<SelectContent>
								{ENTITY_TYPES.map((type) => (
									<SelectItem key={type.value} value={type.value}>
										{t(type.labelKey, type.fallback)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select
							name="actionCategory"
							value={actionCategory}
							onValueChange={(value) => {
								form.setFieldValue("actionCategory", value);
								onActionCategoryChange(value);
							}}
						>
							<SelectTrigger
								aria-label={t("settings.auditLog.actionCategoryPlaceholder", "Action Category")}
								className="w-[180px]"
							>
								<SelectValue
									placeholder={t("settings.auditLog.actionCategoryPlaceholder", "Action Category")}
								/>
							</SelectTrigger>
							<SelectContent>
								{ACTION_CATEGORIES.map((category) => (
									<SelectItem key={category.value} value={category.value}>
										{t(category.labelKey, category.fallback)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-wrap gap-4 items-end">
						<div>
							<label htmlFor="audit-log-start-date" className="text-sm text-muted-foreground">
								{t("settings.auditLog.from", "From")}
							</label>
							<DatePicker
								id="audit-log-start-date"
								value={startDate}
								onChange={(value) => {
									form.setFieldValue("startDate", value);
									onStartDateChange(value);
								}}
								className="w-[160px]"
							/>
						</div>
						<div>
							<label htmlFor="audit-log-end-date" className="text-sm text-muted-foreground">
								{t("settings.auditLog.to", "To")}
							</label>
							<DatePicker
								id="audit-log-end-date"
								value={endDate}
								onChange={(value) => {
									form.setFieldValue("endDate", value);
									onEndDateChange(value);
								}}
								className="w-[160px]"
							/>
						</div>
						<Button type="submit" variant="secondary">
							<IconSearch className="size-4 mr-2" />
							{t("settings.auditLog.search", "Search")}
						</Button>
						<Button
							type="button"
							variant="outline"
							onClick={() => void onExport()}
							disabled={exporting}
						>
							{exporting ? (
								<IconLoader2 className="size-4 mr-2 animate-spin" />
							) : (
								<IconDownload className="size-4 mr-2" />
							)}
							{t("settings.auditLog.export", "Export")}
						</Button>
					</div>
				</form>
			</CardContent>
		</Card>
	);
}

function AuditLogDetails({
	displayContext,
	log,
	t,
}: {
	displayContext: DisplayContext;
	log: AuditLogResult;
	t: Translate;
}) {
	return (
		<ActionPanel>
			<ActionPanelTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					aria-label={t("settings.auditLog.detailsTitle", "Audit Log Details")}
				>
					<IconEye className="size-4" />
				</Button>
			</ActionPanelTrigger>
			<ActionPanelContent size="wide">
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.auditLog.detailsTitle", "Audit Log Details")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t("settings.auditLog.detailsDescription", "Full details of this audit log entry")}
					</ActionPanelDescription>
				</ActionPanelHeader>
				<ActionPanelBody>
					<div className="space-y-4">
						<div className="grid min-w-0 gap-4 break-words sm:grid-cols-2">
							<div>
								<div className="text-sm font-medium">{t("settings.auditLog.action", "Action")}</div>
								<p className="text-sm">{formatAction(log.action)}</p>
							</div>
							<div>
								<div className="text-sm font-medium">
									{t("settings.auditLog.timestamp", "Timestamp")}
								</div>
								<p className="text-sm">
									{formatInstant(instantFromDate(log.timestamp), displayContext, "dateTimeMedium")}
								</p>
							</div>
							<div>
								<div className="text-sm font-medium">{t("settings.auditLog.user", "User")}</div>
								<p className="text-sm">
									{log.performedByName} ({log.performedByEmail})
								</p>
							</div>
							<div>
								<div className="text-sm font-medium">{t("settings.auditLog.entity", "Entity")}</div>
								<p className="text-sm">
									{log.entityType}: {log.entityId}
								</p>
							</div>
							<div>
								<div className="text-sm font-medium">
									{t("settings.auditLog.ipAddress", "IP Address")}
								</div>
								<p className="text-sm font-mono">{log.ipAddress || "-"}</p>
							</div>
							<div>
								<div className="text-sm font-medium">
									{t("settings.auditLog.userAgent", "User Agent")}
								</div>
								<p className="text-sm truncate" title={log.userAgent || undefined}>
									{log.userAgent || "-"}
								</p>
							</div>
						</div>
						{log.changes && (
							<div>
								<div className="text-sm font-medium">
									{t("settings.auditLog.changes", "Changes")}
								</div>
								<pre className="mt-1 p-3 bg-muted rounded-md text-xs overflow-auto max-h-[200px]">
									{JSON.stringify(log.changes, null, 2)}
								</pre>
							</div>
						)}
						{log.metadata && (
							<div>
								<div className="text-sm font-medium">
									{t("settings.auditLog.metadata", "Metadata")}
								</div>
								<pre className="mt-1 p-3 bg-muted rounded-md text-xs overflow-auto max-h-[200px]">
									{JSON.stringify(log.metadata, null, 2)}
								</pre>
							</div>
						)}
					</div>
				</ActionPanelBody>
			</ActionPanelContent>
		</ActionPanel>
	);
}
