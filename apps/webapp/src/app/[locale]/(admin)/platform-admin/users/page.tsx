"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/auth-client";
import type { PlatformUser } from "@/lib/effect/services/platform-admin.service";
import {
	PlatformAdminUserFilters,
	PlatformAdminUsersPageHeader,
	PlatformAdminUsersPagination,
	PlatformAdminUsersTable,
	type UserStatusFilter,
} from "@/lib/platform-admin-users-page-sections";
import { useRouter } from "@/navigation";
import {
	accountListsKey,
	isAccountAccessRefusal,
	type ReportAccountAccessRefusal,
	retireAccountLists,
} from "./account-access";
import { listUsersAction } from "./actions";
import { AccountActionPanel } from "./user-action-panel";
import {
	hasAccountCommand,
	useAccountCommandPending,
	useAccountLifetime,
} from "./user-command-lifetime";

const PAGE_SIZE = 20;

export default function UsersPage() {
	return (
		<Suspense fallback={<UsersPageLoading />}>
			<UsersPageAdmission />
		</Suspense>
	);
}

function UsersPageLoading() {
	return (
		<div className="space-y-6" aria-busy="true">
			<PlatformAdminUsersPageHeader />
			<Skeleton className="h-10 w-full" />
			<Skeleton className="h-64 w-full" />
		</div>
	);
}

function UsersPageAdmission() {
	const session = useSession();
	const params = useSearchParams();
	const { t } = useTranslate();
	if (session.isPending) return <UsersPageLoading />;
	if (session.error || session.data?.user.role !== "admin") {
		return (
			<div className="space-y-6">
				<PlatformAdminUsersPageHeader />
				<div role="alert" className="rounded-lg border p-6 space-y-3">
					<p>
						{t(
							"admin:admin.users.authorityRequired",
							"Platform administrator access is required. Organization roles do not grant platform access.",
						)}
					</p>
					<Button variant="outline" onClick={() => void session.refetch()}>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			</div>
		);
	}
	const actor = JSON.stringify([
		session.data.user.id,
		session.data.session.id,
		session.data.session.activeOrganizationId,
	]);
	return (
		<UsersPageContent
			key={JSON.stringify([actor, params.toString()])}
			actor={actor}
			arrival={params.toString()}
			actorId={session.data.user.id}
			sessionId={session.data.session.id}
		/>
	);
}

function UsersPageContent({
	actor,
	arrival,
	actorId,
	sessionId,
}: {
	actor: string;
	arrival: string;
	actorId: string;
	sessionId: string;
}) {
	const params = new URLSearchParams(arrival);
	const rawStatus = params.get("status");
	const initialStatus: UserStatusFilter =
		rawStatus === "active" || rawStatus === "banned" ? rawStatus : "all";
	const [search, setSearch] = useState(() => params.get("search") ?? "");
	const [status, setStatus] = useState(initialStatus);
	const organizationId = params.get("organizationId") ?? "";
	const parsedPage = Number(params.get("page") ?? 1);
	const [page, setPage] = useState(
		Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1,
	);
	const [selection, setSelection] = useState<{
		user: PlatformUser;
		mode: "ban" | "sessions" | "unban";
		arrival: number;
	} | null>(null);
	const nextSelection = useRef(0);
	const searchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lifetime = useAccountLifetime();
	const pending = useAccountCommandPending();
	const { t } = useTranslate();
	const router = useRouter();
	const queryClient = useQueryClient();
	const reportAccessRefusal = useCallback<ReportAccountAccessRefusal>(
		(refusal) => void retireAccountLists(queryClient, sessionId, refusal),
		[queryClient, sessionId],
	);
	const query = useQuery({
		queryKey: [...accountListsKey(sessionId), actor, search, status, organizationId, page],
		queryFn: async ({ queryKey, signal }) => {
			const result = await listUsersAction(
				{ search, status, organizationId: organizationId || undefined },
				page,
				PAGE_SIZE,
			);
			if (isAccountAccessRefusal(result)) {
				await retireAccountLists(queryClient, sessionId, result, { queryKey, signal });
			} else if (!result.success) {
				throw new Error(result.error);
			}
			return result;
		},
		retry: false,
	});
	const accessRefused = query.data?.success === false;
	const accounts = query.data?.success ? query.data.data : undefined;
	if (accessRefused && selection) setSelection(null);
	useEffect(
		() => () => {
			if (searchTimeout.current) clearTimeout(searchTimeout.current);
		},
		[],
	);
	const navigate = (nextSearch: string, nextStatus: UserStatusFilter, nextPage: number) => {
		const next = new URLSearchParams(arrival);
		next.delete("search");
		next.delete("status");
		next.delete("page");
		if (nextSearch) next.set("search", nextSearch);
		if (nextStatus !== "all") next.set("status", nextStatus);
		if (nextPage > 1) next.set("page", String(nextPage));
		router.push(`/platform-admin/users?${next.toString()}`);
	};
	const select = (user: PlatformUser, mode: "ban" | "sessions" | "unban") => {
		if (
			pending ||
			accessRefused ||
			query.isError ||
			query.isFetching ||
			(mode === "ban" && (user.role === "admin" || user.id === actorId))
		)
			return;
		setSelection({ user, mode, arrival: ++nextSelection.current });
	};
	return (
		<div className="min-w-0 space-y-6">
			<PlatformAdminUsersPageHeader />
			<section
				aria-label={t("admin:admin.users.filtersLabel", "Account filters")}
				className="rounded-xl border bg-card p-4 space-y-3"
			>
				<PlatformAdminUserFilters
					search={search}
					status={status}
					onFilterChange={(nextSearch, nextStatus) => {
						if (hasAccountCommand()) return;
						if (searchTimeout.current) clearTimeout(searchTimeout.current);
						setSelection(null);
						setSearch(nextSearch);
						setStatus(nextStatus);
						setPage(1);
						const epoch = lifetime.current;
						if (nextStatus !== status) navigate(nextSearch, nextStatus, 1);
						else
							searchTimeout.current = setTimeout(() => {
								if (epoch === lifetime.current) navigate(nextSearch, nextStatus, 1);
							}, 300);
					}}
				/>
				{organizationId && (
					<p className="text-sm break-all text-muted-foreground">
						{t("admin:admin.users.organizationFilter", "Organization filter: {organizationId}", {
							organizationId,
						})}
					</p>
				)}
			</section>
			{(accessRefused || query.isError) && (
				<div role="alert" className="rounded-lg border border-destructive/40 p-4 space-y-3">
					<p>
						{accessRefused
							? t(
									"admin:admin.users.authorityRequired",
									"Platform administrator access is required. Organization roles do not grant platform access.",
								)
							: t(
									"admin:admin.users.loadFailed",
									"Could not load accounts. Retry to check current platform access and records.",
								)}
					</p>
					{accounts && (
						<p>
							{t(
								"admin:admin.users.retainedAccounts",
								"Previously loaded accounts are shown. Actions are unavailable until a successful retry.",
							)}
						</p>
					)}
					<Button
						variant="outline"
						disabled={query.isFetching}
						onClick={() => void query.refetch()}
					>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			)}
			{!accessRefused && (!query.isError || accounts) && (
				<PlatformAdminUsersTable
					users={accounts?.data ?? []}
					isLoading={query.isLoading}
					isPending={pending || query.isError || query.isFetching}
					onViewSessions={(user) => select(user, "sessions")}
					onUnban={(user) => select(user, "unban")}
					onOpenBan={(user) => select(user, "ban")}
				/>
			)}
			{accounts && (
				<PlatformAdminUsersPagination
					page={page}
					total={accounts.total}
					totalPages={accounts.totalPages}
					pageSize={PAGE_SIZE}
					onPageChange={(nextPage) => {
						if (hasAccountCommand()) return;
						if (searchTimeout.current) clearTimeout(searchTimeout.current);
						setSelection(null);
						setPage(nextPage);
						navigate(search, status, nextPage);
					}}
				/>
			)}
			{!accessRefused && selection && (
				<AccountActionPanel
					key={selection.arrival}
					user={selection.user}
					mode={selection.mode}
					actor={actor}
					onAccessRefused={reportAccessRefusal}
					onClose={() => setSelection(null)}
				/>
			)}
		</div>
	);
}
