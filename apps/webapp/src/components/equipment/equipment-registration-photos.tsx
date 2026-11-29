"use client";

import { IconX } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
	const [chosenCover, setCover] = useState<File | null>(null);
	// The first chosen photo is the cover until staff mark another one.
	const cover = chosenCover && files.includes(chosenCover) ? chosenCover : files[0];
	async function upload(itemId: string | null | undefined) {
		if (!files.length) return;
		const result = itemId
			? await uploadEquipmentPhotoFiles({ kind: "item", itemId }, files, cover)
			: { saved: 0, failed: files.length, failure: undefined, coverFailed: false };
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
		if (result.coverFailed)
			toast.error(
				t(
					"settings.equipment.photos.registrationCoverFailed",
					"The photos were saved, but the cover you chose was not applied. You can change the cover on the item's page.",
				),
			);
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
	return { files, setFiles, cover, setCover, upload, uploadForAssignment };
}

/**
 * The optional photos of an item being registered, before anything is uploaded.
 * Staff mark which one becomes the cover.
 */
export function RegistrationPhotoField({
	photos: { files, setFiles: onChange, cover, setCover },
	disabled,
}: {
	photos: Pick<
		ReturnType<typeof useRegistrationPhotos>,
		"files" | "setFiles" | "cover" | "setCover"
	>;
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
				<RadioGroup
					value={cover ? String(files.indexOf(cover)) : undefined}
					onValueChange={(value) => setCover(files[Number(value)] ?? null)}
					disabled={disabled}
					aria-label={t("settings.equipment.photos.registrationCover", "Cover photo")}
					className="gap-1 text-sm"
				>
					{files.map((file, index) => (
						<div
							key={`${file.name}:${file.size}:${file.lastModified}`}
							className="flex min-w-0 items-center justify-between gap-2 rounded-md border px-3 py-1.5"
						>
							<label className="flex min-w-0 items-center gap-2">
								<RadioGroupItem
									value={String(index)}
									aria-label={t("settings.equipment.photos.useAsCover", "Use {name} as cover", {
										name: file.name,
									})}
								/>
								<span className="truncate">{file.name}</span>
								{file === cover ? (
									<Badge variant="secondary" className="shrink-0">
										{t("settings.equipment.photos.cover", "Cover")}
									</Badge>
								) : null}
							</label>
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
						</div>
					))}
				</RadioGroup>
			) : null}
		</div>
	);
}
