"use client";

import { useTranslate } from "@tolgee/react";
import { useId, useState } from "react";
import { EquipmentAccessoriesPanel } from "@/components/equipment/equipment-accessories";
import { EquipmentItemEditPanel } from "@/components/equipment/equipment-item-edit";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { EquipmentSetupView } from "@/lib/organization/equipment/contracts";
import {
	EquipmentArchiveDialog,
	type EquipmentArchiveTarget,
} from "./equipment-archive-dialog";
import {
	EquipmentItemsCard,
	EquipmentRetentionCard,
	type EquipmentSetupPanel,
	EquipmentSetupPanels,
	EquipmentTypesCard,
} from "./equipment-setup-sections";
import { EquipmentTypePhotoDialog } from "./equipment-type-photo";
import { useEquipmentSetup } from "./use-equipment-setup";

export function EquipmentSettings({
	initialData,
}: {
	initialData: EquipmentSetupView;
}) {
	const { t } = useTranslate();
	const { data, pending, submit, loadType, archive, reload } =
		useEquipmentSetup(initialData);
	const [photoTypeId, setPhotoTypeId] = useState<string | null>(null);
	const [panel, setPanel] = useState<EquipmentSetupPanel | null>(null);
	const [panelOpen, setPanelOpen] = useState(false);
	const [archiveTarget, setArchiveTarget] =
		useState<EquipmentArchiveTarget | null>(null);
	const [showArchived, setShowArchived] = useState(false);
	const [editItemId, setEditItemId] = useState<string | null>(null);
	const [accessoriesTypeId, setAccessoriesTypeId] = useState<string | null>(null);
	const accessoriesType =
		data.types.find((type) => type.id === accessoriesTypeId && !type.archived) ?? null;
	const editItem = data.items.find((item) => item.id === editItemId && !item.archived) ?? null;
	const typeName = (id: string) => data.types.find((type) => type.id === id)?.name ?? "";
	const archivedSwitchId = useId();

	function openPanel(next: EquipmentSetupPanel) {
		setPanel(next);
		setPanelOpen(true);
	}

	async function editType(id: string) {
		const type = await loadType(id);
		if (type) openPanel({ kind: "type", type });
	}

	const types = data.types.filter((type) => showArchived || !type.archived);
	const items = data.items.filter((item) => showArchived || !item.archived);

	return (
		<div className="space-y-6" aria-busy={pending}>
			<p role="status" className="sr-only">
				{pending ? t("settings.equipment.saving", "Saving…") : ""}
			</p>
			<EquipmentRetentionCard
				policy={data.policy}
				pending={pending}
				onEdit={() => openPanel({ kind: "retention" })}
			/>

			<div className="flex flex-wrap items-center justify-end gap-2">
				<Switch
					id={archivedSwitchId}
					checked={showArchived}
					onCheckedChange={setShowArchived}
				/>
				<Label htmlFor={archivedSwitchId}>
					{t("settings.equipment.showArchived", "Show archived records")}
				</Label>
			</div>

			<EquipmentTypesCard
				types={data.types}
				visibleTypes={types}
				pending={pending}
				onAdd={() => openPanel({ kind: "type" })}
				onEdit={(type) => void editType(type.id)}
				onPhoto={(type) => setPhotoTypeId(type.id)}
				onAccessories={(type) => setAccessoriesTypeId(type.id)}
				onArchive={setArchiveTarget}
			/>
			<EquipmentAccessoriesPanel
				title={t("settings.equipment.accessories.typeTitle", "Default accessories")}
				description={t(
					"settings.equipment.accessories.typeDescription",
					"New items of this type start with these accessories. Existing items keep their own lists.",
				)}
				accessories={accessoriesType?.accessories ?? null}
				revisionKey={accessoriesType ? `${accessoriesType.id}:${accessoriesType.revision}` : "none"}
				open={accessoriesType !== null}
				onOpenChange={(open) => {
					if (!open) setAccessoriesTypeId(null);
				}}
				save={async (accessories, requestId) =>
					accessoriesType !== null &&
					(await submit({
						kind: "set_type_accessories",
						requestId,
						id: accessoriesType.id,
						expectedRevision: accessoriesType.revision,
						accessories,
					})) !== false
				}
			/>
			{/* Keyed by type so one type's upload results never show for another. */}
			<EquipmentTypePhotoDialog
				key={photoTypeId ?? "closed"}
				type={data.types.find((type) => type.id === photoTypeId) ?? null}
				onClose={() => setPhotoTypeId(null)}
				onChanged={() => void reload()}
			/>

			<EquipmentItemsCard
				data={data}
				visibleItems={items}
				pending={pending}
				onRegister={() => openPanel({ kind: "item" })}
				onBulkRegister={() => openPanel({ kind: "bulk_items" })}
				onEditDetails={(item) => setEditItemId(item.id)}
				onArchive={setArchiveTarget}
			/>
			<EquipmentItemEditPanel
				item={editItem ? { ...editItem, typeName: typeName(editItem.typeId) } : null}
				types={data.selectableTypes.filter((type) => type.trackingMode === "individual")}
				open={editItem !== null}
				onOpenChange={(open) => {
					if (!open) setEditItemId(null);
				}}
				onSaved={reload}
			/>

			<EquipmentSetupPanels
				panel={panel}
				open={panelOpen}
				onOpenChange={setPanelOpen}
				data={data}
				submit={submit}
				pending={pending}
				onPhotosSaved={() => void reload()}
				onReload={reload}
			/>
			<EquipmentArchiveDialog
				target={archiveTarget}
				pending={pending}
				onClose={() => setArchiveTarget(null)}
				onConfirm={async (target) => {
					// The dialog stays open until the archive settles; a failure keeps it open.
					if (await archive(target)) setArchiveTarget(null);
				}}
			/>
		</div>
	);
}
