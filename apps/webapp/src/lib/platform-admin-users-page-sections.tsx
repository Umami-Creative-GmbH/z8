import { IconBan, IconCheck, IconDevices, IconSearch, IconUser } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { DateTime } from "luxon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
import type { PlatformUser } from "@/lib/effect/services/platform-admin.service";

const USER_LOADING_ROW_KEYS = ["loading-1", "loading-2", "loading-3", "loading-4", "loading-5"];

export type UserStatusFilter = "all" | "active" | "banned";

function getRedactedUserLabel(userId: string): string {
	return `User ${
		userId
			.replace(/^usr_/, "")
			.replace(/[^a-zA-Z0-9]/g, "")
			.slice(0, 6) || "redacted"
	}`;
}

export function PlatformAdminUsersPageHeader() {
	const { t } = useTranslate();

	return (
		<div className="space-y-2">
			<h1 className="text-2xl font-semibold tracking-tight">
				{t("admin:admin.users.title", "User Management")}
			</h1>
			<p className="text-sm font-medium text-primary">
				{t("admin:admin.users.platformAuthority", "Platform administrator · All organizations")}
			</p>
			<p className="text-muted-foreground">
				{t("admin:admin.users.description", "View and manage all users on the platform")}
			</p>
		</div>
	);
}

export function PlatformAdminUserFilters({
	search,
	status,
	onFilterChange,
}: {
	search: string;
	status: UserStatusFilter;
	onFilterChange: (search: string, status: UserStatusFilter) => void;
}) {
	const { t } = useTranslate();

	return (
		<div className="flex flex-col gap-4 sm:flex-row">
			<div className="relative flex-1">
				<IconSearch
					className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
					aria-hidden="true"
				/>
				<Input
					aria-label={t("admin:admin.users.searchLabel", "Search users by email")}
					placeholder={t("admin:admin.users.searchEmailPlaceholder", "Search by email…")}
					name="search"
					autoComplete="off"
					value={search}
					onChange={(event) => onFilterChange(event.target.value, status)}
					className="pl-9"
				/>
			</div>
			<Select
				value={status}
				onValueChange={(value) => onFilterChange(search, value as UserStatusFilter)}
			>
				<SelectTrigger aria-label={t("common.status", "Status")} className="w-full sm:w-40">
					<SelectValue placeholder={t("common.status", "Status")} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="all">
						{t("admin:admin.users.filters.allUsers", "All Users")}
					</SelectItem>
					<SelectItem value="active">{t("common.active", "Active")}</SelectItem>
					<SelectItem value="banned">{t("admin:admin.users.filters.banned", "Banned")}</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}

export function PlatformAdminUsersTable({
	users,
	isLoading,
	isPending,
	onViewSessions,
	onUnban,
	onOpenBan,
}: {
	users: PlatformUser[];
	isLoading: boolean;
	isPending: boolean;
	onViewSessions: (user: PlatformUser) => void;
	onUnban: (user: PlatformUser) => void;
	onOpenBan: (user: PlatformUser) => void;
}) {
	const { t } = useTranslate();

	return (
		<Card>
			<CardContent className="p-0">
				{isLoading ? (
					<div className="p-6 space-y-3">
						{USER_LOADING_ROW_KEYS.map((key) => (
							<Skeleton key={key} className="h-14 w-full rounded-lg" />
						))}
					</div>
				) : (
					<Table mobileLayout="stacked">
						<TableHeader>
							<TableRow>
								<TableHead>{t("admin:admin.users.table.user", "User")}</TableHead>
								<TableHead>{t("admin:admin.users.table.organizations", "Organizations")}</TableHead>
								<TableHead>{t("admin:admin.users.table.role", "Role")}</TableHead>
								<TableHead>{t("common.status", "Status")}</TableHead>
								<TableHead>{t("admin:admin.users.table.created", "Created")}</TableHead>
								<TableHead className="text-right">{t("common.actions", "Actions")}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{users.length === 0 ? (
								<TableRow>
									<TableCell colSpan={6} className="text-center text-muted-foreground">
										{t("admin:admin.users.table.noUsersFound", "No users found")}
									</TableCell>
								</TableRow>
							) : (
								users.map((user) => (
									<PlatformAdminUserTableRow
										key={user.id}
										user={user}
										isPending={isPending}
										onViewSessions={onViewSessions}
										onUnban={onUnban}
										onOpenBan={onOpenBan}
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

function PlatformAdminUserTableRow({
	user,
	isPending,
	onViewSessions,
	onUnban,
	onOpenBan,
}: {
	user: PlatformUser;
	isPending: boolean;
	onViewSessions: (user: PlatformUser) => void;
	onUnban: (user: PlatformUser) => void;
	onOpenBan: (user: PlatformUser) => void;
}) {
	const { t } = useTranslate();

	return (
		<TableRow>
			<TableCell>
				<div className="flex items-center gap-3">
					<div className="size-8 rounded-full bg-muted flex items-center justify-center">
						<IconUser className="size-4" aria-hidden="true" />
					</div>
					<div>
						<div className="font-medium">{getRedactedUserLabel(user.id)}</div>
						<div className="break-all text-sm text-muted-foreground">{user.email}</div>
					</div>
				</div>
			</TableCell>
			<TableCell>
				{user.organizations.length > 0 ? (
					<div className="flex flex-wrap gap-1.5">
						{user.organizations.map((org) => (
							<Badge
								key={org.id}
								variant="outline"
								className="max-w-full flex-wrap gap-x-1 gap-y-0.5 font-normal"
							>
								<span>{org.name}</span>
								<span className="text-muted-foreground">·</span>
								<span className="whitespace-nowrap text-muted-foreground">{org.role}</span>
							</Badge>
						))}
					</div>
				) : (
					<span className="text-sm text-muted-foreground">
						{t("admin:admin.users.table.noOrganizations", "No organizations")}
					</span>
				)}
			</TableCell>
			<TableCell>
				{user.role === "admin" ? (
					<Badge variant="default">{t("admin:admin.users.badges.admin", "Admin")}</Badge>
				) : (
					<Badge variant="secondary">{t("admin:admin.users.badges.user", "User")}</Badge>
				)}
			</TableCell>
			<TableCell>
				{user.banned ? (
					<div>
						<Badge variant="destructive">{t("admin:admin.users.badges.banned", "Banned")}</Badge>
						{user.banExpires && (
							<div className="text-xs text-muted-foreground mt-1">
								{t("admin:admin.users.badges.banExpiresUntil", "Until {date}", {
									date: DateTime.fromJSDate(user.banExpires).toLocaleString(DateTime.DATE_SHORT),
								})}
							</div>
						)}
					</div>
				) : (
					<Badge variant="outline" className="text-foreground">
						<IconCheck className="size-3 mr-1" aria-hidden="true" />
						{t("common.active", "Active")}
					</Badge>
				)}
			</TableCell>
			<TableCell>{DateTime.fromJSDate(user.createdAt).toLocaleString(DateTime.DATE_MED)}</TableCell>
			<TableCell className="text-right">
				<div className="flex justify-end gap-2">
					<Button
						variant="ghost"
						size="sm"
						onClick={() => onViewSessions(user)}
						aria-label={t(
							"admin:admin.users.inspectAccountSessions",
							"Inspect sessions for {email}",
							{ email: user.email },
						)}
						disabled={isPending}
					>
						<IconDevices className="size-4" aria-hidden="true" />
					</Button>
					{user.banned ? (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onUnban(user)}
							disabled={isPending}
							aria-label={t("admin:admin.users.unbanAccount", "Unban {email}", {
								email: user.email,
							})}
						>
							<IconCheck className="size-4" aria-hidden="true" />
						</Button>
					) : (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onOpenBan(user)}
							disabled={isPending || user.role === "admin"}
							aria-label={t("admin:admin.users.banAccount", "Ban {email}", { email: user.email })}
						>
							<IconBan className="size-4" aria-hidden="true" />
						</Button>
					)}
				</div>
			</TableCell>
		</TableRow>
	);
}

export function PlatformAdminUsersPagination({
	page,
	total,
	totalPages,
	pageSize,
	onPageChange,
}: {
	page: number;
	total: number;
	totalPages: number;
	pageSize: number;
	onPageChange: (page: number) => void;
}) {
	const { t } = useTranslate();

	return (
		<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
			<p className="text-sm text-muted-foreground">
				{t("admin:admin.users.pagination.showing", "Showing {from} to {to} of {total} users", {
					from: total === 0 ? 0 : Math.min((page - 1) * pageSize + 1, total),
					to: Math.min(page * pageSize, total),
					total,
				})}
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
