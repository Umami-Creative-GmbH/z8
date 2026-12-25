"use client";

import { IconAlertTriangle, IconChevronRight } from "@tabler/icons-react";
import type { ColumnDef } from "@tanstack/react-table";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import {
	DataTable,
	DataTablePagination,
	DataTableToolbar,
} from "@/components/data-table-server";
import type { DataTableFeatures } from "@/components/data-table-server/data-table-features";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { projectDeadlineDay } from "@/lib/projects/project-deadline-days";
import type { ProjectSummary } from "@/lib/reports/project-types";
import { cn } from "@/lib/utils";
import { MarginValue, useBillableFigureFormat } from "./billable-figures";
import { useProjectHoursFormat } from "./use-project-hours-format";

interface ProjectPortfolioTableProps {
	projects: ProjectSummary[];
	onProjectSelect: (projectId: string) => void;
}

const STATUS_COLORS: Record<string, string> = {
	planned: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-300",
	active: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300",
	paused:
		"bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300",
	completed: "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-300",
	archived: "bg-gray-100 text-gray-500 dark:bg-gray-900 dark:text-gray-500",
};

function getBudgetProgressColor(percent: number | null) {
	if (percent === null) return "bg-gray-200";
	if (percent >= 100) return "bg-red-500";
	if (percent >= 90) return "bg-amber-500";
	if (percent >= 70) return "bg-yellow-500";
	return "bg-green-500";
}

function usePortfolioColumns({ projects, onProjectSelect }: ProjectPortfolioTableProps) {
	const { t } = useTranslate();
	const locale = useFormattingLocale();
	const format = useBillableFigureFormat();
	const hoursFormat = useProjectHoursFormat();

	const formatDeadlineStatus = (daysUntilDeadline: number | null) => {
		if (daysUntilDeadline === null) return null;

		if (daysUntilDeadline < 0) {
			return (
				<Badge variant="destructive" className="text-xs">
					{t("reports.projects.table.daysOverdue", "{days}d overdue", {
						days: Math.abs(daysUntilDeadline),
					})}
				</Badge>
			);
		}
		if (daysUntilDeadline === 0) {
			return (
				<Badge variant="destructive" className="text-xs">
					{t("reports.projects.table.dueToday", "Due today")}
				</Badge>
			);
		}
		if (daysUntilDeadline <= 7) {
			return (
				<Badge className="text-xs bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-300">
					{t("reports.projects.table.daysLeft", "{days}d left", {
						days: daysUntilDeadline,
					})}
				</Badge>
			);
		}
		return (
			<span className="text-sm text-muted-foreground">
				{t("reports.projects.table.daysLeft", "{days}d left", {
					days: daysUntilDeadline,
				})}
			</span>
		);
	};

	const getStatusLabel = (status: string) => {
		const statusLabels: Record<string, string> = {
			planned: t("reports.projects.status.planned", "Planned"),
			active: t("reports.projects.status.active", "Active"),
			paused: t("reports.projects.status.paused", "Paused"),
			completed: t("reports.projects.status.completed", "Completed"),
			archived: t("reports.projects.status.archived", "Archived"),
		};
		return statusLabels[status] || status;
	};

	// Billable Time columns, only for viewers who get the figures (#902).
	const showBillable = projects.some((project) => project.billable);
	const showMargin = projects.some((project) => project.billable?.access === "full");
	const billableColumns: ColumnDef<DataTableFeatures, ProjectSummary>[] = showBillable
		? [
				{
					id: "billableHours",
					header: () => (
						<div className="text-right">
							{t("reports.projects.billable.billableHours", "Billable hours")}
						</div>
					),
					cell: ({ row }) => (
						<div className="text-right tabular-nums">
							{row.original.billable ? hoursFormat.hours(row.original.billable.billableHours) : "—"}
						</div>
					),
				},
				{
					id: "revenue",
					header: () => (
						<div className="text-right">{t("reports.projects.billable.revenue", "Revenue")}</div>
					),
					cell: ({ row }) => {
						const figures = row.original.billable;
						if (!figures) return <div className="text-right">—</div>;
						return (
							<div className="text-right tabular-nums">
								{format.money(figures.revenue, figures.currency)}
								{figures.unpricedWorkCount > 0 && (
									<IconAlertTriangle
										className="ml-1 inline size-3 text-amber-600"
										aria-label={t("reports.projects.billable.hasUnpriced", "Has unpriced work")}
									/>
								)}
							</div>
						);
					},
				},
				...(showMargin
					? [
							{
								id: "margin",
								header: () => (
									<div className="text-right">
										{t("reports.projects.billable.margin", "Margin")}
									</div>
								),
								cell: ({ row }) => {
									const figures = row.original.billable;
									return (
										<div className="text-right tabular-nums">
											{figures?.access === "full" ? <MarginValue figures={figures} /> : "—"}
										</div>
									);
								},
							} satisfies ColumnDef<DataTableFeatures, ProjectSummary>,
						]
					: []),
			]
		: [];

	// Column definitions
	const columns: ColumnDef<DataTableFeatures, ProjectSummary>[] = [
		{
			accessorKey: "name",
			header: t("reports.projects.table.project", "Project"),
			cell: ({ row }) => (
				<div className="flex items-center gap-2">
					{row.original.color && (
						<div
							className="size-3 rounded-full flex-shrink-0"
							style={{ backgroundColor: row.original.color }}
						/>
					)}
					<div>
						<div className="font-medium">{row.original.name}</div>
						{row.original.description && (
							<div className="text-xs text-muted-foreground line-clamp-1">
								{row.original.description}
							</div>
						)}
					</div>
				</div>
			),
		},
		{
			id: "customer",
			header: t("reports.projects.table.customer", "Customer"),
			cell: ({ row }) => (
				<div className="text-sm">
					{row.original.customer?.name ?? <span className="text-muted-foreground">—</span>}
				</div>
			),
		},
		{
			accessorKey: "status",
			header: t("reports.projects.table.status", "Status"),
			cell: ({ row }) => (
				<Badge
					variant="secondary"
					className={cn(STATUS_COLORS[row.original.status])}
				>
					{getStatusLabel(row.original.status)}
				</Badge>
			),
		},
		{
			accessorKey: "totalHours",
			header: () => <div className="text-right">{t("reports.projects.table.hours", "Hours")}</div>,
			cell: ({ row }) => (
				<div className="text-right tabular-nums">
					{hoursFormat.hours(row.original.totalHours)}
				</div>
			),
		},
		...billableColumns,
		{
			accessorKey: "budgetHours",
			header: t("reports.projects.table.budget", "Budget"),
			cell: ({ row }) => {
				const project = row.original;
				if (project.budgetHours === null) {
					return <span className="text-sm text-muted-foreground">—</span>;
				}
				return (
					<div className="w-32 space-y-1">
						<div className="flex justify-between text-xs">
							<span className="text-muted-foreground">
								{project.percentBudgetUsed?.toFixed(0)}%
							</span>
							<span className="text-muted-foreground">
								{hoursFormat.compactHours(project.budgetHours)}
							</span>
						</div>
						<Progress
							value={Math.min(project.percentBudgetUsed ?? 0, 100)}
							className={cn(
								"h-2",
								getBudgetProgressColor(project.percentBudgetUsed),
							)}
						/>
						{project.forecastSeverity !== "none" && (
							<Badge className="bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-300">
								{t("reports.projects.table.forecastRisk", "Forecast risk")}
							</Badge>
						)}
					</div>
				);
			},
		},
		{
			accessorKey: "deadline",
			header: t("reports.projects.table.deadline", "Deadline"),
			cell: ({ row }) => {
				const project = row.original;
				if (!project.deadline) {
					return <span className="text-sm text-muted-foreground">—</span>;
				}
				return (
					<div className="flex flex-col gap-1">
						<span className="text-sm">{formatPlainDate(projectDeadlineDay(project.deadline), locale, "dateShort")}</span>
						{formatDeadlineStatus(project.daysUntilDeadline)}
					</div>
				);
			},
		},
		{
			accessorKey: "uniqueEmployees",
			header: () => <div className="text-right">{t("reports.projects.table.team", "Team")}</div>,
			cell: ({ row }) => (
				<div className="text-right tabular-nums">
					{row.original.uniqueEmployees}
				</div>
			),
		},
		{
			id: "actions",
			cell: ({ row }) => (
				<Button
					variant="ghost"
					size="sm"
					onClick={() => onProjectSelect(row.original.id)}
					className="sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity motion-reduce:transition-none"
					aria-label={t(
						"reports.projects.table.viewProject",
						"View project details",
					)}
				>
					<IconChevronRight className="size-4" />
				</Button>
			),
		},
	];

	return columns;
}

export function ProjectPortfolioTable({ projects, onProjectSelect }: ProjectPortfolioTableProps) {
	const { t } = useTranslate();
	const [search, setSearch] = useState("");
	const columns = usePortfolioColumns({ projects, onProjectSelect });
	// Filter projects by search
	const filteredProjects = (() => {
		if (!search) return projects;
		const searchLower = search.toLowerCase();
		return projects.filter(
			(project) =>
				project.name.toLowerCase().includes(searchLower) ||
				project.description?.toLowerCase().includes(searchLower) ||
				project.customer?.name.toLowerCase().includes(searchLower) ||
				project.status.toLowerCase().includes(searchLower),
		);
	})();

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					{t("reports.projects.table.portfolioTitle", "Project Portfolio")}
				</CardTitle>
				<CardDescription>
					{t(
						"reports.projects.table.portfolioDescription",
						"Overview of all projects with budget and time tracking metrics",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<DataTableToolbar
					search={search}
					onSearchChange={setSearch}
					searchPlaceholder={t(
						"reports.projects.table.searchPlaceholder",
						"Search by name, description, or status...",
					)}
				/>

				<DataTable
					mobileLayout="scroll"
					pinLastColumn
					rowClassName="group"
					getRowId={(row) => row.id}
					columns={columns}
					data={filteredProjects}
					emptyMessage={
						search
							? t(
									"reports.projects.table.noProjectsMatch",
									"No projects match the selected filters",
								)
							: t("reports.projects.table.noProjectsFound", "No projects found")
					}
				>
					{(table) => <DataTablePagination table={table} />}
				</DataTable>
			</CardContent>
		</Card>
	);
}
