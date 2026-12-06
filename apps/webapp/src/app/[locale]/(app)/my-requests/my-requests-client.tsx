"use client";

import {
	IconAlertTriangle,
	IconArrowBackUp,
	IconBan,
	IconCheck,
	IconClock,
	IconHourglassEmpty,
	IconSearch,
	IconX,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import { type ReactNode, useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Temporal } from "temporal-polyfill";
import { ArrivalNotice } from "@/components/time-tracking/arrival-focus";
import { focusArrivalTarget } from "@/components/time-tracking/arrival-focus-target";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { useInvalidatePeriodSubmissionReadiness } from "@/lib/query/period-submission-readiness";
import { needsFix } from "@/lib/self-service-requests/needs-fix";
import {
	type MyRequestsFeed,
	type MyRequestsItem,
	ownRequestKey,
	ownRequestSubject,
} from "@/lib/self-service-requests/own-request";
import type {
	SelfServiceRequestCounts,
	SelfServiceRequestSourceType,
	SelfServiceRequestStatus,
} from "@/lib/self-service-requests/types";
import {
	myRequestFocusTargetId,
	parseMyRequestsFocus,
} from "@/lib/time-tracking/period-submissions/blocker-navigation";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import {
	formatRequestDate,
	type PresenterContext,
	REQUEST_KIND_ICONS,
	REQUEST_KIND_OPTIONS,
	requestCancelAction,
	requestKindFailure,
	requestKindLabel,
	requestSubtitle,
	requestTitle,
	type Translate,
} from "./request-presenters";

interface MyRequestsClientProps {
	initialResult: MyRequestsFeed;
	/**
	 * The `request` query parameter: the pending request a period blocker link opens (#1349), or
	 * the personal details request a decision notification opens (#2072).
	 */
	focusRequest?: string;
}

type StatusFilter = SelfServiceRequestStatus | "all";
type SourceTypeFilter = SelfServiceRequestSourceType | "all";

/** The status filter's options, in the order they are offered. */
const STATUS_OPTIONS: SelfServiceRequestStatus[] = [
	"pending",
	"returned",
	"approved",
	"rejected",
	"expired",
	"withdrawn",
	"cancelled",
];

type TablerIcon = typeof IconClock;

/** Pending requests are called "In review" everywhere on this page: summary, filter, badge, section. */
const statusLabelKeys: Record<SelfServiceRequestStatus, { key: string; fallback: string }> = {
	pending: { key: "myRequests:myRequests.status.inReview", fallback: "In review" },
	returned: {
		key: "myRequests:myRequests.status.returned",
		fallback: "Returned",
	},
	expired: {
		key: "myRequests:myRequests.status.expired",
		fallback: "Expired",
	},
	approved: {
		key: "myRequests:myRequests.status.approved",
		fallback: "Approved",
	},
	rejected: {
		key: "myRequests:myRequests.status.rejected",
		fallback: "Rejected",
	},
	withdrawn: {
		key: "myRequests:myRequests.status.withdrawn",
		fallback: "Withdrawn",
	},
	cancelled: {
		key: "myRequests:myRequests.status.cancelled",
		fallback: "Cancelled",
	},
};

const RECENT_DECISION_HOURS = 30 * 24;

const selectClassName =
	"h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-foreground text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";

function statusLabel(status: SelfServiceRequestStatus, t: Translate) {
	return t(statusLabelKeys[status].key, statusLabelKeys[status].fallback);
}

/** How a request is worded on this page: in the viewer's locale and effective time zone. */
function usePresenterContext(timeZone: string): PresenterContext {
	const { t } = useTranslate();
	const locale = useLocale();
	return { t, locale, timeZone };
}

function isRecentlyDecided(item: MyRequestsItem, now: Date) {
	if ((item.status !== "approved" && item.status !== "rejected") || item.resolvedAt === null) {
		return false;
	}

	const cutoff = Temporal.Instant.fromEpochMilliseconds(now.getTime()).subtract({
		hours: RECENT_DECISION_HOURS,
	});
	return Temporal.Instant.compare(Temporal.Instant.from(item.resolvedAt), cutoff) >= 0;
}

/**
 * Each request appears once in the working sections (fix, review, recent decision) and once in the
 * history. A rejection that needs a fix is shown under "Needs attention", not again as a decision;
 * so is a returned expense report. Expired compliance exceptions appear in the history only.
 * A focused decided request is shown among the recent decisions whatever its age, so the decision
 * it was opened for, and its reason, can be read.
 */
function groupRequestItems(
	items: MyRequestsItem[],
	now: Date,
	focusedItemKey: string | null = null,
) {
	return {
		needsAttention: items.filter(needsFix),
		inReview: items.filter((item) => item.status === "pending"),
		recentlyDecided: items.filter(
			(item) =>
				!needsFix(item) &&
				(isRecentlyDecided(item, now) ||
					(ownRequestKey(item) === focusedItemKey && isDecided(item))),
		),
		all: items,
	};
}

function isDecided(item: MyRequestsItem) {
	return (item.status === "approved" || item.status === "rejected") && item.resolvedAt !== null;
}

function matchesSearch(item: MyRequestsItem, search: string, context: PresenterContext) {
	const searchableText = [
		requestTitle(item, context),
		requestSubtitle(item, context),
		item.decisionReason ?? "",
		requestKindLabel(item.sourceType, context.t),
		statusLabel(item.status, context.t),
	]
		.join(" ")
		.toLowerCase();

	return searchableText.includes(search.trim().toLowerCase());
}

/**
 * The request a link asks to focus, picked from the requests this page already loaded for the
 * signed-in employee by its subject. The link's identity is never looked up anywhere else, so a
 * forged, foreign or unloaded identity finds nothing. A period blocker link (#1349) focuses a
 * pending request only, and says so when it finds none; a decision notification (#2072) opens its
 * personal details request whatever its status, to read the decision.
 */
function findFocusedRequest(items: MyRequestsItem[], focusRequest: string | undefined) {
	const focus = parseMyRequestsFocus(focusRequest);
	if (!focus) return { requested: false, periodBlocker: false, item: null } as const;
	const periodBlocker = focus.sourceType !== "personal_details_change";
	const item =
		items.find((candidate) => {
			const subject = ownRequestSubject(candidate);
			return (
				(!periodBlocker || candidate.status === "pending") &&
				subject?.sourceType === focus.sourceType &&
				subject.id === focus.sourceId
			);
		}) ?? null;
	return { requested: true, periodBlocker, item } as const;
}

/**
 * The filters, plus the period blocker focus (#1349): a newly focused request is revealed by
 * resetting any filter hiding it, then takes focus once it renders.
 */
function useMyRequestsFilters(
	items: MyRequestsItem[],
	focusRequest: string | undefined,
	context: PresenterContext,
) {
	const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
	const [sourceTypeFilter, setSourceTypeFilter] = useState<SourceTypeFilter>("all");
	const [search, setSearch] = useState("");
	const focused = findFocusedRequest(items, focusRequest);
	const focusedItem = focused.item;

	// A newly focused request is revealed: any filter hiding it is set to show it.
	const [revealedFocus, setRevealedFocus] = useState<string | undefined>(undefined);
	if (focusedItem && revealedFocus !== focusRequest) {
		setRevealedFocus(focusRequest);
		if (statusFilter !== "all" && statusFilter !== focusedItem.status) {
			setStatusFilter(focusedItem.status);
		}
		if (sourceTypeFilter !== "all" && sourceTypeFilter !== focusedItem.sourceType) {
			setSourceTypeFilter(focusedItem.sourceType);
		}
		if (!matchesSearch(focusedItem, search, context)) setSearch("");
	}

	const focusedItemKey = focusedItem ? ownRequestKey(focusedItem) : null;
	useEffect(() => {
		if (!focusedItemKey || revealedFocus !== focusRequest) return;
		const target = document.getElementById(myRequestFocusTargetId(focusedItemKey));
		if (target) focusArrivalTarget(target);
	}, [focusedItemKey, focusRequest, revealedFocus]);
	// The notice is for an arrival only: a focused request the employee then cancels (or that is
	// decided) while they stay here leaves no notice and takes no focus.
	// The notice speaks of period readiness: it is for period blocker links only.
	const arrivedUnavailable =
		focused.requested && focused.periodBlocker && !focusedItem && revealedFocus !== focusRequest;

	const filteredItems = items.filter((item) => {
		const matchesStatus = statusFilter === "all" || item.status === statusFilter;
		const matchesSourceType = sourceTypeFilter === "all" || item.sourceType === sourceTypeFilter;

		return matchesStatus && matchesSourceType && matchesSearch(item, search, context);
	});

	const isFiltered = statusFilter !== "all" || sourceTypeFilter !== "all" || search.trim() !== "";
	function clearFilters() {
		setStatusFilter("all");
		setSourceTypeFilter("all");
		setSearch("");
	}

	return {
		statusFilter,
		setStatusFilter,
		sourceTypeFilter,
		setSourceTypeFilter,
		search,
		setSearch,
		isFiltered,
		clearFilters,
		arrivedUnavailable,
		focusedItemKey,
		filteredItems,
		totalCount: items.length,
	};
}

export function MyRequestsClient({ initialResult, focusRequest }: MyRequestsClientProps) {
	const { t } = useTranslate();
	const context = usePresenterContext(initialResult.timeZone);
	const router = useRouter();
	const [isRefreshing, startRefresh] = useTransition();
	const filters = useMyRequestsFilters(initialResult.items, focusRequest, context);
	const { arrivedUnavailable, filteredItems, focusedItemKey } = filters;
	// The page's reading time: "recent" is a 30-day window, so it need not tick while the page is open.
	const [now] = useState(() => new Date());
	const groupedItems = groupRequestItems(filteredItems, now, focusedItemKey);
	// A focused request no card section shows (withdrawn, cancelled, expired, or decided without a
	// decision time) takes focus in its history row instead, so a link focuses it in any status.
	const historyFocusKey =
		focusedItemKey !== null &&
		![groupedItems.needsAttention, groupedItems.inReview, groupedItems.recentlyDecided].some(
			(group) => group.some((item) => ownRequestKey(item) === focusedItemKey),
		)
			? focusedItemKey
			: null;
	const hasSourceErrors = initialResult.failedKinds.length > 0;

	return (
		<div className="@container/main page-frame flex flex-1 flex-col gap-6" aria-busy={isRefreshing}>
			<PageHeader
				title={t("myRequests:myRequests.title", "My Requests")}
				scope={t(
					"myRequests:myRequests.scopeAllRequests",
					"Your absence, time-correction, compliance exception and expense requests in the active organization",
				)}
			/>

			{arrivedUnavailable ? (
				<section>
					<FocusedRequestUnavailable key={focusRequest} />
				</section>
			) : null}

			<RequestSummary counts={initialResult.counts} />

			{hasSourceErrors ? (
				<section>
					<Alert variant="destructive">
						<AlertTitle>
							{t("myRequests:myRequests.sourceError.title", "Some requests could not be loaded.")}
						</AlertTitle>
						<AlertDescription>
							<ul className="list-disc space-y-1 pl-4">
								{initialResult.failedKinds.map((kind) => (
									<li key={kind}>{requestKindFailure(kind, t)}</li>
								))}
							</ul>
						</AlertDescription>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="mt-3"
							disabled={isRefreshing}
							onClick={() => startRefresh(() => router.refresh())}
						>
							{isRefreshing ? t("common.refreshing", "Refreshing…") : t("common.retry", "Retry")}
						</Button>
					</Alert>
				</section>
			) : null}

			{initialResult.items.length === 0 ? (
				<section>
					{hasSourceErrors ? (
						<EmptyState
							title={t("myRequests:myRequests.empty.unavailable.title", "No requests loaded")}
							description={t(
								"myRequests:myRequests.empty.unavailable.description",
								"Retry the unavailable sources to check your requests.",
							)}
						/>
					) : (
						<EmptyState
							title={t("myRequests:myRequests.empty.none.title", "No requests yet")}
							description={t(
								"myRequests:myRequests.empty.none.description",
								"Requests will appear here when they are submitted or loaded.",
							)}
						/>
					)}
				</section>
			) : (
				<>
					<RequestFilters filters={filters} />

					{filteredItems.length === 0 ? (
						<section>
							<EmptyState
								title={t(
									"myRequests:myRequests.empty.filtered.title",
									"No requests match your filters",
								)}
								description={t(
									"myRequests:myRequests.empty.filtered.hint",
									"Try another search term, status or type.",
								)}
								action={
									<Button type="button" variant="outline" size="sm" onClick={filters.clearFilters}>
										{t("table.clearFilters", "Clear filters")}
									</Button>
								}
							/>
						</section>
					) : (
						<>
							<RequestSection
								title={t("myRequests:myRequests.needsAttention.title", "Needs attention")}
								description={t(
									"myRequests:myRequests.needsAttention.fixDescription",
									"Returned or rejected requests that need a correction before resubmission.",
								)}
								items={groupedItems.needsAttention}
								timeZone={initialResult.timeZone}
								preferFix
								tone="attention"
								focusTargets
							/>
							<RequestSection
								title={t("myRequests:myRequests.inReview.title", "In review")}
								items={groupedItems.inReview}
								timeZone={initialResult.timeZone}
								focusTargets
							/>
							<RequestSection
								title={t("myRequests:myRequests.recentlyDecided.title", "Recently decided")}
								description={t(
									"myRequests:myRequests.recentlyDecided.description",
									"Approved and rejected decisions from the last 30 days.",
								)}
								items={groupedItems.recentlyDecided}
								timeZone={initialResult.timeZone}
								allowCancel={false}
								focusTargets
							/>
							<RequestHistory
								items={groupedItems.all}
								timeZone={initialResult.timeZone}
								focusTargetKey={historyFocusKey}
							/>
						</>
					)}
				</>
			)}
		</div>
	);
}

/** One shared surface, ordered by urgency. Counts cover every loaded request, before filters. */
function RequestSummary({ counts }: { counts: SelfServiceRequestCounts }) {
	const { t } = useTranslate();
	return (
		<section
			aria-label={t("myRequests:myRequests.summary.ariaLabel", "Request summary")}
			className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-4"
		>
			<SummaryCell
				label={t("myRequests:myRequests.summary.requiredFixes", "Required fixes")}
				value={counts.requiredFixes}
				tone={counts.requiredFixes > 0 ? "attention" : "default"}
			/>
			<SummaryCell
				label={t("myRequests:myRequests.status.inReview", "In review")}
				value={counts.pending}
			/>
			<SummaryCell
				label={t("myRequests:myRequests.summary.recentDecisions", "Recent decisions")}
				hint={t("myRequests:myRequests.summary.recentWindow", "Last 30 days")}
				value={counts.recentDecisions}
			/>
			<SummaryCell
				label={t("myRequests:myRequests.summary.totalLoaded", "Total loaded")}
				value={counts.total}
			/>
		</section>
	);
}

function SummaryCell({
	label,
	hint,
	value,
	tone = "default",
}: {
	label: string;
	hint?: string;
	value: number;
	tone?: "default" | "attention";
}) {
	return (
		<div className="flex min-w-0 flex-col gap-1 bg-card p-4 md:px-5">
			<p className="flex items-center gap-1.5 text-muted-foreground text-sm">
				{tone === "attention" ? (
					<IconAlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
				) : null}
				<span className="min-w-0 truncate">{label}</span>
			</p>
			<p
				className={cn(
					"font-semibold text-2xl tabular-nums",
					tone === "attention" && "text-destructive",
				)}
			>
				{value}
			</p>
			{hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
		</div>
	);
}

function RequestFilters({ filters }: { filters: ReturnType<typeof useMyRequestsFilters> }) {
	const { t } = useTranslate();
	const searchId = useId();
	const {
		statusFilter,
		setStatusFilter,
		sourceTypeFilter,
		setSourceTypeFilter,
		search,
		setSearch,
		isFiltered,
		clearFilters,
		filteredItems,
		totalCount,
	} = filters;
	return (
		<section
			aria-label={t("myRequests:myRequests.filters.title", "Find requests")}
			className="flex flex-col gap-2"
		>
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_12rem_12rem_auto] lg:items-end">
				<label
					htmlFor={searchId}
					className="grid gap-1.5 font-medium text-sm sm:col-span-2 lg:col-span-1"
				>
					{t("myRequests:myRequests.filters.search", "Search")}
					<span className="relative block">
						<IconSearch
							className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
							aria-hidden="true"
						/>
						<Input
							id={searchId}
							name="request-search"
							type="search"
							autoComplete="off"
							className="pl-9"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder={t(
								"myRequests:myRequests.filters.searchRequestsPlaceholder",
								"Title, dates, amount or reason…",
							)}
						/>
					</span>
				</label>
				<label className="grid gap-1.5 font-medium text-sm">
					{t("myRequests:myRequests.filters.status", "Status")}
					<select
						className={selectClassName}
						value={statusFilter}
						onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
					>
						<option value="all">
							{t("myRequests:myRequests.filters.allStatuses", "All statuses")}
						</option>
						{STATUS_OPTIONS.map((status) => (
							<option key={status} value={status}>
								{statusLabel(status, t)}
							</option>
						))}
					</select>
				</label>
				<label className="grid gap-1.5 font-medium text-sm">
					{t("myRequests:myRequests.filters.type", "Type")}
					<select
						className={selectClassName}
						value={sourceTypeFilter}
						onChange={(event) => setSourceTypeFilter(event.target.value as SourceTypeFilter)}
					>
						<option value="all">{t("myRequests:myRequests.filters.allTypes", "All types")}</option>
						{REQUEST_KIND_OPTIONS.map((sourceType) => (
							<option key={sourceType} value={sourceType}>
								{requestKindLabel(sourceType, t)}
							</option>
						))}
					</select>
				</label>
				{isFiltered ? (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="justify-self-start lg:mb-0.5"
						onClick={clearFilters}
					>
						<IconX aria-hidden="true" />
						{t("table.clearFilters", "Clear filters")}
					</Button>
				) : null}
			</div>
			<p className="text-muted-foreground text-sm tabular-nums" aria-live="polite">
				{isFiltered
					? t(
							"myRequests:myRequests.filters.resultCount",
							"Showing {visible} of {total} requests",
							{ visible: filteredItems.length, total: totalCount },
						)
					: null}
			</p>
		</section>
	);
}

function SectionHeading({
	id,
	title,
	count,
	description,
	tone = "default",
}: {
	id: string;
	title: string;
	count: number;
	description?: string;
	tone?: "default" | "attention";
}) {
	return (
		<div className="mb-3 space-y-1">
			<div className="flex items-center gap-2">
				{tone === "attention" ? (
					<IconAlertTriangle className="size-5 shrink-0 text-destructive" aria-hidden="true" />
				) : null}
				<h2 id={id} className="font-semibold text-lg">
					{title}
				</h2>
				<span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground text-xs tabular-nums">
					{count}
				</span>
			</div>
			{description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
		</div>
	);
}

function RequestSection({
	title,
	description,
	items,
	timeZone,
	allowCancel = true,
	preferFix = false,
	tone = "default",
	focusTargets = false,
}: {
	title: string;
	description?: string;
	items: MyRequestsItem[];
	/** The viewer's effective time zone, in which request instants are read. */
	timeZone: string;
	allowCancel?: boolean;
	preferFix?: boolean;
	tone?: "default" | "attention";
	/**
	 * Whether a link can focus this section's cards. The card sections never share a request, so
	 * the ids stay unique.
	 */
	focusTargets?: boolean;
}) {
	const titleId = useId();

	if (items.length === 0) {
		return null;
	}

	return (
		<section aria-labelledby={titleId}>
			<SectionHeading
				id={titleId}
				title={title}
				count={items.length}
				description={description}
				tone={tone}
			/>
			<div
				className={cn(
					"divide-y overflow-hidden rounded-xl border bg-card",
					tone === "attention" && "border-destructive/40",
				)}
			>
				{items.map((item) => (
					<RequestCard
						key={ownRequestKey(item)}
						item={item}
						timeZone={timeZone}
						allowCancel={allowCancel}
						preferFix={preferFix}
						targetId={focusTargets ? myRequestFocusTargetId(ownRequestKey(item)) : undefined}
					/>
				))}
			</div>
		</section>
	);
}

function RequestTypeIcon({ sourceType }: { sourceType: SelfServiceRequestSourceType }) {
	const Icon = REQUEST_KIND_ICONS[sourceType];
	return (
		<span className="hidden size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground sm:flex">
			<Icon className="size-[1.125rem]" aria-hidden="true" />
		</span>
	);
}

function RequestCard({
	item,
	timeZone,
	allowCancel = true,
	preferFix = false,
	targetId,
}: {
	item: MyRequestsItem;
	timeZone: string;
	allowCancel?: boolean;
	preferFix?: boolean;
	targetId?: string;
}) {
	const { t } = useTranslate();
	const context = usePresenterContext(timeZone);
	const titleId = useId();
	const title = requestTitle(item, context);
	const subtitle = requestSubtitle(item, context);

	return (
		<article
			id={targetId}
			aria-labelledby={titleId}
			tabIndex={targetId ? -1 : undefined}
			className="scroll-mt-24 p-4 outline-none focus:ring-2 focus:ring-ring focus:ring-inset md:px-5"
		>
			<div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-6">
				<div className="flex min-w-0 gap-3">
					<RequestTypeIcon sourceType={item.sourceType} />
					<div className="min-w-0 flex-1 space-y-1">
						<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
							<h3 id={titleId} className="break-words font-medium text-base leading-snug">
								{title}
							</h3>
							<StatusBadge status={item.status} />
						</div>
						<p className="break-words text-muted-foreground text-sm">{subtitle}</p>
						<div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-sm tabular-nums">
							<span>{requestKindLabel(item.sourceType, t)}</span>
							<span>
								{t("myRequests:myRequests.card.submitted", "Submitted")}:{" "}
								{formatRequestDate(item.submittedAt, context.locale, timeZone)}
							</span>
							{item.resolvedAt ? (
								<span>
									<ResolvedAtLabel item={item} />: {formatRequestDate(item.resolvedAt, context.locale, timeZone)}
								</span>
							) : null}
						</div>
						{item.decisionReason ? (
							<p
								className={cn(
									"mt-2 break-words rounded-md border-l-2 bg-muted/50 px-3 py-2 text-sm",
									item.status === "rejected" || item.status === "returned"
										? "border-destructive"
										: "border-border",
								)}
							>
								<span className="font-medium">
									{item.status === "returned"
										? t("myRequests:myRequests.returnNoteLabel", "Reviewer's note")
										: t("myRequests:myRequests.reasonLabel", "Reason")}
									:
								</span>{" "}
								{item.decisionReason}
							</p>
						) : null}
					</div>
				</div>
				<RequestAction
					item={item}
					title={title}
					subtitle={subtitle}
					titleId={titleId}
					allowCancel={allowCancel}
					preferFix={preferFix}
				/>
			</div>
		</article>
	);
}

/**
 * What a request's `resolvedAt` marks: a decision, or for a returned report the return, which
 * hands it back to the employee to fix rather than deciding it.
 */
function ResolvedAtLabel({ item }: { item: MyRequestsItem }) {
	const { t } = useTranslate();
	return item.status === "returned"
		? t("myRequests:myRequests.card.returned", "Returned")
		: t("myRequests:myRequests.card.decision", "Decision");
}

/** Every loaded request once, as an aligned record table; it opens records but never cancels them. */
function RequestHistory({
	items,
	timeZone,
	focusTargetKey,
}: {
	items: MyRequestsItem[];
	timeZone: string;
	/** The request whose row a link focuses: only one no card section shows, so ids stay unique. */
	focusTargetKey: string | null;
}) {
	const { t } = useTranslate();
	const titleId = useId();

	return (
		<section aria-labelledby={titleId}>
			<SectionHeading
				id={titleId}
				title={t("myRequests:myRequests.all.title", "All requests")}
				count={items.length}
			/>
			<div className="overflow-hidden rounded-xl border bg-card">
				<Table mobileLayout="stacked" aria-labelledby={titleId}>
					<TableHeader className="bg-muted/40">
						<TableRow className="hover:bg-transparent">
							<TableHead className="pl-4 md:pl-5">
								{t("myRequests:myRequests.history.request", "Request")}
							</TableHead>
							<TableHead>{t("myRequests:myRequests.filters.type", "Type")}</TableHead>
							<TableHead>{t("myRequests:myRequests.filters.status", "Status")}</TableHead>
							<TableHead>{t("myRequests:myRequests.card.submitted", "Submitted")}</TableHead>
							<TableHead>{t("myRequests:myRequests.card.decision", "Decision")}</TableHead>
							<TableHead className="pr-4 text-right md:pr-5">
								<span className="sr-only">{t("common.actions", "Actions")}</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{items.map((item) => (
							<RequestHistoryRow
								key={ownRequestKey(item)}
								item={item}
								timeZone={timeZone}
								targetId={
									ownRequestKey(item) === focusTargetKey
										? myRequestFocusTargetId(focusTargetKey)
										: undefined
								}
							/>
						))}
					</TableBody>
				</Table>
			</div>
		</section>
	);
}

function RequestHistoryRow({
	item,
	timeZone,
	targetId,
}: {
	item: MyRequestsItem;
	timeZone: string;
	targetId?: string;
}) {
	const { t } = useTranslate();
	const context = usePresenterContext(timeZone);
	const titleId = useId();
	const primaryAction = getPrimaryRequestAction(item, false);

	return (
		<TableRow
			id={targetId}
			aria-labelledby={targetId ? titleId : undefined}
			tabIndex={targetId ? -1 : undefined}
			className={cn(
				targetId && "scroll-mt-24 outline-none focus:ring-2 focus:ring-ring focus:ring-inset",
			)}
		>
			<TableCell className="max-w-0 whitespace-normal py-3 pl-4 md:w-[40%] md:pl-5">
				<div id={titleId} className="break-words font-medium">
					{requestTitle(item, context)}
				</div>
				<div className="break-words text-muted-foreground text-sm">
					{requestSubtitle(item, context)}
				</div>
			</TableCell>
			<TableCell className="text-muted-foreground">{requestKindLabel(item.sourceType, t)}</TableCell>
			<TableCell>
				<StatusBadge status={item.status} />
			</TableCell>
			<TableCell className="tabular-nums">
				{formatRequestDate(item.submittedAt, context.locale, timeZone)}
			</TableCell>
			<TableCell className="text-muted-foreground tabular-nums">
				{item.resolvedAt === null ? (
					"—"
				) : item.status === "returned" ? (
					<>
						<ResolvedAtLabel item={item} />: {formatRequestDate(item.resolvedAt, context.locale, timeZone)}
					</>
				) : (
					formatRequestDate(item.resolvedAt, context.locale, timeZone)
				)}
			</TableCell>
			<TableCell className="pr-4 sm:text-right md:pr-5">
				{primaryAction ? (
					<Button asChild size="sm" variant={primaryAction === "fix" ? "default" : "ghost"}>
						<Link href={item.href} aria-describedby={titleId}>
							{primaryAction === "fix"
								? t("myRequests:myRequests.actions.fix", "Fix")
								: t("myRequests:myRequests.actions.view", "View")}
						</Link>
					</Button>
				) : null}
			</TableCell>
		</TableRow>
	);
}

const statusBadgeStyles: Record<SelfServiceRequestStatus, { className: string; Icon: TablerIcon }> =
	{
		pending: {
			className:
				"border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200",
			Icon: IconClock,
		},
		approved: {
			className:
				"border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300",
			Icon: IconCheck,
		},
		returned: {
			className:
				"border-orange-200 bg-orange-50 text-orange-900 dark:border-orange-900/60 dark:bg-orange-950/40 dark:text-orange-200",
			Icon: IconArrowBackUp,
		},
		rejected: {
			className: "border-destructive/30 bg-destructive/10 text-destructive dark:bg-destructive/20",
			Icon: IconX,
		},
		expired: {
			className: "text-muted-foreground",
			Icon: IconHourglassEmpty,
		},
		withdrawn: {
			className: "text-muted-foreground",
			Icon: IconArrowBackUp,
		},
		cancelled: {
			className: "text-muted-foreground",
			Icon: IconBan,
		},
	};

function StatusBadge({ status }: { status: SelfServiceRequestStatus }) {
	const { t } = useTranslate();
	const { className, Icon } = statusBadgeStyles[status];

	return (
		<Badge variant="outline" className={className}>
			<Icon aria-hidden="true" />
			{statusLabel(status, t)}
		</Badge>
	);
}

function getPrimaryRequestAction(item: MyRequestsItem, preferFix: boolean) {
	const canFix = item.actions.includes("fix");
	if (preferFix && canFix) return "fix";
	if (item.actions.includes("view")) return "view";
	return canFix ? "fix" : null;
}

function RequestAction({
	item,
	title,
	subtitle,
	titleId,
	allowCancel = true,
	preferFix = false,
}: {
	item: MyRequestsItem;
	title: string;
	subtitle: string;
	titleId: string;
	allowCancel?: boolean;
	preferFix?: boolean;
}) {
	const { t } = useTranslate();
	const [isCancelPending, startCancelTransition] = useTransition();
	const [cancelError, setCancelError] = useState<string | null>(null);
	const invalidateReadiness = useInvalidatePeriodSubmissionReadiness();
	const cancelAction = requestCancelAction(item.sourceType);
	// Cancellation names the request's subject: a time correction's work period, an absence itself.
	const cancelSubject = ownRequestSubject(item);
	const canCancel =
		allowCancel && cancelAction !== null && cancelSubject !== null && item.actions.includes("cancel");
	const primaryAction = getPrimaryRequestAction(item, preferFix);
	const primaryActionLabel =
		primaryAction === "fix"
			? t("myRequests:myRequests.actions.fix", "Fix")
			: primaryAction === "view"
				? t("myRequests:myRequests.actions.view", "View")
				: null;

	if (!primaryActionLabel && !canCancel) {
		return null;
	}

	function handleCancel() {
		if (!cancelAction || !cancelSubject) return;
		setCancelError(null);
		startCancelTransition(async () => {
			try {
				const result = await cancelAction(cancelSubject.id);
				if (result.success) {
					setCancelError(null);
					toast.success(t("myRequests:myRequests.actions.cancelled", "Request cancelled"));
					// A pending request keeps its submission period open (#1350).
					void invalidateReadiness();
					return;
				}

				setCancelError(
					result.error ??
						t(
							"myRequests:myRequests.actions.cancelRequestError",
							"Request could not be cancelled.",
						),
				);
			} catch {
				setCancelError(
					t("myRequests:myRequests.actions.cancelRequestError", "Request could not be cancelled."),
				);
			}
		});
	}

	return (
		<div className="grid gap-2 md:justify-items-end">
			<div className="flex flex-wrap gap-2 md:justify-end">
				{canCancel ? (
					<AlertDialog>
						<AlertDialogTrigger asChild>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								className="text-destructive hover:bg-destructive/10 hover:text-destructive"
								disabled={isCancelPending}
								aria-describedby={titleId}
							>
								{isCancelPending
									? t("myRequests:myRequests.actions.cancelling", "Cancelling…")
									: t("myRequests:myRequests.actions.cancelRequest", "Cancel request")}
							</Button>
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>
									{t(
										"myRequests:myRequests.actions.cancelRequestConfirmation",
										"Cancel this request?",
									)}
								</AlertDialogTitle>
								<AlertDialogDescription>
									{t(
										"myRequests:myRequests.actions.cancelRequestDescription",
										"It is withdrawn from review and can't be reopened. To ask again, submit a new request.",
									)}
								</AlertDialogDescription>
							</AlertDialogHeader>
							<div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm">
								<p className="break-words font-medium">{title}</p>
								<p className="break-words text-muted-foreground">{subtitle}</p>
							</div>
							<AlertDialogFooter>
								<AlertDialogCancel>
									{t("myRequests:myRequests.actions.keepRequest", "Keep request")}
								</AlertDialogCancel>
								<AlertDialogAction
									className={buttonVariants({ variant: "destructive" })}
									onClick={handleCancel}
								>
									{t("myRequests:myRequests.actions.cancelRequest", "Cancel request")}
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				) : null}
				{primaryActionLabel ? (
					<Button asChild size="sm" variant={primaryAction === "fix" ? "default" : "outline"}>
						<Link href={item.href} aria-describedby={titleId}>
							{primaryActionLabel}
						</Link>
					</Button>
				) : null}
			</div>
			{cancelError ? (
				<p role="alert" className="max-w-64 text-destructive text-sm">
					{cancelError}
				</p>
			) : null}
		</div>
	);
}

/**
 * Shown when a period blocker link's request is not pending among the loaded requests: decided,
 * cancelled, older than what is loaded, or not the employee's at all. It says nothing about which,
 * and re-checks period readiness so the blocker does not stay misleadingly actionable.
 */
function FocusedRequestUnavailable() {
	const { t } = useTranslate();
	const invalidateReadiness = useInvalidatePeriodSubmissionReadiness();

	useEffect(() => {
		void invalidateReadiness();
	}, [invalidateReadiness]);

	return (
		<ArrivalNotice>
			{t(
				"myRequests:myRequests.focus.unavailable",
				"This request is no longer pending, or it can't be shown here. Period readiness is being checked again.",
			)}
		</ArrivalNotice>
	);
}

function EmptyState({
	title,
	description,
	action,
}: {
	title: string;
	description: string;
	action?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center">
			<div className="space-y-1">
				<p className="font-medium">{title}</p>
				<p className="text-muted-foreground text-sm">{description}</p>
			</div>
			{action}
		</div>
	);
}
