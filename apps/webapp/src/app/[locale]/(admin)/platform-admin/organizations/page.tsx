"use client";

import {
	IconAlertTriangle,
	IconBuilding,
	IconCheck,
	IconPlayerPause,
	IconPlayerPlay,
	IconSearch,
	IconTrash,
	IconUsers,
} from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { DateTime } from "luxon";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isAccountBanned } from "@/lib/auth/account-ban";
import { useSession } from "@/lib/auth-client";
import type { PlatformOrganization } from "@/lib/effect/services/platform-admin.service";
import { Link, useRouter } from "@/navigation";
import { listOrganizationsAction } from "./actions";
import { OrganizationWorkflowDialog } from "./organization-workflow-dialog";
import {
	getInitialOrganizationsState,
	getOrganizationStatusFilter,
	type OrganizationStatusFilter,
	organizationsReducer,
} from "./state";
import {
	type OrganizationActivation,
	type OrganizationDraft,
	useOrganizationCommands,
} from "./use-organization-commands";

const PAGE_SIZE = 20;
const LOADING_ROW_KEYS = ["loading-1", "loading-2", "loading-3", "loading-4", "loading-5"];

export default function OrganizationsPage() {
	return (
		<Suspense fallback={<OrganizationsPageSkeleton />}>
			<OrganizationsPageBody />
		</Suspense>
	);
}

function OrganizationsPageSkeleton() {
	const { t } = useTranslate();
	return (
		<div className="space-y-8">
			<OrganizationsHeader t={t} />
			<div className="flex flex-col gap-4 sm:flex-row">
				<Skeleton className="h-10 flex-1" />
				<Skeleton className="h-10 w-full sm:w-40" />
			</div>
			<Card>
				<CardContent className="space-y-3 p-6">
					{LOADING_ROW_KEYS.map((key) => (
						<Skeleton key={key} className="h-14 w-full rounded-lg" />
					))}
				</CardContent>
			</Card>
		</div>
	);
}

function OrganizationsPageBody() {
	const searchParams = useSearchParams();
	const initialSearch = searchParams.get("search") ?? "";
	const initialStatus = getOrganizationStatusFilter(searchParams.get("status"));
	const session = useSession();
	const actor = session.data?.user;
	const loginId = session.data?.session.id;
	const sessionId =
		!session.isPending && actor?.role === "admin" && !isAccountBanned(actor) ? loginId : undefined;
	const actorScope = JSON.stringify([
		actor?.id,
		loginId,
		session.data?.session.activeOrganizationId,
		sessionId,
		session.isPending,
	]);

	return (
		<OrganizationsPageContent
			key={actorScope}
			actorScope={actorScope}
			sessionId={sessionId}
			sessionPending={session.isPending}
			initialSearch={initialSearch}
			initialStatus={initialStatus}
		/>
	);
}

function OrganizationsPageContent({
	initialSearch,
	initialStatus,
	actorScope,
	sessionId,
	sessionPending,
}: {
	initialSearch: string;
	initialStatus: OrganizationStatusFilter;
	actorScope: string;
	sessionId: string | undefined;
	sessionPending: boolean;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const queryClient = useQueryClient();

	const [state, dispatch] = useReducer(
		organizationsReducer,
		{ search: initialSearch, status: initialStatus },
		getInitialOrganizationsState,
	);
	const { page, search, status } = state;
	type Selection = {
		organization: PlatformOrganization;
		mode: "suspend" | "delete";
	} | null;
	const [selection, setSelection] = useReducer((_: Selection, next: Selection) => next, null);
	const [commandError, setCommandError] = useState<string | null>(null);
	useEffect(() => {
		dispatch({ type: "filtersChanged", search: initialSearch, status: initialStatus });
	}, [initialSearch, initialStatus]);

	const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
	const listScope = ["admin-organizations", actorScope] as const;

	const {
		data: listResult,
		error,
		isError,
		isLoading,
		isFetching,
		refetch,
	} = useQuery({
		queryKey: [...listScope, search, status, page],
		enabled: !!sessionId,
		queryFn: async ({ queryKey }) => {
			if (!sessionId) throw new Error("Platform session required");
			const result = await listOrganizationsAction({ search, status }, page, PAGE_SIZE, sessionId);
			if (!result.success) {
				if (result.code !== "AuthorizationError" && result.code !== "AuthenticationError") {
					throw new Error(result.error);
				}
				// A session refusal covers every cached filter, including reads still in flight.
				await queryClient.cancelQueries({
					queryKey: listScope,
					predicate: (query) => query.queryKey !== queryKey,
				});
				queryClient.setQueriesData({ queryKey: listScope }, () => result);
			}
			return result;
		},
		retry: false,
	});

	const accessRefused = listResult?.success === false;
	const data = sessionId && listResult?.success ? listResult.data : undefined;
	const organizations = data?.data ?? [];
	const targetSnapshot = JSON.stringify(
		organizations.map((org) => [org.id, org.name, org.isSuspended, org.deletedAt]),
	);
	const commands = useOrganizationCommands(
		accessRefused ? undefined : sessionId,
		JSON.stringify([search, status, page, targetSnapshot]),
	);
	const isPending = !!commands.pending;
	const loadErrorMessage =
		error instanceof Error ? error.message : accessRefused ? listResult.error : null;
	const total = data?.total ?? 0;
	const suspendOrganizationLabel = t(
		"admin:admin.organizations.actions.suspend",
		"Suspend organization",
	);
	const reactivateOrganizationLabel = t(
		"admin:admin.organizations.actions.reactivate",
		"Reactivate organization",
	);
	const deleteOrganizationLabel = t(
		"admin:admin.organizations.actions.delete",
		"Delete organization",
	);

	// Debounced search with immediate status change
	const handleFilterChange = (newSearch: string, newStatus: OrganizationStatusFilter) => {
		// Clear any pending search timeout
		if (searchTimeoutRef.current) {
			clearTimeout(searchTimeoutRef.current);
		}

		dispatch({ type: "filtersChanged", search: newSearch, status: newStatus });

		// If only status changed, fetch immediately
		if (newStatus !== status) {
			const params = new URLSearchParams();
			if (newSearch) params.set("search", newSearch);
			if (newStatus !== "all") params.set("status", newStatus);
			router.push(`/platform-admin/organizations?${params.toString()}`);
			return;
		}

		// Debounce search input (300ms)
		searchTimeoutRef.current = setTimeout(() => {
			const params = new URLSearchParams();
			if (newSearch) params.set("search", newSearch);
			if (newStatus !== "all") params.set("status", newStatus);
			router.push(`/platform-admin/organizations?${params.toString()}`);
		}, 300);
	};

	// Cleanup timeout on unmount
	useEffect(() => {
		return () => {
			if (searchTimeoutRef.current) {
				clearTimeout(searchTimeoutRef.current);
			}
		};
	}, []);

	const onSuccess = async (activation: OrganizationActivation, draft?: OrganizationDraft) => {
		if (activation.current()) {
			toast.success(
				activation.mode === "suspend"
					? t(
							"admin:admin.organizations.toasts.suspended",
							'Organization "{name}" has been suspended',
							{ name: activation.organization.name },
						)
					: activation.mode === "unsuspend"
						? t(
								"admin:admin.organizations.toasts.unsuspended",
								'Organization "{name}" has been unsuspended',
								{ name: activation.organization.name },
							)
						: draft?.immediate
							? t(
									"admin:admin.organizations.toasts.deletedImmediate",
									'Organization "{name}" has been scheduled for immediate deletion',
									{ name: activation.organization.name },
								)
							: t(
									"admin:admin.organizations.toasts.deletedGracePeriod",
									'Organization "{name}" has been scheduled for deletion in 5 days',
									{ name: activation.organization.name },
								),
			);
			setSelection(null);
			await queryClient.invalidateQueries({ queryKey: listScope });
		}
	};
	const handleUnsuspend = (organization: PlatformOrganization) => {
		const activation = commands.reserve(organization, "unsuspend");
		if (!activation) return;
		setCommandError(null);
		void commands.run(async () => {
			try {
				const result = await commands.execute(activation, {
					reason: "",
					confirmation: "",
					immediate: false,
					skipNotification: false,
				});
				if (!result) return;
				if (result.success) await onSuccess(activation);
				else if (activation.current()) setCommandError(result.error);
			} catch {
				if (activation.current())
					setCommandError(
						t(
							"admin:admin.organizations.commandError",
							"The request could not be completed. Check the organization state before retrying.",
						),
					);
			}
		}, activation.release);
	};
	useEffect(() => {
		if (accessRefused) {
			if (selection) setSelection(null);
			return;
		}
		if (!data || isPending) return;
		const lastPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
		if (page > lastPage) dispatch({ type: "pageChanged", page: lastPage });
		if (
			selection &&
			!data.data.some(
				(org) =>
					org.id === selection.organization.id &&
					org.name === selection.organization.name &&
					org.isSuspended === selection.organization.isSuspended &&
					!org.deletedAt,
			)
		)
			setSelection(null);
	}, [accessRefused, data, page, isPending, selection]);

	const totalPages = Math.ceil(total / PAGE_SIZE);

	return (
		<div className="min-w-0 space-y-6">
			<OrganizationsHeader t={t} />
			{!commands.allowed && (
				<p role="status" className="text-sm text-muted-foreground">
					{t(
						"admin:admin.organizations.accessRequired",
						"An active platform administrator session is required.",
					)}
				</p>
			)}
			<OrganizationsFilters
				t={t}
				search={search}
				status={status}
				onFilterChange={handleFilterChange}
			/>
			{(isError || accessRefused) && (
				<div
					role="alert"
					className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 p-4 text-sm"
				>
					<div>
						<p className="font-medium">
							{t("admin:admin.organizations.table.loadErrorTitle", "Unable to load organizations")}
						</p>
						{loadErrorMessage && <p className="text-muted-foreground">{loadErrorMessage}</p>}
					</div>
					<Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			)}
			{commands.allowed && commands.pending && (
				<p role="status" className="text-sm font-medium">
					{t("admin:admin.organizations.pendingTarget", 'Processing organization "{name}"…', {
						name: commands.pending.organization.name,
					})}
				</p>
			)}
			{commands.allowed && commandError && (
				<p role="alert" className="text-sm text-destructive">
					{commandError}
				</p>
			)}
			<OrganizationsTable
				t={t}
				organizations={organizations}
				isLoading={isLoading || sessionPending}
				isError={(isError && !data) || !commands.allowed}
				isPending={isPending || !commands.allowed}
				onUnsuspend={handleUnsuspend}
				onOpenSuspend={(organization) => {
					if (!commands.isReserved()) setSelection({ organization, mode: "suspend" });
				}}
				onOpenDelete={(organization) => {
					if (!commands.isReserved()) setSelection({ organization, mode: "delete" });
				}}
				suspendOrganizationLabel={suspendOrganizationLabel}
				reactivateOrganizationLabel={reactivateOrganizationLabel}
				deleteOrganizationLabel={deleteOrganizationLabel}
			/>
			{data && (
				<OrganizationsPagination
					t={t}
					page={page}
					total={total}
					totalPages={totalPages}
					onPageChange={(nextPage) => dispatch({ type: "pageChanged", page: nextPage })}
				/>
			)}
			{commands.allowed && selection && (
				<OrganizationWorkflowDialog
					key={selection.mode + selection.organization.id + selection.organization.name}
					organization={selection.organization}
					mode={selection.mode}
					commands={commands}
					onClose={() => {
						if (!commands.isReserved()) setSelection(null);
					}}
					onSuccess={onSuccess}
				/>
			)}
		</div>
	);
}

type TFunction = ReturnType<typeof useTranslate>["t"];

function OrganizationsHeader({ t }: { t: TFunction }) {
	return (
		<PageHeader
			title={t("admin:admin.organizations.title", "Organization Management")}
			scope={t(
				"admin:admin.organizations.globalScope",
				"Platform administration · All organizations",
			)}
			description={t(
				"admin:admin.organizations.description",
				"View and manage all organizations on the platform",
			)}
		/>
	);
}

function OrganizationsFilters({
	t,
	search,
	status,
	onFilterChange,
}: {
	t: TFunction;
	search: string;
	status: OrganizationStatusFilter;
	onFilterChange: (search: string, status: OrganizationStatusFilter) => void;
}) {
	return (
		<div className="flex flex-col gap-4 sm:flex-row">
			<div className="relative flex-1">
				<IconSearch
					className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
					aria-hidden="true"
				/>
				<Input
					aria-label={t("admin:admin.organizations.searchLabel", "Search organizations")}
					placeholder={t("admin:admin.organizations.searchPlaceholder", "Search by name or slug…")}
					name="search"
					autoComplete="off"
					value={search}
					onChange={(e) => onFilterChange(e.target.value, status)}
					className="pl-9"
				/>
			</div>
			<Select
				value={status}
				onValueChange={(value) => onFilterChange(search, value as OrganizationStatusFilter)}
			>
				<SelectTrigger aria-label={t("common.status", "Status")} className="w-full sm:w-48">
					<SelectValue placeholder={t("common.status", "Status")} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="all">{t("admin:admin.organizations.filters.all", "All")}</SelectItem>
					<SelectItem value="active">{t("common.active", "Active")}</SelectItem>
					<SelectItem value="suspended">
						{t("admin:admin.organizations.filters.suspended", "Suspended")}
					</SelectItem>
					<SelectItem value="deleted">
						{t("admin:admin.organizations.filters.deleted", "Deleted")}
					</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}

function OrganizationsTable({
	t,
	organizations,
	isLoading,
	isError,
	isPending,
	onUnsuspend,
	onOpenSuspend,
	onOpenDelete,
	suspendOrganizationLabel,
	reactivateOrganizationLabel,
	deleteOrganizationLabel,
}: {
	t: TFunction;
	organizations: PlatformOrganization[];
	isLoading: boolean;
	isError: boolean;
	isPending: boolean;
	onUnsuspend: (organization: PlatformOrganization) => void;
	onOpenSuspend: (organization: PlatformOrganization) => void;
	onOpenDelete: (organization: PlatformOrganization) => void;
	suspendOrganizationLabel: string;
	reactivateOrganizationLabel: string;
	deleteOrganizationLabel: string;
}) {
	return (
		<Card>
			<CardContent className="p-0">
				{isLoading ? (
					<div className="p-6 space-y-3">
						{LOADING_ROW_KEYS.map((key) => (
							<Skeleton key={key} className="h-14 w-full rounded-lg" />
						))}
					</div>
				) : isError ? null : (
					<Table mobileLayout="stacked">
						<TableHeader>
							<TableRow>
								<TableHead>
									{t("admin:admin.organizations.table.organization", "Organization")}
								</TableHead>
								<TableHead>{t("admin:admin.organizations.table.employees", "Employees")}</TableHead>
								<TableHead>{t("admin:admin.organizations.table.members", "Members")}</TableHead>
								<TableHead>{t("common.status", "Status")}</TableHead>
								<TableHead>{t("admin:admin.organizations.table.created", "Created")}</TableHead>
								<TableHead className="text-right">{t("common.actions", "Actions")}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{organizations.length === 0 ? (
								<TableRow>
									<TableCell colSpan={6} className="text-center text-muted-foreground">
										{t(
											"admin:admin.organizations.table.noOrganizationsFound",
											"No organizations found",
										)}
									</TableCell>
								</TableRow>
							) : (
								organizations.map((organization) => (
									<OrganizationTableRow
										key={organization.id}
										t={t}
										organization={organization}
										isPending={isPending}
										onUnsuspend={onUnsuspend}
										onOpenSuspend={onOpenSuspend}
										onOpenDelete={onOpenDelete}
										suspendOrganizationLabel={suspendOrganizationLabel}
										reactivateOrganizationLabel={reactivateOrganizationLabel}
										deleteOrganizationLabel={deleteOrganizationLabel}
									/>
								))
							)}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}

function OrganizationTableRow({
	t,
	organization,
	isPending,
	onUnsuspend,
	onOpenSuspend,
	onOpenDelete,
	suspendOrganizationLabel,
	reactivateOrganizationLabel,
	deleteOrganizationLabel,
}: {
	t: TFunction;
	organization: PlatformOrganization;
	isPending: boolean;
	onUnsuspend: (organization: PlatformOrganization) => void;
	onOpenSuspend: (organization: PlatformOrganization) => void;
	onOpenDelete: (organization: PlatformOrganization) => void;
	suspendOrganizationLabel: string;
	reactivateOrganizationLabel: string;
	deleteOrganizationLabel: string;
}) {
	const usersHref = `/platform-admin/users?organizationId=${encodeURIComponent(organization.id)}`;

	return (
		<TableRow>
			<TableCell>
				<div className="flex items-center gap-3">
					<div className="size-8 rounded bg-muted flex items-center justify-center">
						{organization.logo ? (
							<img
								src={organization.logo}
								alt={organization.name}
								width={32}
								height={32}
								className="size-8 rounded"
							/>
						) : (
							<IconBuilding className="size-4" aria-hidden="true" />
						)}
					</div>
					<div>
						<Link
							href={usersHref}
							className="break-words font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring"
						>
							{organization.name}
						</Link>
						<div className="text-sm text-muted-foreground">{organization.slug}</div>
					</div>
				</div>
			</TableCell>
			<TableCell>
				<div className="flex items-center gap-1">
					<IconUsers className="size-4 text-muted-foreground" aria-hidden="true" />
					{organization.employeeCount}
				</div>
			</TableCell>
			<TableCell>
				<Link href={usersHref} className="hover:underline">
					{organization.memberCount}
				</Link>
			</TableCell>
			<TableCell>
				<OrganizationStatusBadge t={t} organization={organization} />
			</TableCell>
			<TableCell>
				{DateTime.fromJSDate(organization.createdAt).toLocaleString(DateTime.DATE_MED)}
			</TableCell>
			<TableCell className="text-right">
				<OrganizationRowActions
					organization={organization}
					isPending={isPending}
					onUnsuspend={onUnsuspend}
					onOpenSuspend={onOpenSuspend}
					onOpenDelete={onOpenDelete}
					suspendOrganizationLabel={suspendOrganizationLabel}
					reactivateOrganizationLabel={reactivateOrganizationLabel}
					deleteOrganizationLabel={deleteOrganizationLabel}
				/>
			</TableCell>
		</TableRow>
	);
}

function OrganizationStatusBadge({
	t,
	organization,
}: {
	t: TFunction;
	organization: PlatformOrganization;
}) {
	if (organization.deletedAt) {
		return (
			<div>
				<Badge variant="destructive">
					<IconTrash className="size-3 mr-1" aria-hidden="true" />
					{t("admin:admin.organizations.badges.deleted", "Deleted")}
				</Badge>
				<div className="text-xs text-muted-foreground mt-1">
					{DateTime.fromJSDate(organization.deletedAt).toRelative()}
				</div>
			</div>
		);
	}

	if (organization.isSuspended) {
		return (
			<div>
				<Badge variant="secondary">
					<IconAlertTriangle className="size-3 mr-1" aria-hidden="true" />
					{t("admin:admin.organizations.badges.suspended", "Suspended")}
				</Badge>
				{organization.suspendedReason && (
					<div
						className="text-sm text-muted-foreground mt-1 max-w-sm whitespace-normal break-words"
						title={organization.suspendedReason}
					>
						{organization.suspendedReason}
					</div>
				)}
			</div>
		);
	}

	return (
		<Badge variant="outline">
			<IconCheck className="size-3 mr-1" aria-hidden="true" />
			{t("common.active", "Active")}
		</Badge>
	);
}

function OrganizationRowActions({
	organization,
	isPending,
	onUnsuspend,
	onOpenSuspend,
	onOpenDelete,
	suspendOrganizationLabel,
	reactivateOrganizationLabel,
	deleteOrganizationLabel,
}: {
	organization: PlatformOrganization;
	isPending: boolean;
	onUnsuspend: (organization: PlatformOrganization) => void;
	onOpenSuspend: (organization: PlatformOrganization) => void;
	onOpenDelete: (organization: PlatformOrganization) => void;
	suspendOrganizationLabel: string;
	reactivateOrganizationLabel: string;
	deleteOrganizationLabel: string;
}) {
	if (organization.deletedAt) {
		return <div className="flex flex-wrap justify-end gap-2" />;
	}

	return (
		<div className="flex justify-end gap-2">
			{organization.isSuspended ? (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onUnsuspend(organization)}
							disabled={isPending}
							aria-label={reactivateOrganizationLabel}
						>
							<IconPlayerPlay className="size-4" aria-hidden="true" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>{reactivateOrganizationLabel}</TooltipContent>
				</Tooltip>
			) : (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							disabled={isPending}
							onClick={() => onOpenSuspend(organization)}
							aria-label={suspendOrganizationLabel}
						>
							<IconPlayerPause className="size-4" aria-hidden="true" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>{suspendOrganizationLabel}</TooltipContent>
				</Tooltip>
			)}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="ghost"
						size="sm"
						disabled={isPending}
						onClick={() => onOpenDelete(organization)}
						aria-label={deleteOrganizationLabel}
					>
						<IconTrash className="size-4" aria-hidden="true" />
					</Button>
				</TooltipTrigger>
				<TooltipContent>{deleteOrganizationLabel}</TooltipContent>
			</Tooltip>
		</div>
	);
}

function OrganizationsPagination({
	t,
	page,
	total,
	totalPages,
	onPageChange,
}: {
	t: TFunction;
	page: number;
	total: number;
	totalPages: number;
	onPageChange: (page: number) => void;
}) {
	if (totalPages <= 1) {
		return null;
	}

	return (
		<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
			<p className="text-sm text-muted-foreground">
				{t(
					"admin:admin.organizations.pagination.showing",
					"Showing {from} to {to} of {total} organizations",
					{
						from: (page - 1) * PAGE_SIZE + 1,
						to: Math.min(page * PAGE_SIZE, total),
						total,
					},
				)}
			</p>
			<div className="flex gap-2">
				<Button
					variant="outline"
					size="sm"
					onClick={() => onPageChange(page - 1)}
					disabled={page === 1}
				>
					{t("common.previous", "Previous")}
				</Button>
				<Button
					variant="outline"
					size="sm"
					onClick={() => onPageChange(page + 1)}
					disabled={page >= totalPages}
				>
					{t("common.next", "Next")}
				</Button>
			</div>
		</div>
	);
}
