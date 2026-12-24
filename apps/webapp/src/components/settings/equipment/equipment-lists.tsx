"use client";

import { IconArchive, IconDots, IconListDetails, IconPencil, IconPhoto } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import type { ReactNode } from "react";
import { equipmentItemHref } from "@/components/equipment/equipment-list-state";
import { EquipmentPhotoThumbnail } from "@/components/equipment/equipment-photo";
import { useEquipmentDates } from "@/components/equipment/equipment-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import {
	DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX,
	type EquipmentItemView,
	type EquipmentTypeView,
} from "@/lib/organization/equipment/contracts";
import { Link } from "@/navigation";

/** The "•••" menu of an equipment settings row. */
export function EquipmentRowMenu({
	label,
	disabled,
	children,
}: {
	label: string;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					className="size-8"
					aria-label={label}
					disabled={disabled}
				>
					<IconDots className="size-4" aria-hidden="true" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">{children}</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function EquipmentEditMenuItem({ onClick }: { onClick: () => void }) {
	const { t } = useTranslate();
	return (
		<DropdownMenuItem onClick={onClick}>
			<IconPencil className="size-4" aria-hidden="true" />
			{t("settings.equipment.edit", "Edit")}
		</DropdownMenuItem>
	);
}

function ArchiveMenuItem({ onClick }: { onClick: () => void }) {
	const { t } = useTranslate();
	return (
		<DropdownMenuItem variant="destructive" onClick={onClick}>
			<IconArchive className="size-4" aria-hidden="true" />
			{t("settings.equipment.archive", "Archive")}
		</DropdownMenuItem>
	);
}

function ArchivedBadge() {
	const { t } = useTranslate();
	return (
		<Badge variant="secondary">
			{t("settings.equipment.archived", "Archived")}
		</Badge>
	);
}

export function EquipmentTypeList({
	types,
	pending,
	onEdit,
	onPhoto,
	onAccessories,
	onArchive,
}: {
	types: EquipmentTypeView[];
	pending: boolean;
	onEdit: (type: EquipmentTypeView) => void;
	/** Add, replace or remove the type's photo (#2104). */
	onPhoto: (type: EquipmentTypeView) => void;
	/** Maintain an individually tracked type's default accessories (#2169). */
	onAccessories: (type: EquipmentTypeView) => void;
	onArchive: (type: EquipmentTypeView) => void;
}) {
	const { t } = useTranslate();
	return (
		<div className="rounded-lg border">
			<Table mobileLayout="stacked">
				<TableHeader>
					<TableRow className="hover:bg-transparent">
						<TableHead className="px-4">
							{t("settings.equipment.types.column", "Type")}
						</TableHead>
						<TableHead className="whitespace-normal">
							{t("settings.equipment.types.mode", "Tracking mode")}
						</TableHead>
						<TableHead className="whitespace-normal">
							{t("settings.equipment.types.prefixColumn", "Identifier prefix")}
						</TableHead>
						<TableHead className="whitespace-normal">
							{t("settings.equipment.types.lifespanColumn", "Default lifespan")}
						</TableHead>
						<TableHead className="whitespace-normal">
							{t("settings.equipment.types.returnColumn", "Return default")}
						</TableHead>
						<TableHead className="w-12 px-4">
							<span className="sr-only">
								{t("settings.equipment.actions", "Actions")}
							</span>
						</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{types.map((type) => (
						<TableRow key={type.id}>
							<TableCell className="whitespace-normal px-4">
								<div className="flex min-w-0 items-center gap-2">
									<EquipmentPhotoThumbnail photo={type.photo} size="sm" />
									<div className="flex min-w-0 flex-wrap items-center gap-2">
										<span className="min-w-0 break-words font-medium">{type.name}</span>
										{type.archived ? <ArchivedBadge /> : null}
									</div>
								</div>
							</TableCell>
							<TableCell>
								<Badge variant="outline">
									{type.trackingMode === "individual"
										? t(
												"settings.equipment.types.individual",
												"Individual items",
											)
										: t("settings.equipment.types.quantity", "Quantity")}
								</Badge>
							</TableCell>
							<TableCell>
								{type.trackingMode === "individual" ? (
									type.identifierPrefix ? (
										<Badge variant="outline" className="font-mono" translate="no">
											{type.identifierPrefix}
										</Badge>
									) : (
										<span className="text-sm text-muted-foreground">
											<span className="font-mono" translate="no">
												{DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX}
											</span>{" "}
											{t("settings.equipment.types.prefixDefault", "(default)")}
										</span>
									)
								) : (
									<span className="text-muted-foreground" aria-hidden="true">
										—
									</span>
								)}
							</TableCell>
							<TableCell className="tabular-nums">
								{type.trackingMode === "individual" && type.defaultLifespan ? (
									type.defaultLifespan.unit === "days" ? (
										t(
											"settings.equipment.types.lifespanDays",
											"{count, plural, one {# day} other {# days}}",
											{ count: type.defaultLifespan.value },
										)
									) : (
										t(
											"settings.equipment.types.lifespanMonths",
											"{count, plural, one {# month} other {# months}}",
											{ count: type.defaultLifespan.value },
										)
									)
								) : (
									<span className="text-muted-foreground" aria-hidden="true">
										—
									</span>
								)}
							</TableCell>
							<TableCell>
								{type.defaultReturnRequired ? (
									<Badge variant="secondary">
										{t("settings.equipment.types.required", "Return required")}
									</Badge>
								) : (
									<Badge variant="outline">
										{t("settings.equipment.types.toKeep", "Issued to keep")}
									</Badge>
								)}
							</TableCell>
							<TableCell className="px-4 text-right">
								{!type.archived ? (
									<EquipmentRowMenu
										disabled={pending}
										label={t(
											"settings.equipment.types.actionsNamed",
											"Actions for type {name}",
											{ name: type.name },
										)}
									>
										<EquipmentEditMenuItem onClick={() => onEdit(type)} />
										<DropdownMenuItem onClick={() => onPhoto(type)}>
											<IconPhoto className="size-4" aria-hidden="true" />
											{type.photo
												? t("settings.equipment.photos.typeChange", "Change photo")
												: t("settings.equipment.photos.addOne", "Add photo")}
										</DropdownMenuItem>
										{type.trackingMode === "individual" ? (
											<DropdownMenuItem onClick={() => onAccessories(type)}>
												<IconListDetails className="size-4" aria-hidden="true" />
												{t("settings.equipment.accessories.typeMenu", "Default accessories")}
											</DropdownMenuItem>
										) : null}
										<ArchiveMenuItem onClick={() => onArchive(type)} />
									</EquipmentRowMenu>
								) : null}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function availabilityLabel(
	item: EquipmentItemView,
	t: ReturnType<typeof useTranslate>["t"],
) {
	if (item.archived)
		return t(
			"settings.equipment.items.archivedAvailability",
			"Archived; unavailable for new assignments",
		);
	if (item.inCustody)
		return t(
			"settings.equipment.items.held",
			"Held by employee; unavailable for new issuance",
		);
	if (item.status === "available")
		return t("settings.equipment.items.available", "Available");
	if (item.status === "retired")
		return t("settings.equipment.items.retired", "Retired");
	return t("settings.equipment.items.unavailable", "Unavailable");
}

export function EquipmentItemList({
	items,
	types,
	timezone,
	pending,
	onEditDetails,
	onArchive,
}: {
	items: EquipmentItemView[];
	types: EquipmentTypeView[];
	timezone?: string;
	pending: boolean;
	/** Correct the item's identifier, serial number or type (#2167). */
	onEditDetails: (item: EquipmentItemView) => void;
	onArchive: (item: EquipmentItemView) => void;
}) {
	const { t } = useTranslate();
	const dates = useEquipmentDates(timezone ?? "UTC");
	const typeNames = new Map(types.map((type) => [type.id, type.name]));
	return (
		<div className="rounded-lg border">
			<Table mobileLayout="stacked">
				<TableHeader>
					<TableRow className="hover:bg-transparent">
						<TableHead className="px-4">
							{t("settings.equipment.items.identifier", "Equipment identifier")}
						</TableHead>
						<TableHead>
							{t("settings.equipment.items.type", "Equipment type")}
						</TableHead>
						<TableHead>
							{t("settings.equipment.items.serialColumn", "Serial number")}
						</TableHead>
						<TableHead>
							{t("settings.equipment.items.usableUntil", "Usable until")}
						</TableHead>
						<TableHead>
							{t("settings.equipment.items.status", "Availability")}
						</TableHead>
						<TableHead className="w-12 px-4">
							<span className="sr-only">
								{t("settings.equipment.actions", "Actions")}
							</span>
						</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{items.map((item) => (
						<TableRow key={item.id}>
							<TableCell className="min-w-48 whitespace-normal px-4">
								<div className="flex min-w-0 items-center gap-2">
									<EquipmentPhotoThumbnail photo={item.photo} size="sm" />
									<div className="flex min-w-0 flex-wrap items-center gap-2">
										<Link
											href={equipmentItemHref(item.id)}
											className="wrap-anywhere font-medium underline-offset-4 hover:underline focus-visible:underline"
											translate="no"
										>
											{item.identifier}
										</Link>
										{item.archived ? <ArchivedBadge /> : null}
									</div>
								</div>
							</TableCell>
							<TableCell className="whitespace-normal break-words">
								{typeNames.get(item.typeId)}
							</TableCell>
							<TableCell className="min-w-36 whitespace-normal wrap-anywhere" translate="no">
								{item.serialNumber ?? (
									<span className="text-muted-foreground">
										{t("settings.equipment.notRecorded", "Not recorded")}
									</span>
								)}
							</TableCell>
							<TableCell className="whitespace-normal tabular-nums">
								{item.usableUntilDate ? (
									<span className="flex flex-wrap items-center gap-1.5">
										<time dateTime={item.usableUntilDate}>
											{dates.date(item.usableUntilDate)}
										</time>
										{item.pastUsableUntil ? (
											<Badge variant="destructive">
												{t(
													"settings.equipment.items.pastUsableUntil",
													"Past usable-until date",
												)}
											</Badge>
										) : null}
									</span>
								) : (
									<span className="text-muted-foreground" aria-hidden="true">
										—
									</span>
								)}
							</TableCell>
							<TableCell className="whitespace-normal text-muted-foreground">
								{availabilityLabel(item, t)}
							</TableCell>
							<TableCell className="px-4 text-right">
								{!item.archived ? (
									<EquipmentRowMenu
										disabled={pending}
										label={t(
											"settings.equipment.items.actionsNamed",
											"Actions for item {identifier}",
											{ identifier: item.identifier },
										)}
									>
										<DropdownMenuItem onClick={() => onEditDetails(item)}>
											<IconPencil className="size-4" aria-hidden="true" />
											{t("settings.equipment.itemEdit.menu", "Edit details")}
										</DropdownMenuItem>
										{/* The item page's gallery (#2166): its authority and limits apply. */}
										<DropdownMenuItem asChild>
											<Link href={`${equipmentItemHref(item.id)}#photos`}>
												<IconPhoto className="size-4" aria-hidden="true" />
												{t("settings.equipment.photos.manage", "Manage photos")}
											</Link>
										</DropdownMenuItem>
										<ArchiveMenuItem onClick={() => onArchive(item)} />
									</EquipmentRowMenu>
								) : null}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
