"use client";

import { IconCamera, IconPackage, IconPhotoPlus, IconRefresh } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { EquipmentPhotoRef } from "@/lib/organization/equipment/photo-types";
import { PRIVATE_PHOTO_TYPES } from "@/lib/storage/private-photo-limits";
import { cn } from "@/lib/utils";
import type { EquipmentPhotoUpload } from "./use-equipment-photo-uploads";

const SIZES = {
	sm: "size-8 rounded-md",
	md: "size-10 rounded-md",
	lg: "size-16 rounded-lg",
} as const;

/**
 * The photo an equipment type or item shows (#2104): the item's cover, else its
 * type's photo, else an icon. The views resolve that order; this draws it. Next
 * to its identifier the picture is decorative, so it has no text by default.
 */
export function EquipmentPhotoThumbnail({
	photo,
	size = "md",
	alt = "",
	className,
}: {
	photo: EquipmentPhotoRef | null | undefined;
	size?: keyof typeof SIZES;
	alt?: string;
	className?: string;
}) {
	if (!photo)
		return (
			<span
				className={cn(
					"inline-flex shrink-0 items-center justify-center bg-muted text-muted-foreground",
					SIZES[size],
					className,
				)}
				data-testid="equipment-photo-placeholder"
				aria-hidden={alt ? undefined : true}
				role={alt ? "img" : undefined}
				aria-label={alt || undefined}
			>
				<IconPackage className="size-1/2" aria-hidden="true" />
			</span>
		);
	return (
		// oxlint-disable-next-line nextjs/no-img-element -- Private photos load from the authenticated delivery route directly.
		<img
			src={photo.url}
			alt={alt}
			width={photo.width}
			height={photo.height}
			loading="lazy"
			decoding="async"
			className={cn("shrink-0 bg-muted object-cover", SIZES[size], className)}
		/>
	);
}

/**
 * Pick photos to upload: from the library, or with the camera on a phone. The
 * guidance asks for the equipment, never people.
 */
export function EquipmentPhotoPicker({
	multiple = true,
	disabled,
	onFiles,
	label,
}: {
	multiple?: boolean;
	disabled?: boolean;
	onFiles: (files: File[]) => void;
	label?: string;
}) {
	const { t } = useTranslate();
	const id = useId();
	const library = useRef<HTMLInputElement>(null);
	const camera = useRef<HTMLInputElement>(null);
	const pick = (event: React.ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(event.currentTarget.files ?? []);
		event.currentTarget.value = "";
		if (files.length) onFiles(files);
	};
	return (
		<div className="space-y-2" role="group" aria-labelledby={`${id}-label`}>
			<p id={`${id}-label`} className="font-medium text-sm">
				{label ?? t("settings.equipment.photos.add", "Add photos")}
			</p>
			<p id={`${id}-help`} className="text-muted-foreground text-sm">
				{t(
					"settings.equipment.photos.guidance",
					"Photograph the equipment itself, not people. JPEG, PNG or WebP up to 10 MB.",
				)}
			</p>
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={disabled}
					aria-describedby={`${id}-help`}
					onClick={() => library.current?.click()}
				>
					<IconPhotoPlus className="size-4" aria-hidden="true" />
					{multiple
						? t("settings.equipment.photos.choose", "Choose photos")
						: t("settings.equipment.photos.chooseOne", "Choose photo")}
				</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={disabled}
					aria-describedby={`${id}-help`}
					onClick={() => camera.current?.click()}
				>
					<IconCamera className="size-4" aria-hidden="true" />
					{t("settings.equipment.photos.camera", "Take photo")}
				</Button>
			</div>
			<input
				ref={library}
				type="file"
				className="sr-only"
				tabIndex={-1}
				aria-hidden="true"
				accept={PRIVATE_PHOTO_TYPES.join(",")}
				multiple={multiple}
				data-testid="equipment-photo-library"
				onChange={pick}
			/>
			<input
				ref={camera}
				type="file"
				className="sr-only"
				tabIndex={-1}
				aria-hidden="true"
				accept="image/*"
				capture="environment"
				data-testid="equipment-photo-camera"
				onChange={pick}
			/>
		</div>
	);
}

/** Each upload's progress and outcome, with a retry where retrying can help. */
export function EquipmentPhotoUploadResults({
	entries,
	onRetry,
}: {
	entries: EquipmentPhotoUpload[];
	onRetry: (id: string) => void;
}) {
	const { t } = useTranslate();
	if (!entries.length) return null;
	return (
		<ul
			className="space-y-2"
			aria-live="polite"
			aria-label={t("settings.equipment.photos.results", "Photo uploads")}
		>
			{entries.map((entry) => (
				<li key={entry.id} className="min-w-0 break-words rounded-md border p-3 text-sm">
					{entry.status === "failed" ? (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p role="alert" className="text-destructive">
								{entry.file.name}: {entry.message}
							</p>
							{entry.retryable ? (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => onRetry(entry.id)}
									aria-label={t("settings.equipment.photos.retryNamed", "Retry {name}", {
										name: entry.file.name,
									})}
								>
									<IconRefresh className="size-4" aria-hidden="true" />
									{t("settings.equipment.photos.retry", "Retry")}
								</Button>
							) : null}
						</div>
					) : (
						<p role={entry.status === "saved" ? undefined : "status"}>
							{entry.status === "saved"
								? t("settings.equipment.photos.saved", "Saved {name}.", { name: entry.file.name })
								: t("settings.equipment.photos.uploading", "Uploading {name}…", {
										name: entry.file.name,
									})}
						</p>
					)}
				</li>
			))}
		</ul>
	);
}
