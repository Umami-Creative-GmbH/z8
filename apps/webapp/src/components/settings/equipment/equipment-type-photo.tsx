"use client";

import { IconTrash } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	EquipmentPhotoPicker,
	EquipmentPhotoThumbnail,
	EquipmentPhotoUploadResults,
} from "@/components/equipment/equipment-photo";
import {
	EQUIPMENT_PHOTO_REFUSALS,
	PHOTO_CHANGE_FAILED,
} from "@/components/equipment/equipment-photo-refusals";
import { useEquipmentPhotoUploads } from "@/components/equipment/use-equipment-photo-uploads";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import type { EquipmentTypeView } from "@/lib/organization/equipment/contracts";
import { deleteEquipmentPhoto } from "@/lib/organization/equipment/photo-actions";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";

/**
 * A type's one photo (#2104), managed by owners and admins as part of setup:
 * add, replace (a new upload replaces it) or remove it for good. Items of the
 * type show it until they have a cover of their own.
 */
export function EquipmentTypePhotoDialog({
	type,
	onClose,
	onChanged,
}: {
	type: EquipmentTypeView | null;
	onClose: () => void;
	onChanged: () => void;
}) {
	const { t } = useTranslate();
	const [removing, setRemoving] = useState(false);
	const uploads = useEquipmentPhotoUploads({ onSaved: onChanged });
	const photo = type?.photo ?? null;
	async function remove() {
		if (!photo) return;
		setRemoving(true);
		const result = await deleteEquipmentPhoto({ photoId: photo.id }).catch(() => null);
		setRemoving(false);
		if (result?.success && result.data.ok) {
			onChanged();
			return;
		}
		toast.error(
			actionErrorMessage(
				t,
				!result
					? undefined
					: result.success
						? { refusal: result.data.ok ? null : result.data.reason }
						: result,
				EQUIPMENT_PHOTO_REFUSALS,
				PHOTO_CHANGE_FAILED,
			),
		);
	}
	return (
		<Dialog
			open={!!type}
			onOpenChange={(open) => {
				if (!open && !removing && !uploads.busy) onClose();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{t("settings.equipment.photos.typeTitle", "Photo of {name}", {
							name: type?.name ?? "",
						})}
					</DialogTitle>
					<DialogDescription>
						{t(
							"settings.equipment.photos.typeHelp",
							"Items of this type show this photo until they have a cover photo of their own. A new photo replaces the current one.",
						)}
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					<EquipmentPhotoThumbnail
						photo={photo}
						size="lg"
						alt={t("settings.equipment.photos.typeImage", "Photo of {name}", {
							name: type?.name ?? "",
						})}
						className="size-32"
					/>
					{type && !type.archived ? (
						<>
							<EquipmentPhotoPicker
								multiple={false}
								label={
									photo
										? t("settings.equipment.photos.replace", "Replace photo")
										: t("settings.equipment.photos.addOne", "Add photo")
								}
								disabled={uploads.busy || removing}
								onFiles={(files) =>
									void uploads.upload({ kind: "type", typeId: type.id }, files.slice(0, 1))
								}
							/>
							<EquipmentPhotoUploadResults
								entries={uploads.entries}
								onRetry={(id) => void uploads.retry(id)}
							/>
						</>
					) : null}
				</div>
				<DialogFooter>
					{photo && type && !type.archived ? (
						<Button
							type="button"
							variant="outline"
							disabled={removing || uploads.busy}
							onClick={() => void remove()}
						>
							<IconTrash className="size-4" aria-hidden="true" />
							{t("settings.equipment.photos.remove", "Remove photo")}
						</Button>
					) : null}
					<Button type="button" onClick={onClose} disabled={removing || uploads.busy}>
						{t("common.close", "Close")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
