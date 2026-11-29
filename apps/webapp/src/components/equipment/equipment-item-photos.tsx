"use client";

import { IconStar, IconTrash } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import {
	deleteEquipmentPhoto,
	setEquipmentPhotoCover,
} from "@/lib/organization/equipment/photo-actions";
import {
	type EquipmentItemPhotos as Photos,
	type EquipmentPhotoView,
	MAX_EQUIPMENT_ITEM_PHOTOS,
} from "@/lib/organization/equipment/photo-types";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { useRouter } from "@/navigation";
import {
	EquipmentPhotoPicker,
	EquipmentPhotoThumbnail,
	EquipmentPhotoUploadResults,
} from "./equipment-photo";
import { EQUIPMENT_PHOTO_REFUSALS, PHOTO_CHANGE_FAILED } from "./equipment-photo-refusals";
import { useEquipmentPhotoUploads } from "./use-equipment-photo-uploads";

/**
 * One item's photos on its page (#2104): up to ten, one of them the cover that
 * shows wherever the item appears. Staff who may manage the item's availability
 * add photos, choose the cover and remove photos; removal deletes for good.
 */
export function EquipmentItemPhotos({
	item,
	photos,
}: {
	item: { id: string; identifier: string };
	photos: Photos;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [removing, setRemoving] = useState<{ photo: EquipmentPhotoView; number: number } | null>(
		null,
	);
	const uploads = useEquipmentPhotoUploads({ onSaved: () => router.refresh() });
	const title = t("settings.equipment.photos.title", "Photos");
	const full = photos.photos.length >= MAX_EQUIPMENT_ITEM_PHOTOS;
	const alt = (number: number) =>
		t("settings.equipment.photos.imageNamed", "{identifier}, photo {number}", {
			identifier: item.identifier,
			number,
		});

	async function run(
		action: () => Promise<
			| { success: true; data: { ok: true } | { ok: false; reason: string } }
			| { success: false; code?: string }
		>,
	) {
		setBusy(true);
		const result = await action().catch(() => null);
		setBusy(false);
		if (result?.success && result.data.ok) {
			router.refresh();
			return true;
		}
		toast.error(
			actionErrorMessage(
				t,
				!result
					? undefined
					: result.success
						? { refusal: (result.data as { reason: string }).reason }
						: result,
				EQUIPMENT_PHOTO_REFUSALS,
				PHOTO_CHANGE_FAILED,
			),
		);
		return false;
	}

	return (
		<Card className="gap-4" role="region" aria-label={title}>
			<CardHeader>
				<h2 className="font-semibold leading-none">{title}</h2>
				<CardDescription>
					{photos.photos.length
						? t(
								"settings.equipment.photos.coverHelp",
								"The cover shows wherever this item appears.",
							)
						: photos.typePhoto
							? t(
									"settings.equipment.photos.typeFallback",
									"No photos yet. This item shows its type's photo.",
								)
							: t("settings.equipment.photos.none", "No photos yet.")}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{photos.photos.length ? (
					<ul className="grid grid-cols-2 gap-3 @xl/main:grid-cols-4">
						{photos.photos.map((photo, index) => (
							<li key={photo.id} className="min-w-0 space-y-2">
								<div className="relative">
									<EquipmentPhotoThumbnail
										photo={photo}
										size="lg"
										alt={alt(index + 1)}
										className="aspect-square h-auto w-full"
									/>
									{photo.cover ? (
										<Badge className="absolute top-2 left-2">
											<IconStar className="size-3" aria-hidden="true" />
											{t("settings.equipment.photos.cover", "Cover")}
										</Badge>
									) : null}
								</div>
								{photos.canManage ? (
									<div className="flex flex-wrap gap-1">
										{!photo.cover ? (
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={busy}
												aria-label={t(
													"settings.equipment.photos.makeCoverNamed",
													"Make photo {number} the cover",
													{ number: index + 1 },
												)}
												onClick={() =>
													void run(() => setEquipmentPhotoCover({ photoId: photo.id }))
												}
											>
												{t("settings.equipment.photos.makeCover", "Make cover")}
											</Button>
										) : null}
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											aria-label={t(
												"settings.equipment.photos.removeNamed",
												"Remove photo {number}",
												{ number: index + 1 },
											)}
											onClick={() => setRemoving({ photo, number: index + 1 })}
										>
											<IconTrash className="size-4" aria-hidden="true" />
										</Button>
									</div>
								) : null}
							</li>
						))}
					</ul>
				) : (
					// The type's photo, or the equipment icon when there is none.
					<EquipmentPhotoThumbnail photo={photos.typePhoto} size="lg" />
				)}
				{photos.canManage ? (
					<>
						<EquipmentPhotoPicker
							disabled={full || uploads.busy}
							onFiles={(files) => void uploads.upload({ kind: "item", itemId: item.id }, files)}
						/>
						{full ? (
							<p className="text-muted-foreground text-sm">
								{t(
									"settings.equipment.photos.full",
									"An item has at most 10 photos. Remove a photo before adding another.",
								)}
							</p>
						) : null}
						<EquipmentPhotoUploadResults
							entries={uploads.entries}
							onRetry={(id) => void uploads.retry(id)}
						/>
					</>
				) : null}
			</CardContent>
			<AlertDialog
				open={!!removing}
				onOpenChange={(open) => {
					if (!open && !busy) setRemoving(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{t("settings.equipment.photos.removeTitle", "Remove photo?")}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{t(
								"settings.equipment.photos.removeHelp",
								"The photo is deleted permanently. It cannot be restored.",
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>
							{t("settings.equipment.cancel", "Cancel")}
						</AlertDialogCancel>
						<Button
							type="button"
							variant="destructive"
							disabled={busy}
							onClick={() => {
								const target = removing;
								if (!target) return;
								void run(() => deleteEquipmentPhoto({ photoId: target.photo.id })).then((done) => {
									if (done) setRemoving(null);
								});
							}}
						>
							{t("settings.equipment.photos.remove", "Remove photo")}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}
