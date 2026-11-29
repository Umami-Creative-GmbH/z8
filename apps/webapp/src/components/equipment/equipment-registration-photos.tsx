"use client";

import { IconX } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getEquipmentAssignment } from "@/lib/organization/equipment/actions";
import { MAX_EQUIPMENT_ITEM_PHOTOS } from "@/lib/organization/equipment/photo-types";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { EquipmentPhotoPicker } from "./equipment-photo";
import { EQUIPMENT_PHOTO_REFUSALS, PHOTO_UPLOAD_FAILED } from "./equipment-photo-refusals";
import { uploadEquipmentPhotoFiles } from "./use-equipment-photo-uploads";

/**
 * Photos chosen while registering an item (#2104). They upload once the
 * registration is recorded, for the new item, even after its form has closed;
 * the outcome is reported as a toast.
 */
export function useRegistrationPhotos(onSaved: () => void) {
	const { t } = useTranslate();
	const [files, setFiles] = useState<File[]>([]);
	async function upload(itemId: string | null | undefined) {
		if (!files.length) return;
		const result = itemId
			? await uploadEquipmentPhotoFiles({ kind: "item", itemId }, files)
			: { saved: 0, failed: files.length, failure: undefined };
		if (result.saved) {
			toast.success(
				t(
					"settings.equipment.photos.addedCount",
					"{count, plural, one {# photo added.} other {# photos added.}}",
					{ count: result.saved },
				),
			);
			onSaved();
		}
		if (result.failed)
			toast.error(
				t(
					"settings.equipment.photos.registrationFailed",
					"{count, plural, one {# photo was not added: {reason}} other {# photos were not added: {reason}}} Add them on the item's page.",
					{
						count: result.failed,
						reason: actionErrorMessage(
							t,
							result.failure,
							EQUIPMENT_PHOTO_REFUSALS,
							PHOTO_UPLOAD_FAILED,
						),
					},
				),
			);
	}
	/** After registering and issuing at once: the command saved the assignment, which names the item. */
	async function uploadForAssignment(assignmentId: string) {
		if (!files.length) return;
		const read = await getEquipmentAssignment(assignmentId).catch(() => null);
		await upload(
			read?.success
				? read.data.assignments.find((assignment) => assignment.id === assignmentId)?.itemId
				: null,
		);
	}
	return { files, setFiles, upload, uploadForAssignment };
}

/** The optional photos of an item being registered, before anything is uploaded. */
export function RegistrationPhotoField({
	files,
	onChange,
	disabled,
}: {
	files: File[];
	onChange: (files: File[]) => void;
	disabled?: boolean;
}) {
	const { t } = useTranslate();
	return (
		<div className="space-y-2 sm:col-span-2">
			<EquipmentPhotoPicker
				label={t("settings.equipment.photos.registrationLabel", "Photos (optional)")}
				disabled={disabled || files.length >= MAX_EQUIPMENT_ITEM_PHOTOS}
				onFiles={(chosen) => onChange([...files, ...chosen].slice(0, MAX_EQUIPMENT_ITEM_PHOTOS))}
			/>
			{files.length ? (
				<ul
					className="space-y-1 text-sm"
					aria-label={t("settings.equipment.photos.chosen", "Chosen photos")}
				>
					{files.map((file, index) => (
						<li
							key={`${file.name}:${file.size}:${file.lastModified}`}
							className="flex min-w-0 items-center justify-between gap-2 rounded-md border px-3 py-1.5"
						>
							<span className="truncate">{file.name}</span>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								className="size-7"
								disabled={disabled}
								aria-label={t("settings.equipment.photos.unchoose", "Remove {name}", {
									name: file.name,
								})}
								onClick={() => onChange(files.filter((_, i) => i !== index))}
							>
								<IconX className="size-4" aria-hidden="true" />
							</Button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
