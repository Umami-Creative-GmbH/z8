import { IconCalendar, IconCreditCard, IconUsers } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { DateTime } from "luxon";
import { useLocale } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	formatEuroAmount,
	SEAT_PRICES_CENTS,
	seatCost,
	seatInterval,
} from "@/lib/billing/seat-prices";
import type { SubscriptionInfo } from "./types";

interface SubscriptionSummaryProps {
	canManageBilling: boolean;
	isPortalLoading: boolean;
	/** Whether kiosk seats are on (both kiosk prices configured); off, every seat is a full seat. */
	kioskSeatsEnabled: boolean;
	onManageBilling: () => void;
	subscription: SubscriptionInfo;
}

export function SubscriptionSummary({
	canManageBilling,
	isPortalLoading,
	kioskSeatsEnabled,
	onManageBilling,
	subscription,
}: SubscriptionSummaryProps) {
	const { t } = useTranslate();
	const locale = useLocale();
	// Formatted in the app locale before translation, like the pricing cards ("1,50" in German).
	// Every amount here sits in a catalog string that already carries the euro sign
	// ("€{amount}", "€{price}/seat/mo"), so it takes the bare number; see
	// formatEuroCurrency for amounts that stand alone.
	const euros = (cents: number) => formatEuroAmount(cents, locale);
	const formatDate = (dateStr: string | null) => {
		if (!dateStr) return t("common:common.notApplicable", "N/A");
		return DateTime.fromISO(dateStr, { zone: "utc" }).setLocale(locale).toLocaleString(DateTime.DATE_MED);
	};
	const getTrialDaysRemaining = () => {
		if (!subscription.trialEnd) return 0;
		return Math.max(0, Math.ceil(DateTime.fromISO(subscription.trialEnd).diff(DateTime.now(), "days").days));
	};
	// Kiosk seats off: every seat is a full seat and only the full seat line shows.
	const kioskSeats = kioskSeatsEnabled ? (subscription.currentKioskSeats ?? 0) : null;
	const cost = seatCost({
		interval: seatInterval(subscription.billingInterval),
		fullSeats: subscription.currentSeats - (kioskSeats ?? 0),
		kioskSeats,
	});
	const statusBadge = (() => {
		switch (subscription.status) {
			case "trialing":
				return <Badge variant="default">{t("billing.status.trial", "Trial")}</Badge>;
			case "active":
				return <Badge variant="default">{t("common:common.active", "Active")}</Badge>;
			case "past_due":
				return <Badge variant="destructive">{t("billing.status.pastDue", "Past Due")}</Badge>;
			case "canceled":
				return <Badge variant="secondary">{t("billing.status.canceled", "Canceled")}</Badge>;
			default:
				return <Badge variant="outline">{subscription.status}</Badge>;
		}
	})();

	return (
		<Card layout="split">
			<CardHeader>
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div className="min-w-0 space-y-1.5">
						<CardTitle>
							<h2 className="flex flex-wrap items-center gap-2">
								{t("billing.currentPlan", "Current Plan")} {statusBadge}
							</h2>
						</CardTitle>
						<CardDescription>
							{subscription.billingInterval === "year"
								? t("billing.interval.yearlyBilling", "Yearly billing")
								: t("billing.interval.monthlyBilling", "Monthly billing")}
						</CardDescription>
					</div>
					{canManageBilling ? (
						<Button variant="outline" onClick={onManageBilling} disabled={isPortalLoading}>
							{isPortalLoading
								? t("billing.opening", "Opening...")
								: t("billing.manageBilling", "Manage Billing")}
						</Button>
					) : null}
				</div>
			</CardHeader>
			<CardContent>
				<div className="grid gap-6 @2xl/main:grid-cols-3">
					<div className="flex items-start gap-3">
						<div className="rounded-lg bg-primary/10 p-2">
							<IconUsers aria-hidden="true" className="size-5 text-primary" />
						</div>
						<div>
							<p className="text-sm text-muted-foreground">{t("billing.activeSeats", "Active Seats")}</p>
							<p className="text-2xl font-semibold tabular-nums">{subscription.currentSeats}</p>
							{kioskSeats === null ? (
								<p className="text-xs text-muted-foreground">
									{subscription.billingInterval === "year"
										? t("billing.priceSeatMonthYearly", "€{price}/seat/mo (billed yearly)", {
												price: euros(SEAT_PRICES_CENTS.full.yearPerMonth),
											})
										: t("billing.priceSeatMonth", "€{price}/seat/mo", {
												price: euros(SEAT_PRICES_CENTS.full.month),
											})}
								</p>
							) : null}
						</div>
					</div>
					<div className="flex items-start gap-3">
						<div className="rounded-lg bg-primary/10 p-2">
							<IconCalendar aria-hidden="true" className="size-5 text-primary" />
						</div>
						<div>
							{subscription.isTrialing ? (
								<>
									<p className="text-sm text-muted-foreground">{t("billing.trialEnds", "Trial Ends")}</p>
									<p className="text-2xl font-semibold tabular-nums">
										{t("billing.days", "{count} days", { count: getTrialDaysRemaining() })}
									</p>
									<p className="text-xs text-muted-foreground">{formatDate(subscription.trialEnd)}</p>
								</>
							) : (
								<>
									<p className="text-sm text-muted-foreground">{t("billing.nextBilling", "Next Billing")}</p>
									<p className="text-2xl font-semibold tabular-nums">{formatDate(subscription.currentPeriodEnd)}</p>
									{subscription.cancelAt ? (
										<p className="text-xs text-destructive">
											{t("billing.cancelsOn", "Cancels on {date}", {
												date: formatDate(subscription.cancelAt),
											})}
										</p>
									) : null}
								</>
							)}
						</div>
					</div>
					<div className="flex items-start gap-3">
						<div className="rounded-lg bg-primary/10 p-2">
							<IconCreditCard aria-hidden="true" className="size-5 text-primary" />
						</div>
						<div>
							<p className="text-sm text-muted-foreground">{t("billing.monthlyCost", "Monthly Cost")}</p>
							<p className="text-2xl font-semibold tabular-nums">
								{t("billing.amount", "€{amount}", { amount: euros(cost.totalPerMonthCents) })}
							</p>
							<p className="text-xs text-muted-foreground">
								{cost.totalPerYearCents !== null
									? t("billing.yearTotal", "€{amount}/year total", {
											amount: euros(cost.totalPerYearCents),
										})
									: t("billing.billedMonthly", "billed monthly")}
							</p>
						</div>
					</div>
				</div>
				<ul className="mt-6 space-y-1 border-t pt-4 text-sm">
					{cost.lines.map((line) => (
						<li
							key={line.type}
							data-testid={`seat-line-${line.type}`}
							className="flex items-center justify-between gap-4"
						>
							<span>
								<span className="font-medium">
									{line.type === "kiosk"
										? t("billing.seatLines.kiosk", "Kiosk seats")
										: t("billing.seatLines.full", "Full seats")}
								</span>{" "}
								<span className="text-muted-foreground tabular-nums">
									{t("billing.seatLines.seatsAtPrice", "{seats} × €{price}/mo", {
										seats: line.seats,
										price: euros(line.pricePerMonthCents),
									})}
								</span>
							</span>
							<span className="tabular-nums">
								{t("billing.amount", "€{amount}", { amount: euros(line.subtotalPerMonthCents) })}
							</span>
						</li>
					))}
					<li
						data-testid="seat-line-total"
						className="flex items-center justify-between gap-4 font-medium"
					>
						<span>{t("billing.seatLines.total", "Total")}</span>
						<span className="tabular-nums">
							{t("billing.seatLines.totalPerMonth", "€{amount}/mo", {
								amount: euros(cost.totalPerMonthCents),
							})}
						</span>
					</li>
				</ul>
			</CardContent>
		</Card>
	);
}
