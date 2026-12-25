"use client";
import {
	IconArchive,
	IconBan,
	IconChevronRight,
	IconCircleCheck,
	IconPackageExport,
	IconPackageImport,
	IconPencil,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { type ReactNode, useState } from "react";
import { BackLink } from "@/components/travel-expenses/back-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import {
	compareInstants,
	comparePlainDates,
	parseInstant,
	parsePlainDate,
} from "@/lib/datetime/temporal-core";
import type {
	EquipmentAssignmentView,
	EquipmentReadinessItemView,
	EquipmentView,
} from "@/lib/organization/equipment/contracts";
import { Link, useRouter } from "@/navigation";
import { EquipmentAccessoryList, EquipmentItemAccessoriesPanel } from "./equipment-accessories";
import { AccessoryLines, AssignmentAccessories, OwedAccessoriesText } from "./equipment-assignment-accessories";
import { EquipmentAnonymousReceipt } from "./equipment-anonymous-receipt";
import { PrintHandoutButton } from "./equipment-handout-print";
import { EquipmentRefreshButton } from "./equipment-header-actions";
import { ExceptionReceiptButton } from "./equipment-history";
import { EquipmentItemEditPanel } from "./equipment-item-edit";
import { assignmentHref, equipmentItemHref } from "./equipment-list-state";
import { issuanceAvailability, useEquipmentPanels } from "./equipment-panels";
import {
	CleanedHistoryNote,
	hasCustodyWork,
	ItemAvailability,
	ReadinessConfirmation,
	type ReadinessKind,
	readinessLabel,
} from "./equipment-readiness";
import { AssignmentStatusBadge, HolderIdentity, useEquipmentDates } from "./equipment-status";

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="min-w-0 space-y-1">
			<dt className="text-xs text-muted-foreground">{label}</dt>
			<dd className="break-words font-medium">{children}</dd>
		</div>
	);
}

function ItemFacts({
	item,
	timezone,
}: {
	item: EquipmentReadinessItemView;
	timezone: string;
}) {
	const { t } = useTranslate();
	const dates = useEquipmentDates(timezone);
	const title = t("settings.equipment.item.details", "Item details");
	return (
		<Card className="gap-4" role="region" aria-label={title}>
			<CardHeader>
				<h2 className="font-semibold leading-none">{title}</h2>
			</CardHeader>
			<CardContent>
				<dl className="grid grid-cols-2 gap-x-6 gap-y-5 text-sm @3xl/main:grid-cols-3 @7xl/main:grid-cols-4">
					<Fact label={t("settings.equipment.handover.identifier", "Equipment identifier")}>
						<span translate="no">{item.identifier}</span>
					</Fact>
					<Fact label={t("settings.equipment.handover.serialNumber", "Serial number")}>
						{item.serialNumber ? <span translate="no">{item.serialNumber}</span> : "—"}
					</Fact>
					<Fact label={t("settings.equipment.handover.type", "Equipment type")}>
						{item.typeName}
					</Fact>
					<Fact label={t("settings.equipment.items.usableUntil", "Usable until")}>
						{item.usableUntilDate ? (
							<time dateTime={item.usableUntilDate} className="tabular-nums">
								{dates.date(item.usableUntilDate)}
							</time>
						) : (
							"—"
						)}
					</Fact>
					<Fact label={t("settings.equipment.items.availability", "Availability")}>
						{item.status === "available"
							? t("settings.equipment.readiness.available", "Available")
							: readinessLabel(item.status, t)}
					</Fact>
					<Fact label={t("settings.equipment.item.custody", "Custody")}>
						{item.inCustody
							? t("settings.equipment.custody.held", "Held by employee")
							: t("settings.equipment.item.inStock", "In stock")}
					</Fact>
					<Fact label={t("settings.equipment.item.archive", "Archive state")}>
						{item.archived
							? t("settings.equipment.readiness.archived", "Archived")
							: t("settings.equipment.item.active", "Active")}
					</Fact>
				</dl>
			</CardContent>
		</Card>
	);
}

/** What the item comes with (#2169); read-only once the item or its type is archived. */
function ItemAccessories({
	item,
	pending,
	onEdit,
}: {
	item: EquipmentReadinessItemView;
	pending: boolean;
	onEdit: () => void;
}) {
	const { t } = useTranslate();
	const title = t("settings.equipment.accessories.title", "Accessories");
	return (
		<Card className="gap-4" role="region" aria-label={title}>
			<CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
				<h2 className="font-semibold leading-none">{title}</h2>
				{!item.archived && !item.typeArchived ? (
					<Button variant="outline" size="sm" disabled={pending} onClick={onEdit}>
						<IconPencil className="size-4" aria-hidden="true" />
						{t("settings.equipment.accessories.edit", "Edit accessories")}
					</Button>
				) : null}
			</CardHeader>
			<CardContent className="space-y-2">
				<EquipmentAccessoryList accessories={item.accessories} />
				{!item.archived && item.typeArchived ? (
					<p className="text-sm text-muted-foreground">
						{t(
							"settings.equipment.accessories.typeArchived",
							"This item's type is archived, so its accessories can no longer change.",
						)}
					</p>
				) : null}
			</CardContent>
		</Card>
	);
}

/** Who holds the item now, with a way into that assignment. */
function CurrentHolder({
	item,
	assignment,
	timezone,
}: {
	item: EquipmentReadinessItemView;
	assignment: EquipmentAssignmentView | undefined;
	timezone: string;
}) {
	const { t } = useTranslate();
	const title = t("settings.equipment.item.holder", "Current holder");
	return (
		<Card className="gap-4" role="region" aria-label={title}>
			<CardHeader>
				<h2 className="font-semibold leading-none">{title}</h2>
			</CardHeader>
			<CardContent className="space-y-3 text-sm">
				{assignment ? (
					<>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<HolderIdentity
								employeeId={assignment.employeeId}
								name={assignment.holderName}
								image={assignment.holderImage}
								former={assignment.former}
								size="md"
							/>
							<AssignmentStatusBadge assignment={assignment} />
						</div>
						<Link
							href={assignmentHref(assignment.id, equipmentItemHref(item.id))}
							className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
						>
							{t("settings.equipment.item.openAssignment", "Open assignment")}
							<IconChevronRight className="size-4" aria-hidden="true" />
						</Link>
						<AssignmentAccessories assignment={assignment} timezone={timezone} />
						{assignment.handoutId ? (
							<div>
								<PrintHandoutButton
									handoutId={assignment.handoutId}
									defaultLanguage={assignment.handoutLanguage}
									size="sm"
								/>
							</div>
						) : null}
					</>
				) : item.inCustody ? (
					<p className="text-muted-foreground">
						{item.personalHistoryCleaned
							? t(
									"settings.equipment.item.holderRemoved",
									"The holder's personal history was removed.",
								)
							: t("settings.equipment.item.holderOutOfScope", "Held outside your equipment scope.")}
					</p>
				) : (
					<p className="text-muted-foreground">
						{t("settings.equipment.item.notHeld", "Nobody holds this item.")}
					</p>
				)}
			</CardContent>
		</Card>
	);
}

/**
 * Newest first: by the latest actual handover date (receipt, else issue), then by
 * when that handover was recorded, then by assignment ID so the order is stable.
 */
function newestEndedFirst(left: EquipmentAssignmentView, right: EquipmentAssignmentView) {
	const last = (assignment: EquipmentAssignmentView) => assignment.receipt ?? assignment.issue;
	const a = last(left);
	const b = last(right);
	if (a.actualDate && b.actualDate) {
		const byDate = comparePlainDates(parsePlainDate(b.actualDate), parsePlainDate(a.actualDate));
		if (byDate) return byDate;
	} else if (a.actualDate || b.actualDate) return a.actualDate ? -1 : 1;
	const byRecorded = compareInstants(parseInstant(b.recordedAt), parseInstant(a.recordedAt));
	if (byRecorded) return byRecorded;
	return right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
}

/** Retained, in-scope assignments that ended, newest first. */
function EarlierAssignments({
	item,
	assignments,
	timezone,
}: {
	item: EquipmentReadinessItemView;
	assignments: EquipmentAssignmentView[];
	timezone: string;
}) {
	const { t } = useTranslate();
	const dates = useEquipmentDates(timezone);
	const title = t("settings.equipment.item.earlier", "Earlier assignments");
	const dated = (value: string | null | undefined) =>
		value ? <time dateTime={value}>{dates.date(value)}</time> : "—";
	return (
		<Card className="gap-0 py-0" role="region" aria-label={title}>
			<CardHeader className="py-5">
				<h2 className="font-semibold leading-none">{title}</h2>
			</CardHeader>
			{item.personalHistoryCleaned ? (
				<div className="border-t px-6 py-4">
					<CleanedHistoryNote />
				</div>
			) : null}
			{assignments.length ? (
				<ul className="divide-y border-t">
					{assignments.map((assignment) => (
						<li key={assignment.id}>
							<Link
								href={assignmentHref(assignment.id, equipmentItemHref(item.id))}
								className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
							>
								<span className="flex min-w-0 flex-col gap-0.5">
									<span className="truncate font-medium">{assignment.holderName}</span>
									<span className="text-muted-foreground tabular-nums">
										{dated(assignment.issue.actualDate)} – {dated(assignment.receipt?.actualDate)}
									</span>
									<OwedAccessoriesText assignment={assignment} className="text-muted-foreground" />
								</span>
								<AssignmentStatusBadge assignment={assignment} />
							</Link>
							{assignment.accessories.length ? (
								<div className="px-6 pb-4">
									<AccessoryLines
										accessories={assignment.accessories}
										label={t(
											"settings.equipment.item.accessoriesWith",
											"Accessories with {holder}",
											{ holder: assignment.holderName },
										)}
									/>
								</div>
							) : null}
							{assignment.handoutId ? (
								<div className="px-6 pb-4">
									<PrintHandoutButton
										handoutId={assignment.handoutId}
										defaultLanguage={assignment.handoutLanguage}
										size="sm"
										accessibleName={t(
											"settings.equipment.item.printHandoutFor",
											"Print handout PDF for {holder}",
											{ holder: assignment.holderName },
										)}
									/>
								</div>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<p className="border-t px-6 py-4 text-sm text-muted-foreground">
					{t("settings.equipment.item.noEarlier", "No earlier assignments in your scope.")}
				</p>
			)}
		</Card>
	);
}

/**
 * One individually identified item's page (#2103), which its label opens: its
 * facts, current holder, retained earlier assignments and the actions the reader
 * may take now. `photos` and `labelAction` are the places for equipment photos
 * (#2104) and label printing (#2105).
 */
export function EquipmentItemDetail({
	item,
	data,
	photos,
	labelAction,
	typeOptions = [],
}: {
	item: EquipmentReadinessItemView;
	data: EquipmentView;
	photos?: ReactNode;
	labelAction?: ReactNode;
	/** Types the item may be corrected to (#2167); empty once its type is fixed. */
	typeOptions?: { id: string; name: string }[];
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const [editing, setEditing] = useState(false);
	const [editingAccessories, setEditingAccessories] = useState(false);
	const { open, panel, pending } = useEquipmentPanels(data);
	const dates = useEquipmentDates(data.timezone);
	const [confirmation, setConfirmation] = useState<{
		item: EquipmentReadinessItemView;
		kind: ReadinessKind;
	} | null>(null);
	const current = data.assignments.find((assignment) => assignment.held);
	const earlier = data.assignments
		.filter((assignment) => assignment !== current)
		.toSorted(newestEndedFirst);
	const issuable =
		issuanceAvailability(data).canIssue &&
		data.availableItems.some((available) => available.id === item.id);
	const confirm = (kind: ReadinessKind) => setConfirmation({ item, kind });
	return (
		<>
			<div>
				<BackLink href="/equipment">
					{t("settings.equipment.detail.back", "Back to equipment")}
				</BackLink>
			</div>
			<PageHeader
				title={<span translate="no">{item.identifier}</span>}
				scope={<ItemAvailability item={item} />}
				description={
					<div className="space-y-1">
						<p>
							{[
								item.typeName,
								item.serialNumber
									? t("settings.equipment.detail.serial", "Serial {serial}", {
											serial: item.serialNumber,
										})
									: null,
							]
								.filter(Boolean)
								.join(" · ")}
						</p>
						<p className="tabular-nums">
							{t("settings.equipment.overview.asOf", "As of {date} ({timezone})", {
								date: dates.date(data.today),
								timezone: data.timezone,
							})}
						</p>
					</div>
				}
				actions={<EquipmentRefreshButton />}
			/>
			<div className="grid items-start gap-6 @5xl/main:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="flex min-w-0 flex-col gap-6">
					{photos}
					<ItemFacts item={item} timezone={data.timezone} />
					<div className="flex flex-wrap items-center gap-2">
						{!item.archived ? (
							<Button variant="outline" disabled={pending} onClick={() => setEditing(true)}>
								<IconPencil className="size-4" aria-hidden="true" />
								{t("settings.equipment.itemEdit.menu", "Edit details")}
							</Button>
						) : null}
						{issuable ? (
							<Button disabled={pending} onClick={() => open({ kind: "issue", itemId: item.id })}>
								<IconPackageExport className="size-4" aria-hidden="true" />
								{t("settings.equipment.custody.issue", "Issue equipment")}
							</Button>
						) : null}
						{current?.canReceive ? (
							<Button
								disabled={pending}
								onClick={() => open({ kind: "receipt", assignmentId: current.id })}
							>
								<IconPackageImport className="size-4" aria-hidden="true" />
								{t("settings.equipment.handover.receive", "Record receipt")}
							</Button>
						) : null}
						{current && data.canManage
							? current.exceptions
									.filter((exception) => exception.canReceive)
									.map((exception) => (
										<ExceptionReceiptButton
											key={exception.id}
											exception={exception}
											disabled={pending}
											onClick={() =>
												open({
													kind: "exception_receipt",
													assignmentId: current.id,
													exceptionId: exception.id,
												})
											}
										/>
									))
							: null}
						{item.canClear ? (
							<Button variant="outline" disabled={pending} onClick={() => confirm("clear_item")}>
								<IconCircleCheck className="size-4" aria-hidden="true" />
								{t("settings.equipment.readiness.clear", "Clear for issue")}
							</Button>
						) : null}
						{item.canMarkUnavailable ? (
							<Button
								variant="outline"
								disabled={pending}
								onClick={() => confirm("mark_item_unavailable")}
							>
								<IconBan className="size-4" aria-hidden="true" />
								{t("settings.equipment.readiness.markUnavailable", "Mark unavailable")}
							</Button>
						) : null}
						{item.canRetire ? (
							<Button variant="outline" disabled={pending} onClick={() => confirm("retire_item")}>
								<IconArchive className="size-4" aria-hidden="true" />
								{t("settings.equipment.readiness.retire", "Retire item")}
							</Button>
						) : null}
						{labelAction}
					</div>
					<ItemAccessories
						item={item}
						pending={pending}
						onEdit={() => setEditingAccessories(true)}
					/>
					<EarlierAssignments item={item} assignments={earlier} timezone={data.timezone} />
				</div>
				<div className="flex min-w-0 flex-col gap-4">
					<CurrentHolder item={item} assignment={current} timezone={data.timezone} />
					{hasCustodyWork(item) ? (
						<Card className="gap-4">
							<CardContent className="space-y-3">
								<EquipmentAnonymousReceipt
									item={item}
									today={data.today}
									timezone={data.timezone}
								/>
							</CardContent>
						</Card>
					) : null}
				</div>
			</div>
			<ReadinessConfirmation confirmation={confirmation} onClose={() => setConfirmation(null)} />
			<EquipmentItemEditPanel
				item={item}
				types={typeOptions}
				open={editing}
				onOpenChange={setEditing}
				onSaved={() => router.refresh()}
			/>
			<EquipmentItemAccessoriesPanel
				item={item}
				open={editingAccessories}
				onOpenChange={setEditingAccessories}
				onSaved={() => router.refresh()}
			/>
			{panel}
		</>
	);
}
