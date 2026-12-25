"use client";

import { IconAlertTriangle, IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import { useId, useTransition } from "react";
import { DataTableToolbar } from "@/components/data-table-server/data-table-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	DOCUMENT_REQUEST_STATUS_FILTERS,
	type DocumentRequestOverviewFilters,
	type DocumentRequestStatusFilter,
	type ManagedDocumentRequestView,
} from "@/lib/personnel-file/document-request-overview";
import { personnelFilePath } from "@/lib/personnel-file/paths";
import { Link, useRouter } from "@/navigation";
import { useDocumentRequestLabels } from "./document-request-labels";
import { DocumentRequestList } from "./document-request-list";
import { DocumentRequestOfficerActions } from "./document-request-officer-actions";

const PATH = "/personnel-files/document-requests";
const DEFAULT_STATUS: DocumentRequestStatusFilter = "active";

export interface DocumentRequestsOverviewProps {
	/** The filters, with the page the server actually returned. */
	filters: DocumentRequestOverviewFilters;
	rows: ManagedDocumentRequestView[];
	pageCount: number;
	/** The organization's today (`YYYY-MM-DD`): the earliest new deadline. */
	today: string;
	/** The organization's timezone: history times are shown in it. */
	timezone: string;
	/** Retained records after a failed read are useful context, not current decision targets. */
	decisionsAvailable?: boolean;
}

/**
 * The officer "Document requests" page's list (#1403): the requests the
 * viewer covers, across employees, with status and overdue filters in the
 * URL (the page reloads the list on the server), and edit and cancel for open
 * and submitted requests.
 */
export function DocumentRequestsOverview(props: DocumentRequestsOverviewProps) {
	const { t } = useTranslate();
	const { push, refresh } = useRouter();
	const searchParams = useSearchParams();
	const [isPending, startTransition] = useTransition();
	const labels = useDocumentRequestLabels();
	const statusId = useId();
	const titleId = useId();
	const { filters } = props;
	const { page } = filters;

	const statusLabels: Record<DocumentRequestStatusFilter, string> = {
		active: t("settings.personnelFiles.requests.page.filters.active", "Open and submitted"),
		...labels.statuses,
		all: t("settings.personnelFiles.requests.page.filters.all", "All statuses"),
	};

	function update(changes: Record<string, string | number | null>) {
		const params = new URLSearchParams(searchParams.toString());
		for (const [key, value] of Object.entries(changes)) {
			if (value === null || value === "") params.delete(key);
			else params.set(key, String(value));
		}
		if (!Object.hasOwn(changes, "page")) params.delete("page");
		const query = params.toString();
		startTransition(() => {
			push(query ? `${PATH}?${query}` : PATH);
		});
	}

	return (
		<section className="min-w-0" aria-labelledby={titleId} aria-busy={isPending}>
			<Card layout="split">
				<CardHeader>
					<CardTitle as="h2" id={titleId}>
						{t("settings.personnelFiles.requests.page.records", "Request records")}
					</CardTitle>
					<CardDescription className="tabular-nums">
						{t(
							"settings.personnelFiles.requests.page.pageRecords",
							"{count, plural, one {# request on this page} other {# requests on this page}}",
							{ count: props.rows.length },
						)}
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					<DataTableToolbar
						filterControls={
							<div className="flex min-w-0 flex-wrap items-end gap-3">
								<div className="flex min-w-48 flex-col gap-1.5">
									<span id={statusId} className="text-sm font-medium">
										{t("settings.personnelFiles.requests.page.filters.status", "Status")}
									</span>
									<Select
										value={filters.status}
										onValueChange={(status) =>
											update({ status: status === DEFAULT_STATUS ? null : status })
										}
										disabled={isPending}
									>
										<SelectTrigger aria-labelledby={statusId} className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{DOCUMENT_REQUEST_STATUS_FILTERS.map((status) => (
												<SelectItem key={status} value={status}>
													{statusLabels[status]}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
								<Button
									type="button"
									variant={filters.overdue ? "default" : "outline"}
									aria-pressed={filters.overdue}
									disabled={isPending}
									onClick={() => update({ overdue: filters.overdue ? null : "1" })}
								>
									<IconAlertTriangle aria-hidden="true" className="size-4" />
									{t("settings.personnelFiles.requests.page.filters.overdue", "Only overdue")}
								</Button>
							</div>
						}
					/>

					{props.rows.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.personnelFiles.requests.page.empty",
								"No document requests match the filters.",
							)}
						</p>
					) : (
						<DocumentRequestList
							requests={props.rows}
							timezone={props.timezone}
							subject={(request) => (
								<div className="flex flex-wrap items-center gap-2 text-sm">
									<Link
										href={personnelFilePath(request.employeeId)}
										className="font-medium underline-offset-4 hover:underline"
									>
										{request.employeeName}
									</Link>
									{request.employeeNumber ? (
										<span className="text-muted-foreground tabular-nums">
											{t(
												"settings.personnelFiles.requests.page.employeeNumber",
												"Personnel no. {number}",
												{ number: request.employeeNumber },
											)}
										</span>
									) : null}
									{request.overdue ? (
										<Badge variant="outline">{labels.statuses[request.status]}</Badge>
									) : null}
									{request.status === "open" &&
									request.history.some((event) => event.kind === "returned") ? (
										<Badge variant="outline">
											{t(
												"settings.personnelFiles.requests.page.returned",
												"Returned for resubmission",
											)}
										</Badge>
									) : null}
									{request.isFormer ? (
										<Badge variant="secondary">
											{t("settings.personnelFiles.area.former", "Former employee")}
										</Badge>
									) : null}
								</div>
							)}
							actions={
								props.decisionsAvailable === false
									? undefined
									: (request) => (
											<DocumentRequestOfficerActions
												request={request}
												today={props.today}
												onChanged={refresh}
											/>
										)
							}
						/>
					)}

					{props.pageCount > 1 ? (
						<nav
							aria-label={t("settings.personnelFiles.requests.page.pages", "Request pages")}
							className="flex flex-wrap items-center justify-end gap-2 border-t pt-4 text-sm"
						>
							<span className="tabular-nums">
								{t(
									"settings.personnelFiles.requests.page.pagination",
									"Page {page} of {pageCount}",
									{
										page,
										pageCount: props.pageCount,
									},
								)}
							</span>
							<Button
								type="button"
								variant="outline"
								size="icon"
								disabled={isPending || page <= 1}
								onClick={() => update({ page: page - 1 })}
								aria-label={t("settings.personnelFiles.requests.page.previous", "Previous page")}
							>
								<IconChevronLeft aria-hidden="true" className="size-4" />
							</Button>
							<Button
								type="button"
								variant="outline"
								size="icon"
								disabled={isPending || page >= props.pageCount}
								onClick={() => update({ page: page + 1 })}
								aria-label={t("settings.personnelFiles.requests.page.next", "Next page")}
							>
								<IconChevronRight aria-hidden="true" className="size-4" />
							</Button>
						</nav>
					) : null}
				</CardContent>
			</Card>
		</section>
	);
}
