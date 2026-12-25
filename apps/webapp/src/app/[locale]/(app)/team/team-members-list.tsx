"use client";

import {
	IconArrowDown,
	IconArrowRight,
	IconArrowsSort,
	IconArrowUp,
	IconLayoutGrid,
	IconLayoutList,
	IconSearch,
	IconUserCheck,
	IconUsers,
} from "@tabler/icons-react";
import {
	type ColumnDef,
	columnVisibilityFeature,
	createPaginatedRowModel,
	createSortedRowModel,
	flexRender,
	rowPaginationFeature,
	rowSortingFeature,
	type SortingState,
	sortFn_alphanumeric,
	sortFn_basic,
	sortFn_text,
	tableFeatures,
	useTable,
} from "@tanstack/react-table";
import { useTranslate } from "@tolgee/react";
import { useMemo, useState, useTransition } from "react";
import { EmployeeActivityText } from "@/components/employee-activity-text";
import {
	EngagementFilterToggle,
	ExternalContractorBadge,
} from "@/components/engagement/engagement-kind-ui";
import {
	FormerEmployeeBadge,
	ShowFormerEmployeesSwitch,
} from "@/components/former-employees/former-employee-ui";
import { Badge } from "@/components/ui/badge";
import { badgeVariants } from "@/components/ui/badge-variants";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { type EmployeeClockStatus, UserAvatar } from "@/components/user-avatar";
import { BalanceAdjustmentHistoryDialog } from "@/components/work-balance/balance-adjustment-history-button";
import { type EngagementFilter, matchesEngagementFilter } from "@/lib/engagement/engagement-filter";
import { useEmployeeClockStatuses } from "@/lib/query";
import { cn } from "@/lib/utils";
import { formatSignedWorkBalance } from "@/lib/work-balance/format";
import { Link, useRouter } from "@/navigation";
import type { ManagedEmployee } from "./team-members-data";

type ManagedEmployeeWithPresence = ManagedEmployee & {
	clockStatus?: EmployeeClockStatus;
	lastActivityAt: string | null;
	lastActivityUtcOffsetMinutes: number | null;
	/** A break in progress (#861). */
	breakStartedAt: string | null;
	breakStartedZone: string | null;
};

const teamTableFeatures = tableFeatures({
	columnVisibilityFeature,
	rowPaginationFeature,
	rowSortingFeature,
	paginatedRowModel: createPaginatedRowModel(),
	sortedRowModel: createSortedRowModel(),
	sortFns: {
		alphanumeric: sortFn_alphanumeric,
		text: sortFn_text,
		basic: sortFn_basic,
	},
});

interface TeamMembersListProps {
	employees: ManagedEmployee[];
	/** Whether former employees are listed too, marked (#1438). Kept in the URL. */
	showFormer?: boolean;
}

const PATH = "/team";

function getBalanceVariant(balanceMinutes: number | null | undefined) {
	if (balanceMinutes == null || balanceMinutes === 0) return "outline" as const;
	return balanceMinutes > 0 ? ("default" as const) : ("secondary" as const);
}

/**
 * The employee's work balance; it opens their balance adjustment history,
 * read-only (#996). Everyone on this list is the viewer or someone they
 * manage, and the server checks again when the history loads.
 */
function TimeBalanceBadge({
	employee,
	noBalanceLabel,
	workBalanceLabel,
	historyLabel,
}: {
	employee: ManagedEmployee;
	noBalanceLabel: string;
	workBalanceLabel: string;
	historyLabel: string;
}) {
	const balance = employee.timeBalance;
	const label = balance ? formatSignedWorkBalance(balance.balanceMinutes) : noBalanceLabel;
	const accessibleLabel = `${workBalanceLabel}: ${label}`;
	return (
		<BalanceAdjustmentHistoryDialog
			employeeId={employee.id}
			trigger={
				<button
					type="button"
					aria-label={accessibleLabel}
					title={historyLabel}
					data-slot="badge"
					className={cn(
						badgeVariants({
							variant: balance ? getBalanceVariant(balance.balanceMinutes) : "outline",
						}),
						"relative z-10 cursor-pointer focus-visible:ring-2 focus-visible:ring-ring",
						balance && "text-xs font-normal",
					)}
				>
					{label}
				</button>
			}
		/>
	);
}

function YouBadge({ show, label }: { show: boolean; label: string }) {
	if (!show) return null;
	return (
		<Badge variant="outline" className="text-xs font-normal">
			{label}
		</Badge>
	);
}

export function TeamMembersList({ employees, showFormer = false }: TeamMembersListProps) {
	const { t } = useTranslate();
	const router = useRouter();
	const [formerPending, startFormerTransition] = useTransition();
	const [searchQuery, setSearchQuery] = useState("");
	const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
	// All | Employees | External Contractors (#1995).
	const [engagement, setEngagement] = useState<EngagementFilter>("all");
	const youLabel = t("team.member.you", "You");
	const noBalanceLabel = t("team.balance.noBalance", "No balance");
	const workBalanceLabel = t("workBalance.label", "All-time balance");
	const historyLabel = t("workBalance.adjustments.open", "Balance adjustments");
	const primaryManagerLabel = t("team.primaryManager", "You are the primary manager");
	const presence = useEmployeeClockStatuses(
		employees.map((employee) => employee.id),
		{ polling: true },
	);
	const employeesWithPresence = employees.map((employee) => {
		const activity = presence.getActivity(employee.id);
		return {
			...employee,
			clockStatus: presence.getStatus(employee.id),
			lastActivityAt: activity?.lastActivityAt ?? null,
			lastActivityUtcOffsetMinutes: activity?.lastActivityUtcOffsetMinutes ?? null,
			breakStartedAt: presence.getBreak(employee.id)?.breakStartedAt ?? null,
			breakStartedZone: presence.getBreak(employee.id)?.breakStartedZone ?? null,
		};
	});

	const filteredEmployees = employeesWithPresence.filter((emp) => {
		if (!matchesEngagementFilter(emp.engagementKind, engagement)) return false;
		const search = searchQuery.toLowerCase();
		const name = emp.user.name?.toLowerCase() || "";
		const email = emp.user.email?.toLowerCase() || "";
		const position = emp.position?.toLowerCase() || "";
		const team = emp.team?.name?.toLowerCase() || "";
		return (
			name.includes(search) ||
			email.includes(search) ||
			position.includes(search) ||
			team.includes(search)
		);
	});

	return (
		<div className="space-y-4">
			<TeamMembersToolbar
				searchQuery={searchQuery}
				onSearchQueryChange={setSearchQuery}
				viewMode={viewMode}
				onViewModeChange={setViewMode}
				engagement={engagement}
				onEngagementChange={setEngagement}
				searchPlaceholder={t(
					"team.search.placeholder",
					"Search by name, email, position, or team...",
				)}
				searchLabel={t("team.search.ariaLabel", "Search team members")}
				cardsLabel={t("team.view.cards", "Card view")}
				tableLabel={t("team.view.table", "Table view")}
				showFormer={showFormer}
				showFormerPending={formerPending}
				onShowFormerChange={(next) =>
					startFormerTransition(() =>
						router.replace(next ? `${PATH}?former=1` : PATH, { scroll: false }),
					)
				}
			/>

			{employees.length === 0 ? (
				<EmptyTeamMembers
					title={t("team.empty.title", "No team members yet")}
					description={t(
						"team.empty.description",
						"Employees assigned to you as their manager will appear here. You can manage team assignments in the employee settings.",
					)}
					actionLabel={t("team.empty.action", "Go to Employee Settings")}
				/>
			) : filteredEmployees.length > 0 ? (
				viewMode === "cards" ? (
					<TeamMemberCards
						employees={filteredEmployees}
						youLabel={youLabel}
						noBalanceLabel={noBalanceLabel}
						workBalanceLabel={workBalanceLabel}
						historyLabel={historyLabel}
						primaryManagerLabel={primaryManagerLabel}
					/>
				) : (
					<TeamMembersTable
						employees={filteredEmployees}
						youLabel={youLabel}
						noBalanceLabel={noBalanceLabel}
						workBalanceLabel={workBalanceLabel}
						historyLabel={historyLabel}
						primaryManagerLabel={primaryManagerLabel}
					/>
				)
			) : (
				<NoTeamMemberResults
					description={t("team.noResults.description", 'No team members match "{query}"', {
						query: searchQuery,
					})}
					title={t("team.noResults.title", "No results found")}
					clearLabel={t("team.noResults.action", "Clear search")}
					onClear={() => {
						setSearchQuery("");
						setEngagement("all");
					}}
				/>
			)}
		</div>
	);
}

function EmptyTeamMembers({
	title,
	description,
	actionLabel,
}: {
	title: string;
	description: string;
	actionLabel: string;
}) {
	return (
		<Card className="border-dashed">
			<CardContent className="flex flex-col items-center justify-center px-4 py-10 text-center">
				<IconUsers className="size-6 text-muted-foreground" aria-hidden="true" />
				<h2 className="mt-4 text-lg font-semibold">{title}</h2>
				<p className="mt-2 max-w-sm text-muted-foreground">{description}</p>
				<Button className="mt-6" variant="outline" asChild>
					<Link href="/settings/employees">{actionLabel}</Link>
				</Button>
			</CardContent>
		</Card>
	);
}

function TeamMembersToolbar({
	searchQuery,
	onSearchQueryChange,
	viewMode,
	onViewModeChange,
	engagement,
	onEngagementChange,
	searchPlaceholder,
	searchLabel,
	cardsLabel,
	tableLabel,
	showFormer,
	showFormerPending,
	onShowFormerChange,
}: {
	searchQuery: string;
	onSearchQueryChange: (value: string) => void;
	viewMode: "cards" | "table";
	onViewModeChange: (value: "cards" | "table") => void;
	engagement: EngagementFilter;
	onEngagementChange: (value: EngagementFilter) => void;
	searchPlaceholder: string;
	searchLabel: string;
	cardsLabel: string;
	tableLabel: string;
	showFormer: boolean;
	showFormerPending: boolean;
	onShowFormerChange: (value: boolean) => void;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3">
			<div className="relative min-w-48 max-w-md flex-1">
				<IconSearch className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
				<Input
					name="team-search"
					autoComplete="off"
					placeholder={searchPlaceholder}
					aria-label={searchLabel}
					value={searchQuery}
					onChange={(event) => onSearchQueryChange(event.target.value)}
					className="pl-10"
				/>
			</div>
			<ShowFormerEmployeesSwitch
				className="shrink-0"
				checked={showFormer}
				disabled={showFormerPending}
				onCheckedChange={onShowFormerChange}
			/>
			<EngagementFilterToggle
				className="shrink-0"
				value={engagement}
				onValueChange={onEngagementChange}
			/>
			<ToggleGroup
				type="single"
				value={viewMode}
				onValueChange={(value) => value && onViewModeChange(value as "cards" | "table")}
				className="flex"
			>
				<ToggleGroupItem value="cards" aria-label={cardsLabel}>
					<IconLayoutGrid className="size-4" />
				</ToggleGroupItem>
				<ToggleGroupItem value="table" aria-label={tableLabel}>
					<IconLayoutList className="size-4" />
				</ToggleGroupItem>
			</ToggleGroup>
		</div>
	);
}

type TeamMemberPresentationProps = {
	employees: ManagedEmployeeWithPresence[];
	youLabel: string;
	noBalanceLabel: string;
	workBalanceLabel: string;
	historyLabel: string;
	primaryManagerLabel: string;
};

function TeamMemberCards({
	employees,
	youLabel,
	noBalanceLabel,
	workBalanceLabel,
	historyLabel,
	primaryManagerLabel,
}: TeamMemberPresentationProps) {
	const { t } = useTranslate();
	return (
		<div className="card-grid [--card-grid-min:19rem]">
			{employees.map((employee) => (
				// The name is the link, stretched over the card, so the balance badge
				// can be its own control (#996).
				<Card
					key={employee.id}
					className="group relative h-full min-w-0 py-0 shadow-none focus-within:border-ring hover:border-primary/40"
				>
					<CardContent className="p-3">
						<div className="flex items-center gap-3">
							<UserAvatar
								image={employee.user.image}
								seed={employee.user.id}
								name={employee.user.name}
								clockStatus={employee.clockStatus ?? "unknown"}
								size="md"
							/>
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-1.5">
									<h2 className="min-w-0 break-words text-sm font-semibold">
										<Link
											href={`/settings/employees/${employee.id}`}
											className="after:absolute after:inset-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
										>
											{employee.user.name}
										</Link>
									</h2>
									{employee.isPrimaryManager && (
										<IconUserCheck
											className="size-3.5 shrink-0 text-primary"
											title={primaryManagerLabel}
										/>
									)}
									<YouBadge show={employee.isCurrentUser} label={youLabel} />
								</div>
								<p className="break-all text-sm text-muted-foreground">{employee.user.email}</p>
								{employee.position && (
									<p className="break-words text-sm text-muted-foreground">{employee.position}</p>
								)}
								<EmployeeActivityText
									lastActivityAt={employee.lastActivityAt}
									lastActivityUtcOffsetMinutes={employee.lastActivityUtcOffsetMinutes}
									breakStartedAt={employee.breakStartedAt}
									breakStartedZone={employee.breakStartedZone}
								/>
							</div>
						</div>
						<div className="mt-2 flex items-start justify-between gap-2">
							<div className="flex min-w-0 flex-wrap gap-1">
								{employee.team && (
									<Badge variant="secondary" className="text-xs font-normal">
										{employee.team.name}
									</Badge>
								)}
								<ExternalContractorBadge
									engagementKind={employee.engagementKind}
									className="font-normal"
								/>
								<TimeBalanceBadge
									employee={employee}
									noBalanceLabel={noBalanceLabel}
									workBalanceLabel={workBalanceLabel}
									historyLabel={historyLabel}
								/>
								{employee.isFormer && (
									<FormerEmployeeBadge since={employee.formerSince} className="font-normal" />
								)}
								{!employee.isFormer && (
									<Badge variant="outline" className="font-normal">
										{t("common:formerEmployees.current", "Current")}
									</Badge>
								)}
								<Badge variant="outline" className="text-xs font-normal">
									{employee.role}
								</Badge>
							</div>
							<IconArrowRight
								className="size-4 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
						</div>
					</CardContent>
				</Card>
			))}
		</div>
	);
}

function TeamMembersTable({
	employees,
	youLabel,
	noBalanceLabel,
	workBalanceLabel,
	historyLabel,
	primaryManagerLabel,
}: TeamMemberPresentationProps) {
	const { t } = useTranslate();
	const [sorting, setSorting] = useState<SortingState>([]);
	const columns = useMemo<ColumnDef<typeof teamTableFeatures, ManagedEmployeeWithPresence>[]>(
		() => [
			{
				accessorKey: "user.name",
				header: t("team.table.employee", "Employee"),
				enableSorting: false,
				cell: ({ row }) => (
					<Link
						href={`/settings/employees/${row.original.id}`}
						className="flex items-center gap-3 hover:underline"
					>
						<UserAvatar
							image={row.original.user.image}
							seed={row.original.user.id}
							name={row.original.user.name}
							clockStatus={row.original.clockStatus ?? "unknown"}
							size="sm"
						/>
						<div>
							<div className="flex items-center gap-1.5 font-medium">
								{row.original.user.name}
								{row.original.isPrimaryManager && (
									<IconUserCheck className="size-4 text-primary" title={primaryManagerLabel} />
								)}
								<YouBadge show={row.original.isCurrentUser} label={youLabel} />
								<ExternalContractorBadge engagementKind={row.original.engagementKind} />
							</div>
							<div className="text-sm text-muted-foreground">{row.original.user.email}</div>
							<EmployeeActivityText
								lastActivityAt={row.original.lastActivityAt}
								lastActivityUtcOffsetMinutes={row.original.lastActivityUtcOffsetMinutes}
								breakStartedAt={row.original.breakStartedAt}
								breakStartedZone={row.original.breakStartedZone}
							/>
						</div>
					</Link>
				),
			},
			{
				accessorKey: "position",
				header: t("team.table.position", "Position"),
				enableSorting: false,
				// A long position wraps, so the table keeps fitting its card.
				cell: ({ row }) => (
					<span className="block min-w-32 whitespace-normal">{row.original.position || "—"}</span>
				),
			},
			{
				accessorKey: "team.name",
				header: t("team.table.team", "Team"),
				enableSorting: false,
				cell: ({ row }) =>
					row.original.team ? <Badge variant="secondary">{row.original.team.name}</Badge> : "—",
			},
			{
				id: "timeBalance",
				header: ({ column }) => {
					const sorted = column.getIsSorted();
					const directionLabel =
						sorted === "asc"
							? t("team.table.sort.ascending", "ascending")
							: sorted === "desc"
								? t("team.table.sort.descending", "descending")
								: null;
					const SortIcon =
						sorted === "asc" ? IconArrowUp : sorted === "desc" ? IconArrowDown : IconArrowsSort;
					return (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="-ml-2 h-8 gap-1 px-2 font-medium hover:bg-transparent"
							onClick={column.getToggleSortingHandler()}
							aria-label={
								directionLabel ? `${workBalanceLabel} (${directionLabel})` : workBalanceLabel
							}
						>
							<span>{workBalanceLabel}</span>
							<SortIcon className="size-4 text-muted-foreground" aria-hidden="true" />
						</Button>
					);
				},
				accessorFn: (row) => row.timeBalance?.balanceMinutes ?? 0,
				sortDescFirst: false,
				cell: ({ row }) => (
					<TimeBalanceBadge
						employee={row.original}
						noBalanceLabel={noBalanceLabel}
						workBalanceLabel={workBalanceLabel}
						historyLabel={historyLabel}
					/>
				),
			},
			{
				accessorKey: "role",
				header: t("team.table.role", "Role"),
				enableSorting: false,
				cell: ({ row }) => (
					<Badge
						variant={
							row.original.role === "admin"
								? "default"
								: row.original.role === "manager"
									? "secondary"
									: "outline"
						}
					>
						{row.original.role}
					</Badge>
				),
			},
			{
				accessorKey: "isFormer",
				header: t("team.table.status", "Status"),
				enableSorting: false,
				cell: ({ row }) =>
					row.original.isFormer ? (
						<FormerEmployeeBadge since={row.original.formerSince} className="text-sm" />
					) : (
						<Badge variant="default">{t("common:formerEmployees.current", "Current")}</Badge>
					),
			},
		],
		[t, primaryManagerLabel, youLabel, workBalanceLabel, noBalanceLabel, historyLabel],
	);
	const table = useTable({
		features: teamTableFeatures,
		data: employees,
		columns,
		onSortingChange: setSorting,
		state: { sorting },
		initialState: { pagination: { pageIndex: 0, pageSize: 10 } },
	});

	return (
		<div className="space-y-4">
			<section
				className="overflow-x-auto rounded-md border"
				aria-label={t("team.table.region", "Team members table")}
			>
				<Table mobileLayout="stacked" className="min-w-[760px]">
					<TableHeader>
						{table.getHeaderGroups().map((headerGroup) => (
							<TableRow key={headerGroup.id}>
								{headerGroup.headers.map((header) => (
									<TableHead
										key={header.id}
										aria-sort={
											header.column.getCanSort()
												? header.column.getIsSorted() === "asc"
													? "ascending"
													: header.column.getIsSorted() === "desc"
														? "descending"
														: "none"
												: undefined
										}
									>
										{header.isPlaceholder
											? null
											: flexRender(header.column.columnDef.header, header.getContext())}
									</TableHead>
								))}
							</TableRow>
						))}
					</TableHeader>
					<TableBody>
						{table.getRowModel().rows.map((row) => (
							<TableRow key={row.id}>
								{row.getVisibleCells().map((cell) => (
									<TableCell key={cell.id}>
										{flexRender(cell.column.columnDef.cell, cell.getContext())}
									</TableCell>
								))}
							</TableRow>
						))}
					</TableBody>
				</Table>
			</section>

			{table.getPageCount() > 1 && (
				<div className="flex flex-wrap items-center justify-between gap-3">
					<p className="text-sm text-muted-foreground">
						{t("team.pagination.showing", "Showing {from} to {to} of {total}", {
							from: table.state.pagination.pageIndex * table.state.pagination.pageSize + 1,
							to: Math.min(
								(table.state.pagination.pageIndex + 1) * table.state.pagination.pageSize,
								employees.length,
							),
							total: employees.length,
						})}
					</p>
					<div className="flex items-center gap-2">
						<Button
							variant="outline"
							size="sm"
							onClick={() => table.previousPage()}
							disabled={!table.getCanPreviousPage()}
						>
							{t("team.pagination.previous", "Previous")}
						</Button>
						<Button
							variant="outline"
							size="sm"
							onClick={() => table.nextPage()}
							disabled={!table.getCanNextPage()}
						>
							{t("team.pagination.next", "Next")}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}

function NoTeamMemberResults({
	title,
	description,
	clearLabel,
	onClear,
}: {
	title: string;
	description: string;
	clearLabel: string;
	onClear: () => void;
}) {
	return (
		<Card className="border-dashed">
			<CardContent className="flex flex-col items-center justify-center py-12 text-center">
				<IconSearch className="size-8 text-muted-foreground" />
				<h2 className="mt-4 font-semibold">{title}</h2>
				<p className="mt-1 text-sm text-muted-foreground">{description}</p>
				<Button variant="ghost" size="sm" className="mt-4" onClick={onClear}>
					{clearLabel}
				</Button>
			</CardContent>
		</Card>
	);
}
