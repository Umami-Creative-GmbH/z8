import {
	IconAlertTriangle,
	IconBuilding,
	IconClock,
	IconCurrencyEuro,
	IconTrendingUp,
	IconUsers,
} from "@tabler/icons-react";
import { and, count, desc, eq, inArray, like, notLike } from "drizzle-orm";
import { DateTime } from "luxon";
import { connection } from "next/server";
import { getLocale } from "next-intl/server";
import { Suspense } from "react";
import { formatEuroCurrency } from "@/components/billing/format-euro-currency";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { db } from "@/db";
import { member, organization, user } from "@/db/auth-schema";
import { subscription } from "@/db/schema";
import { env } from "@/env";
import { monthlyRecurringRevenueCents } from "@/lib/billing/seat-prices";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { cn } from "@/lib/utils";
import { getTranslate } from "@/tolgee/server";
import { computeTrialConversionRate } from "./metrics";
import { SyncSeatsButton } from "./sync-seats-button";

const BILLING_STATS_LOADING_KEYS = [
	"mrr",
	"seats",
	"active",
	"past-due",
	"conversion",
	"trial",
];
const SUBSCRIPTIONS_LOADING_KEYS = ["one", "two", "three", "four", "five"];

const formatDate = (date: Date | null, locale: string) => {
	if (!date) return "—";
	return DateTime.fromJSDate(date).toLocaleString(DateTime.DATE_MED, { locale });
};

export default function AdminBillingPage() {
	return (
		<Suspense fallback={<AdminBillingPageLoading />}>
			<AdminBillingPageContent />
		</Suspense>
	);
}

async function AdminBillingPageContent() {
	// Check if billing is enabled
	if (env.BILLING_ENABLED !== "true") {
		return redirectWithLocale("/platform-admin");
	}

	const t = await getTranslate();

	return (
		<div className="space-y-10">
			{/* Page Header */}
			<div className="space-y-1">
				<h1 className="text-2xl font-semibold tracking-tight">
					{t("admin:admin.billing.title", "Billing Dashboard")}
				</h1>
				<p className="text-muted-foreground">
					{t(
						"admin:admin.billing.description",
						"Monitor subscriptions, revenue, and payment status",
					)}
				</p>
			</div>

			{/* Stats */}
			<section className="space-y-4">
				<h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
					{t("admin:admin.billing.sections.revenueMetrics", "Revenue Metrics")}
				</h2>
				<Suspense fallback={<BillingStatsLoading />}>
					<BillingStats />
				</Suspense>
			</section>

			{/* Subscriptions Table */}
			<section className="space-y-4">
				<h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
					{t(
						"admin:admin.billing.sections.recentSubscriptions",
						"Recent Subscriptions",
					)}
				</h2>
				<Suspense fallback={<SubscriptionsTableLoading />}>
					<SubscriptionsTable />
				</Suspense>
			</section>
		</div>
	);
}

interface StatCardProps {
	title: string;
	value: string | number;
	description: string;
	icon: React.ReactNode;
	variant?: "default" | "warning" | "success";
}

function StatCard({
	title,
	value,
	description,
	icon,
	variant = "default",
}: StatCardProps) {
	const variantStyles = {
		default: "hover:border-border",
		warning: "border-amber-500/30 bg-amber-500/5 hover:border-amber-500/50",
		success:
			"border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-500/50",
	};

	const iconStyles = {
		default: "bg-muted text-muted-foreground",
		warning: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
		success: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
	};

	return (
		<Card
			className={cn(
				"transition-all duration-200 hover:shadow-md dark:hover:shadow-lg dark:hover:shadow-black/20",
				variantStyles[variant],
			)}
		>
			<CardHeader className="flex flex-row items-start justify-between gap-y-0 pb-3">
				<div
					className={cn(
						"flex size-10 items-center justify-center rounded-lg",
						iconStyles[variant],
					)}
				>
					{icon}
				</div>
			</CardHeader>
			<CardContent className="space-y-1">
				<div className="text-3xl font-bold tabular-nums tracking-tight">
					{value}
				</div>
				<div className="text-sm font-medium">{title}</div>
				<p className="text-xs text-muted-foreground">{description}</p>
			</CardContent>
		</Card>
	);
}

async function BillingStats() {
	// Resolve current request time before evaluating ended trials.
	await connection();
	const now = new Date();
	// Get all subscriptions
	const [t, locale, allSubscriptions] = await Promise.all([
		getTranslate(),
		getLocale(),
		db
			.select({
				status: subscription.status,
				currentSeats: subscription.currentSeats,
				currentKioskSeats: subscription.currentKioskSeats,
				billingInterval: subscription.billingInterval,
				trialEnd: subscription.trialEnd,
			})
			.from(subscription),
	]);

	// Calculate metrics
	const activeSubscriptions = allSubscriptions.filter(
		(s) =>
			s.status === "active" ||
			s.status === "trialing" ||
			s.status === "past_due",
	);

	const totalSeats = activeSubscriptions.reduce(
		(sum, s) => sum + s.currentSeats,
		0,
	);

	// Full seats and kiosk seats at their own prices (#886).
	const mrrCents = monthlyRecurringRevenueCents(activeSubscriptions);

	// Trialing count
	const trialingCount = allSubscriptions.filter(
		(s) => s.status === "trialing",
	).length;

	// Past due count
	const pastDueCount = allSubscriptions.filter(
		(s) => s.status === "past_due",
	).length;

	const activeCount = allSubscriptions.filter(
		(s) => s.status === "active",
	).length;
	// Trial conversion rate across resolved trials (ended, converted early, or canceled)
	const conversionRate = computeTrialConversionRate(allSubscriptions, now);

	return (
		<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
			<StatCard
				title={t("admin:admin.billing.metrics.mrr", "MRR")}
				value={formatEuroCurrency(mrrCents, locale)}
				description={t(
					"admin:admin.billing.metrics.mrrDescription",
					"Monthly recurring revenue",
				)}
				icon={<IconCurrencyEuro className="size-5" aria-hidden="true" />}
				variant="success"
			/>
			<StatCard
				title={t("admin:admin.billing.metrics.licensedSeats", "Licensed Seats")}
				value={totalSeats}
				description={t(
					"admin:admin.billing.metrics.licensedSeatsDescription",
					"Across all subscriptions",
				)}
				icon={<IconUsers className="size-5" aria-hidden="true" />}
			/>
			<StatCard
				title={t(
					"admin:admin.billing.metrics.activeSubscriptions",
					"Active Subscriptions",
				)}
				value={activeSubscriptions.length}
				description={t(
					"admin:admin.billing.metrics.activeSubscriptionsDescription",
					"{trialingCount} trialing, {activeCount} paid",
					{ trialingCount, activeCount },
				)}
				icon={<IconBuilding className="size-5" aria-hidden="true" />}
			/>
			<StatCard
				title={t("admin:admin.billing.metrics.pastDue", "Past Due")}
				value={pastDueCount}
				description={t(
					"admin:admin.billing.metrics.pastDueDescription",
					"Payment issues",
				)}
				icon={<IconAlertTriangle className="size-5" aria-hidden="true" />}
				variant={pastDueCount > 0 ? "warning" : "default"}
			/>
			<StatCard
				title={t(
					"admin:admin.billing.metrics.conversionRate",
					"Conversion Rate",
				)}
				value={`${conversionRate}%`}
				description={t(
					"admin:admin.billing.metrics.conversionRateDescription",
					"Trials to paid",
				)}
				icon={<IconTrendingUp className="size-5" aria-hidden="true" />}
			/>
			<StatCard
				title={t("admin:admin.billing.metrics.trialing", "Trialing")}
				value={trialingCount}
				description={t(
					"admin:admin.billing.metrics.trialingDescription",
					"In trial period",
				)}
				icon={<IconClock className="size-5" aria-hidden="true" />}
			/>
		</div>
	);
}

function BillingStatsLoading() {
	return (
		<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
			{BILLING_STATS_LOADING_KEYS.map((key) => (
				<Card key={key}>
					<CardHeader className="pb-3">
						<Skeleton aria-hidden="true" className="size-10 rounded-lg" />
					</CardHeader>
					<CardContent className="space-y-2">
						<Skeleton aria-hidden="true" className="h-8 w-20" />
						<Skeleton aria-hidden="true" className="h-4 w-24" />
						<Skeleton aria-hidden="true" className="h-3 w-28" />
					</CardContent>
				</Card>
			))}
		</div>
	);
}

async function SubscriptionsTable() {
	const [t, locale, subscriptions] = await Promise.all([
		getTranslate(),
		getLocale(),
		db
			.select({
				id: subscription.id,
				organizationId: subscription.organizationId,
				status: subscription.status,
				currentSeats: subscription.currentSeats,
				billingInterval: subscription.billingInterval,
				trialEnd: subscription.trialEnd,
				currentPeriodEnd: subscription.currentPeriodEnd,
				createdAt: subscription.createdAt,
			})
			.from(subscription)
			.orderBy(desc(subscription.createdAt))
			.limit(50),
	]);

	const organizationIds = [
		...new Set(subscriptions.map((s) => s.organizationId)),
	];
	const [orgs, usedSeatCounts, demoUserCounts] =
		organizationIds.length > 0
			? await Promise.all([
					db
						.select({ id: organization.id, name: organization.name })
						.from(organization)
						.where(inArray(organization.id, organizationIds)),
					db
						.select({ organizationId: member.organizationId, total: count() })
						.from(member)
						.innerJoin(user, eq(user.id, member.userId))
						.where(
							and(
								inArray(member.organizationId, organizationIds),
								eq(member.status, "approved"),
								notLike(user.email, "%@demo.invalid"),
							),
						)
						.groupBy(member.organizationId),
					db
						.select({ organizationId: member.organizationId, total: count() })
						.from(member)
						.innerJoin(user, eq(user.id, member.userId))
						.where(
							and(
								inArray(member.organizationId, organizationIds),
								like(user.email, "%@demo.invalid"),
							),
						)
						.groupBy(member.organizationId),
				])
			: [[], [], []];
	const orgMap = new Map(orgs.map((o) => [o.id, o.name]));
	const usedSeatCountMap = new Map(
		usedSeatCounts.map((row) => [row.organizationId, row.total]),
	);
	const demoUserCountMap = new Map(
		demoUserCounts.map((row) => [row.organizationId, row.total]),
	);

	const getStatusBadge = (status: string) => {
		switch (status) {
			case "trialing":
				return (
					<Badge variant="default">
						{t("admin:admin.billing.status.trialing", "Trial")}
					</Badge>
				);
			case "active":
				return (
					<Badge variant="default" className="bg-green-600">
						{t("admin:admin.billing.status.active", "Active")}
					</Badge>
				);
			case "past_due":
				return (
					<Badge variant="destructive">
						{t("admin:admin.billing.status.pastDue", "Past Due")}
					</Badge>
				);
			case "canceled":
				return (
					<Badge variant="secondary">
						{t("admin:admin.billing.status.canceled", "Canceled")}
					</Badge>
				);
			default:
				return <Badge variant="outline">{status}</Badge>;
		}
	};

	const formatBillingInterval = (interval: string | null) => {
		switch (interval) {
			case "month":
				return t("admin:admin.billing.intervals.month", "Monthly");
			case "year":
				return t("admin:admin.billing.intervals.year", "Yearly");
			default:
				return "—";
		}
	};

	return (
		<Card>
			<CardContent className="p-0">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>
								{t("admin:admin.billing.table.organization", "Organization")}
							</TableHead>
							<TableHead>
								{t("admin:admin.billing.table.status", "Status")}
							</TableHead>
							<TableHead className="text-right">
								{t("admin:admin.billing.table.licensedSeats", "Licensed seats")}
							</TableHead>
							<TableHead className="text-right">
								{t("admin:admin.billing.table.usedSeats", "Used seats")}
							</TableHead>
							<TableHead className="text-right">
								{t("admin:admin.billing.table.demoUsers", "Demo users")}
							</TableHead>
							<TableHead>
								{t("admin:admin.billing.table.billing", "Billing")}
							</TableHead>
							<TableHead>
								{t("admin:admin.billing.table.periodEnd", "Period End")}
							</TableHead>
							<TableHead>
								{t("admin:admin.billing.table.created", "Created")}
							</TableHead>
							<TableHead>
								<span className="sr-only">
									{t("admin:admin.billing.table.actions", "Actions")}
								</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{subscriptions.length === 0 ? (
							<TableRow>
								<TableCell
									colSpan={9}
									className="text-center text-muted-foreground py-8"
								>
									{t(
										"admin:admin.billing.table.noSubscriptions",
										"No subscriptions yet",
									)}
								</TableCell>
							</TableRow>
						) : (
							subscriptions.map((sub) => {
								const orgName =
									orgMap.get(sub.organizationId) ||
									sub.organizationId.slice(0, 8);

								return (
									<TableRow key={sub.id}>
										<TableCell className="font-medium">{orgName}</TableCell>
										<TableCell>{getStatusBadge(sub.status)}</TableCell>
										<TableCell className="text-right tabular-nums">
											{sub.currentSeats}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{usedSeatCountMap.get(sub.organizationId) ?? 0}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{demoUserCountMap.get(sub.organizationId) ?? 0}
										</TableCell>
										<TableCell>
											{formatBillingInterval(sub.billingInterval)}
										</TableCell>
										<TableCell>
											{sub.status === "trialing"
												? formatDate(sub.trialEnd, locale)
												: formatDate(sub.currentPeriodEnd, locale)}
										</TableCell>
										<TableCell className="text-muted-foreground">
											{formatDate(sub.createdAt, locale)}
										</TableCell>
										<TableCell className="text-right">
											<SyncSeatsButton
												organizationId={sub.organizationId}
												organizationName={orgName}
											/>
										</TableCell>
									</TableRow>
								);
							})
						)}
					</TableBody>
				</Table>
			</CardContent>
		</Card>
	);
}

function SubscriptionsTableLoading() {
	return (
		<Card>
			<CardContent className="p-6 space-y-3">
				{SUBSCRIPTIONS_LOADING_KEYS.map((key) => (
					<Skeleton
						aria-hidden="true"
						key={key}
						className="h-14 w-full rounded-lg"
					/>
				))}
			</CardContent>
		</Card>
	);
}

function AdminBillingPageLoading() {
	return (
		<LoadingRegion
			className="space-y-10"
			role="status"
			label={{
				labelKey: "common.loadingRegions.platformBilling",
				labelDefault: "Loading platform billing",
			}}
		>
			<div className="space-y-2">
				<Skeleton aria-hidden="true" className="h-8 w-52" />
				<Skeleton aria-hidden="true" className="h-5 w-80 max-w-full" />
			</div>
			<section className="space-y-4">
				<Skeleton aria-hidden="true" className="h-5 w-36" />
				<BillingStatsLoading />
			</section>
			<section className="space-y-4">
				<Skeleton aria-hidden="true" className="h-5 w-44" />
				<SubscriptionsTableLoading />
			</section>
		</LoadingRegion>
	);
}
