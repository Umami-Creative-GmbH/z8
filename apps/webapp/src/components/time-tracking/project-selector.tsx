"use client";

import { IconBriefcase, IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useId } from "react";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";
import { systemClock } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { daysUntilProjectDeadline, projectDeadlineDay } from "@/lib/projects/project-deadline-days";
import { type AssignedProject, useAssignedProjects } from "@/lib/query/use-assigned-projects";
import { cn } from "@/lib/utils";
import { useOrganizationSettings } from "@/stores/organization-settings-store";
import { ClockChoiceReadError } from "./clock-choice-read-error";
import { writeLastProjectId } from "./selection-preferences";

interface ProjectSelectorProps {
	/**
	 * Currently selected project ID
	 */
	value: string | undefined;
	/**
	 * Callback when project selection changes
	 */
	onValueChange: (projectId: string | undefined) => void;
	/**
	 * Whether the selector is disabled
	 */
	disabled?: boolean;
	/**
	 * Whether to show the label
	 */
	showLabel?: boolean;
	/** Whether changes update the last-used project preference */
	persistPreference?: boolean;
}

interface ProjectSelectorViewProps extends ProjectSelectorProps {
	projects: AssignedProject[];
	isLoading: boolean;
	isError: boolean;
	onRetry?: () => void;
}

/**
 * Project selector component for time tracking
 * Shows bookable projects the employee is assigned to
 */
export function ProjectSelector({ ...props }: ProjectSelectorProps) {
	const query = useAssignedProjects();

	return <ProjectSelectorView {...props} {...query} onRetry={() => void query.refetch()} />;
}

export function ProjectSelectorView({
	value,
	onValueChange,
	disabled = false,
	showLabel = true,
	persistPreference = true,
	projects,
	isLoading,
	isError,
	onRetry,
}: ProjectSelectorViewProps) {
	const { t } = useTranslate();
	const triggerId = useId();

	// Build a Map for O(1) project lookups (js-index-maps)
	const projectsMap = new Map(projects.map((p) => [p.id, p]));

	// Save selected project to localStorage and update cache
	const handleValueChange = (newValue: string) => {
		if (newValue === "none") {
			if (persistPreference) writeLastProjectId(undefined);
			onValueChange(undefined);
		} else {
			if (persistPreference) writeLastProjectId(newValue);
			onValueChange(newValue);
		}
	};

	// Don't render if no projects available or error
	if (isError) {
		return <ClockChoiceReadError label={t("timeTracking.project", "Project")} retry={onRetry} />;
	}

	// Show loading state
	if (isLoading) {
		return (
			<div className="grid gap-2">
				{showLabel && (
					<Label className="text-sm text-muted-foreground">
						{t("timeTracking.project", "Project")}
					</Label>
				)}
				<div className="flex h-9 items-center gap-2 text-sm text-muted-foreground">
					<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
					{t("common.loading", "Loading…")}
				</div>
			</div>
		);
	}

	// Don't render if no projects assigned
	if (projects.length === 0) {
		return null;
	}

	const selectedProject = value ? projectsMap.get(value) : undefined;

	return (
		<div className="grid gap-2">
			{showLabel && (
				<Label htmlFor={triggerId} className="text-sm text-muted-foreground">
					{t("timeTracking.project", "Project")}
				</Label>
			)}
			<Select value={value ?? "none"} onValueChange={handleValueChange} disabled={disabled}>
				<SelectTrigger id={triggerId} className="w-full">
					<SelectValue placeholder={t("timeTracking.selectProject", "Select a project")}>
						{value ? (
							<ProjectOption
								project={selectedProject}
								unknownLabel={t("timeTracking.unknownProject", "Unknown project")}
								compact
							/>
						) : (
							<span className="text-muted-foreground">
								{t("timeTracking.noProject", "No project")}
							</span>
						)}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="none">
						<div className="flex items-center gap-2">
							<div className="size-3 rounded-full border border-dashed border-muted-foreground" />
							<span>{t("timeTracking.noProject", "No project")}</span>
						</div>
					</SelectItem>
					{projects.map((project) => (
						<SelectItem key={project.id} value={project.id}>
							<ProjectOption
								project={project}
								unknownLabel={t("timeTracking.unknownProject", "Unknown project")}
							/>
						</SelectItem>
					))}
				</SelectContent>
			</Select>

			{selectedProject && <ProjectDetails project={selectedProject} />}
		</div>
	);
}

function ProjectOption({
	project,
	unknownLabel,
	compact,
}: {
	project: AssignedProject | undefined;
	unknownLabel: string;
	compact?: boolean;
}) {
	const locale = useFormattingLocale();
	const timeZone = useKnownOrganizationTimezone();
	if (!project) {
		return <span>{unknownLabel}</span>;
	}

	const budgetBadge = getBudgetBadge(project);
	const deadlineBadge = getDeadlineBadge(project, locale, timeZone);
	const hasBadges = budgetBadge || deadlineBadge;

	return (
		<div className="flex items-center gap-2 w-full">
			{project.color ? (
				<div className="size-3 shrink-0 rounded-full" style={{ backgroundColor: project.color }} />
			) : (
				<IconBriefcase className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
			)}
			<span className={cn(hasBadges && !compact && "min-w-0 flex-1 truncate")}>{project.name}</span>
			{hasBadges && !compact && (
				<div className="flex items-center gap-1.5 shrink-0 text-[11px] leading-none">
					{budgetBadge && (
						<span className={cn("tabular-nums", budgetBadge.color)}>{budgetBadge.text}</span>
					)}
					{budgetBadge && deadlineBadge && <span className="text-muted-foreground/50">|</span>}
					{deadlineBadge && (
						<span className={cn("tabular-nums", deadlineBadge.color)}>{deadlineBadge.text}</span>
					)}
				</div>
			)}
		</div>
	);
}

function ProjectDetails({ project }: { project: AssignedProject }) {
	const { t } = useTranslate();
	const locale = useFormattingLocale();
	const timeZone = useKnownOrganizationTimezone();
	const budgetBadge = getBudgetBadge(project);
	const deadlineBadge = getDeadlineBadge(project, locale, timeZone);

	if (!budgetBadge && !deadlineBadge) return null;

	return (
		<div className="rounded-lg border bg-muted/50 px-3 py-2 space-y-1.5 text-sm">
			{budgetBadge && (
				<div className="flex items-center justify-between">
					<span className="text-muted-foreground">{t("timeTracking.budget", "Budget")}</span>
					<span className={cn("font-medium tabular-nums", budgetBadge.color)}>
						{budgetBadge.text}
					</span>
				</div>
			)}
			{deadlineBadge && (
				<div className="flex items-center justify-between">
					<span className="text-muted-foreground">{t("timeTracking.deadline", "Deadline")}</span>
					<span className={cn("font-medium tabular-nums", deadlineBadge.color)}>
						{deadlineBadge.text}
					</span>
				</div>
			)}
		</div>
	);
}

function getBudgetBadge(project: AssignedProject): { text: string; color: string } | null {
	if (project.budgetHours == null || project.budgetHours <= 0) return null;

	const percentUsed = (project.totalHoursBooked / project.budgetHours) * 100;
	const remainingHours = project.budgetHours - project.totalHoursBooked;

	let color = "text-green-600 dark:text-green-400";
	if (percentUsed > 100) color = "text-red-600 dark:text-red-400";
	else if (percentUsed >= 90) color = "text-amber-600 dark:text-amber-400";
	else if (percentUsed >= 70) color = "text-yellow-600 dark:text-yellow-400";

	const pct = Math.round(percentUsed);
	const hrs = Math.abs(remainingHours).toFixed(1);
	const suffix = remainingHours < 0 ? "over" : "left";

	return { text: `${pct}% · ${hrs}h ${suffix}`, color };
}

/** The organization's timezone, or null while its settings load and the store still says UTC. */
function useKnownOrganizationTimezone(): string | null {
	return useOrganizationSettings((state) => (state.isHydrated ? state.timezone : null));
}

/**
 * The deadline day and the days left from today in the organization's timezone, not the viewer's.
 * Without that timezone only the day is certain.
 */
function getDeadlineBadge(
	project: AssignedProject,
	locale: string,
	timeZone: string | null,
): { text: string; color: string } | null {
	if (!project.deadline) return null;

	const deadline = new Date(project.deadline);
	const dateStr = formatPlainDate(projectDeadlineDay(deadline), locale, "monthDay");
	if (!timeZone) return { text: dateStr, color: "text-muted-foreground" };

	const diffDays = daysUntilProjectDeadline({
		deadline,
		now: systemClock.nowInstant(),
		timeZone,
	});

	let color = "text-green-600 dark:text-green-400";
	if (diffDays < 0) color = "text-red-600 dark:text-red-400";
	else if (diffDays <= 7) color = "text-amber-600 dark:text-amber-400";
	else if (diffDays <= 14) color = "text-yellow-600 dark:text-yellow-400";

	const daysStr =
		diffDays < 0
			? `${Math.abs(diffDays)}d overdue`
			: diffDays === 0
				? "today"
				: `${diffDays}d left`;

	return { text: `${dateStr} · ${daysStr}`, color };
}
