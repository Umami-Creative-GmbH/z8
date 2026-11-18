import { randomUUID } from "node:crypto";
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
import { Suspense } from "react";
import type { PlatformReadIdentity } from "@/components/platform-admin/use-platform-read-status";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { PageHeader } from "@/components/ui/page-header";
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
import { isAccountBanned } from "@/lib/auth/account-ban";
import { getRequestSession } from "@/lib/auth/request-session";
import { formatEuroAmount, monthlyRecurringRevenueCents } from "@/lib/billing/seat-prices";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { cn } from "@/lib/utils";
import { getTranslate } from "@/tolgee/server";
import { BillingLoadingTitle, BillingReadError, BillingReadSnapshot } from "./billing-read-error";
import { SyncSeatsButton } from "./sync-seats-button";

const BILLING_STATS_LOADING_KEYS = ["mrr", "seats", "active", "past-due", "conversion", "trial"];
const SUBSCRIPTIONS_LOADING_KEYS = ["one", "two", "three", "four", "five"];
type BillingReadScope = Omit<PlatformReadIdentity, "readId">;

const formatDate = (date: Date | null) => {
	if (!date) return "—";
	return DateTime.fromJSDate(date).toLocaleString(DateTime.DATE_MED);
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

	// The page can render independently of the layout. Admit before either global query.
	const session = await getRequestSession();
	if (!session?.user) return redirectWithLocale("/sign-in");
	if (session.user.role !== "admin" || isAccountBanned(session.user))
		return redirectWithLocale("/");
	const sessionId = session.session?.id;
	if (!sessionId) return redirectWithLocale("/sign-in");
	const scope = { userId: session.user.id, sessionId };
	const t = await getTranslate();

	return (
		<div className="min-w-0 space-y-8">
			<PageHeader
				title={t("admin:admin.billing.title", "Billing Dashboard")}
				scope={t(
					"admin:admin.billing.platformScope",
					"Platform administration · All organizations",
				)}
				description={t(
					"admin:admin.billing.reviewDescription",
					"Review subscriptions and licensed versus used seats. Sync seats for the organization that needs reconciliation.",
				)}
			/>
			{/* Stats */}
			<section className="space-y-4" aria-labelledby="billing-revenue-heading">
				<h2 id="billing-revenue-heading" className="text-base font-semibold tracking-tight">
					{t("admin:admin.billing.sections.revenueMetrics", "Revenue Metrics")}
				</h2>
				<Suspense fallback={<BillingStatsLoading />}>
					<BillingSectionRead scope={scope} section="metrics" />
				</Suspense>
			</section>

			{/* Subscriptions Table */}
			<section className="space-y-4" aria-labelledby="billing-subscriptions-heading">
				<h2 id="billing-subscriptions-heading" className="text-base font-semibold tracking-tight">
					{t("admin:admin.billing.sections.recentSubscriptions", "Recent Subscriptions")}
				</h2>
				<Suspense fallback={<SubscriptionsTableLoading />}>
					<BillingSectionRead scope={scope} section="subscriptions" />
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
function StatCard({ title, value, description, icon, variant = "default" }: StatCardProps) {
	return (
		<div className="min-w-0 space-y-2 bg-card p-5">
			<dt className="flex items-start justify-between gap-2">
				<span className="text-sm font-medium">{title}</span>
				<span
					aria-hidden="true"
					className={cn(
						"text-muted-foreground",
						variant === "warning" && "text-destructive",
						variant === "success" && "text-primary",
					)}
				>
					{icon}
				</span>
			</dt>
			<dd className="space-y-2">
				<div className="text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
				<p className="text-xs text-muted-foreground">{description}</p>
			</dd>
		</div>
	);
}
async function BillingSectionRead({
	scope,
	section,
}: {
	scope: BillingReadScope;
	section: "metrics" | "subscriptions";
}) {
	let content: React.ReactNode;
	try {
		content = await (section === "metrics"
			? BillingStatsContent()
			: SubscriptionsTableContent(scope.sessionId));
	} catch {
		content = <BillingReadError />;
	}
	return (
		<BillingReadSnapshot {...scope} readId={randomUUID()}>
			{content}
		</BillingReadSnapshot>
	);
}
async function BillingStatsContent() {
	// Get all subscriptions
	const [t, allSubscriptions] = await Promise.all([
		getTranslate(),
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
		(s) => s.status === "active" || s.status === "trialing" || s.status === "past_due",
	);

	const totalSeats = activeSubscriptions.reduce((sum, s) => sum + s.currentSeats, 0);

	// Full seats and kiosk seats at their own prices (#886).
	const mrrCents = monthlyRecurringRevenueCents(activeSubscriptions);

	// Trialing count
	const trialingCount = allSubscriptions.filter((s) => s.status === "trialing").length;

	// Past due count
	const pastDueCount = allSubscriptions.filter((s) => s.status === "past_due").length;

	// Trial conversion rate (trials that converted to active)
	// Count subscriptions that were trialing and are now active
	const activeCount = allSubscriptions.filter((s) => s.status === "active").length;
	const totalTrialsAndActive = trialingCount + activeCount;
	const conversionRate =
		totalTrialsAndActive > 0 ? Math.round((activeCount / totalTrialsAndActive) * 100) : 0;

	return (
		<dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-3 xl:grid-cols-6">
			<StatCard
				title={t("admin:admin.billing.metrics.mrr", "MRR")}
				value={`€${formatEuroAmount(mrrCents)}`}
				description={t("admin:admin.billing.metrics.mrrDescription", "Monthly recurring revenue")}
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
				title={t("admin:admin.billing.metrics.activeSubscriptions", "Active Subscriptions")}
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
				description={t("admin:admin.billing.metrics.pastDueDescription", "Payment issues")}
				icon={<IconAlertTriangle className="size-5" aria-hidden="true" />}
				variant={pastDueCount > 0 ? "warning" : "default"}
			/>
			<StatCard
				title={t("admin:admin.billing.metrics.conversionRate", "Conversion Rate")}
				value={`${conversionRate}%`}
				description={t("admin:admin.billing.metrics.conversionRateDescription", "Trials to paid")}
				icon={<IconTrendingUp className="size-5" aria-hidden="true" />}
			/>
			<StatCard
				title={t("admin:admin.billing.metrics.trialing", "Trialing")}
				value={trialingCount}
				description={t("admin:admin.billing.metrics.trialingDescription", "In trial period")}
				icon={<IconClock className="size-5" aria-hidden="true" />}
			/>
		</dl>
	);
}

function BillingStatsLoading() {
	return (
		<LoadingRegion
			label={{
				labelKey: "common.loadingRegions.platformBilling",
				labelDefault: "Loading platform billing",
			}}
			className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-3 xl:grid-cols-6"
		>
			{BILLING_STATS_LOADING_KEYS.map((key) => (
				<div key={key} className="space-y-3 bg-card p-5">
					<Skeleton aria-hidden="true" className="h-4 w-24" />
					<Skeleton aria-hidden="true" className="h-8 w-20" />
					<Skeleton aria-hidden="true" className="h-3 w-28" />
				</div>
			))}
		</LoadingRegion>
	);
}
async function SubscriptionsTableContent(sessionId: string) {
	const [t, subscriptions] = await Promise.all([
		getTranslate(),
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

	const organizationIds = [...new Set(subscriptions.map((s) => s.organizationId))];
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
	const usedSeatCountMap = new Map(usedSeatCounts.map((row) => [row.organizationId, row.total]));
	const demoUserCountMap = new Map(demoUserCounts.map((row) => [row.organizationId, row.total]));

	const getStatusBadge = (status: string) => {
		switch (status) {
			case "trialing":
				return <Badge variant="default">{t("admin:admin.billing.status.trialing", "Trial")}</Badge>;
			case "active":
				return (
					<Badge variant="default" className="bg-green-600">
						{t("admin:admin.billing.status.active", "Active")}
					</Badge>
				);
			case "past_due":
				return (
					<Badge variant="destructive">{t("admin:admin.billing.status.pastDue", "Past Due")}</Badge>
				);
			case "canceled":
				return (
					<Badge variant="secondary">{t("admin:admin.billing.status.canceled", "Canceled")}</Badge>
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
				<Table mobileLayout="stacked">
					<TableHeader>
						<TableRow>
							<TableHead>{t("admin:admin.billing.table.organization", "Organization")}</TableHead>
							<TableHead>{t("admin:admin.billing.table.status", "Status")}</TableHead>
							<TableHead className="text-right">
								{t("admin:admin.billing.table.licensedSeats", "Licensed seats")}
							</TableHead>
							<TableHead className="text-right">
								{t("admin:admin.billing.table.usedSeats", "Used seats")}
							</TableHead>
							<TableHead className="text-right">
								{t("admin:admin.billing.table.demoUsers", "Demo users")}
							</TableHead>
							<TableHead>{t("admin:admin.billing.table.billing", "Billing")}</TableHead>
							<TableHead>{t("admin:admin.billing.table.periodEnd", "Period End")}</TableHead>
							<TableHead>{t("admin:admin.billing.table.created", "Created")}</TableHead>
							<TableHead>
								<span className="sr-only">{t("admin:admin.billing.table.actions", "Actions")}</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{subscriptions.length === 0 ? (
							<TableRow>
								<TableCell colSpan={9} className="text-center text-muted-foreground py-8">
									{t("admin:admin.billing.table.noSubscriptions", "No subscriptions yet")}
								</TableCell>
							</TableRow>
						) : (
							subscriptions.map((sub) => {
								const orgName = orgMap.get(sub.organizationId) || sub.organizationId.slice(0, 8);

								return (
									<TableRow key={sub.id}>
										<TableCell className="max-w-72 whitespace-normal break-words font-medium max-sm:order-1">
											{orgName}
										</TableCell>
										<TableCell className="max-sm:order-1 max-sm:col-span-2">
											{getStatusBadge(sub.status)}
										</TableCell>
										<TableCell className="text-right tabular-nums max-sm:order-1">
											{sub.currentSeats}
										</TableCell>
										<TableCell className="text-right tabular-nums max-sm:order-1">
											{usedSeatCountMap.get(sub.organizationId) ?? 0}
										</TableCell>
										<TableCell className="text-right tabular-nums max-sm:order-2">
											{demoUserCountMap.get(sub.organizationId) ?? 0}
										</TableCell>
										<TableCell className="max-sm:order-2">
											{formatBillingInterval(sub.billingInterval)}
										</TableCell>
										<TableCell className="max-sm:order-2">
											{sub.status === "trialing"
												? formatDate(sub.trialEnd)
												: formatDate(sub.currentPeriodEnd)}
										</TableCell>
										<TableCell className="text-muted-foreground max-sm:order-2">
											{formatDate(sub.createdAt)}
										</TableCell>
										<TableCell className="text-right max-sm:order-1">
											<SyncSeatsButton
												key={sessionId}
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
					<Skeleton aria-hidden="true" key={key} className="h-14 w-full rounded-lg" />
				))}
			</CardContent>
		</Card>
	);
}

function AdminBillingPageLoading() {
	return (
		<LoadingRegion
			className="min-w-0 space-y-8"
			role="status"
			label={{
				labelKey: "common.loadingRegions.platformBilling",
				labelDefault: "Loading platform billing",
			}}
		>
			<div className="space-y-2">
				<BillingLoadingTitle />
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
