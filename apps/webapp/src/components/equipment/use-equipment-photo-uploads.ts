"use client";

import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import type { ServerActionResult } from "@/lib/effect/result";
import {
	initiateEquipmentPhotoUpload,
	reconcileEquipmentPhoto,
	setEquipmentPhotoCover,
} from "@/lib/organization/equipment/photo-actions";
import type { EquipmentPhotoSubject } from "@/lib/organization/equipment/photo-types";
import { equipmentPhotoUrl } from "@/lib/organization/equipment/photo-types";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { MAX_PRIVATE_PHOTO_BYTES, PRIVATE_PHOTO_TYPES } from "@/lib/storage/private-photo-limits";
import {
	EQUIPMENT_PHOTO_REFUSALS,
	isRetryablePhotoRefusal,
	PHOTO_UPLOAD_FAILED,
	type PhotoFailure,
	photoFailure,
} from "./equipment-photo-refusals";

export type EquipmentPhotoUpload = {
	id: string;
	file: File;
	subject: EquipmentPhotoSubject;
	status: "uploading" | "saved" | "failed";
	reserved: boolean;
	message?: string;
	retryable?: boolean;
};

/** `undefined` is a failure without a refusal: worded as a generic upload failure. */
type Outcome = { ok: true } | { ok: false; failure?: PhotoFailure };
/** One photo of a selection: its stable upload identity and its file. */
type Selected = { id: string; file: File };

const accepted: readonly string[] = PRIVATE_PHOTO_TYPES;

/** What the browser can refuse before sending anything. */
function precheck(file: File): PhotoFailure | null {
	if (!accepted.includes(file.type)) return { refusal: "unsupported_image" };
	if (file.size > MAX_PRIVATE_PHOTO_BYTES) return { refusal: "photo_too_large" };
	return null;
}

/** A photo action's result as a step outcome; a rejected call has no refusal. */
async function step(call: () => Promise<ServerActionResult<unknown>>): Promise<Outcome> {
	const result = await call().catch(() => null);
	if (!result) return { ok: false };
	return result.success ? { ok: true } : { ok: false, failure: photoFailure(result) };
}

/** Send one reserved photo's binary to the authenticated route. */
async function transfer(uploadId: string, file: File): Promise<Outcome> {
	try {
		const response = await fetch(equipmentPhotoUrl(uploadId), {
			method: "POST",
			body: file,
			headers: { "Content-Type": file.type },
		});
		const outcome: { ok?: boolean; reason?: string } = await response.json().catch(() => ({}));
		if (response.ok && outcome.ok) return { ok: true };
		if (response.status === 401 || response.status === 403)
			return { ok: false, failure: { code: "AuthorizationError" } };
		return {
			ok: false,
			failure: response.status >= 500 ? undefined : photoFailure({ refusal: outcome.reason }),
		};
	} catch {
		return { ok: false };
	}
}

/**
 * The one upload pipeline: refuse what the browser can, reserve the rest as one
 * selection, then send each binary in parallel. `settle` hears every photo's
 * outcome: the browser's refusals first, then a refused reservation, then each
 * transfer as it ends. `onReserved` runs once the selection is reserved.
 */
async function sendSelection<T extends Selected>(
	subject: EquipmentPhotoSubject,
	selection: T[],
	settle: (photo: T, outcome: Outcome) => void,
	onReserved?: (eligible: T[]) => void,
): Promise<void> {
	const eligible = selection.filter((photo) => {
		const refused = precheck(photo.file);
		if (refused) settle(photo, { ok: false, failure: refused });
		return !refused;
	});
	if (!eligible.length) return;
	const uploadIds = eligible.map((photo) => photo.id);
	const reserved = await step(() => initiateEquipmentPhotoUpload({ subject, uploadIds }));
	if (!reserved.ok) {
		for (const photo of eligible) settle(photo, reserved);
		return;
	}
	onReserved?.(eligible);
	await Promise.all(
		eligible.map(async (photo) => settle(photo, await transfer(photo.id, photo.file))),
	);
}

/**
 * Upload a selection without progress, such as right after registering an item
 * whose form has closed. Resolves with how many saved and the first failure.
 * Transfers run in parallel, so the first to attach would become the cover;
 * once `cover` has saved it is made the cover instead. `coverFailed` says that
 * choice was not applied: the item keeps the cover it got.
 */
export async function uploadEquipmentPhotoFiles(
	subject: EquipmentPhotoSubject,
	files: File[],
	cover?: File,
) {
	const selection = files.map((file): Selected => ({ id: crypto.randomUUID(), file }));
	const outcomes = new Map<Selected, Outcome>();
	// Failures before anything was sent come first, then transfers in selection order.
	const early: (PhotoFailure | undefined)[] = [];
	let sending = false;
	await sendSelection(
		subject,
		selection,
		(photo, outcome) => {
			outcomes.set(photo, outcome);
			if (!outcome.ok && !sending) early.push(outcome.failure);
		},
		() => {
			sending = true;
		},
	);
	const sent = selection.map((photo) => outcomes.get(photo));
	const saved = sent.filter((outcome) => outcome?.ok).length;
	const failure =
		early.length > 0
			? early[0]
			: sent.flatMap((outcome) => (outcome && !outcome.ok ? [outcome.failure] : []))[0];
	const chosen = selection.find((photo) => photo.file === cover);
	let coverFailed = false;
	if (saved > 1 && chosen && outcomes.get(chosen)?.ok) {
		const chose = await step(() => setEquipmentPhotoCover({ photoId: chosen.id }));
		coverFailed = !chose.ok;
	}
	return { saved, failed: files.length - saved, failure, coverFailed };
}

/**
 * Uploads equipment photos (#2104) with per-photo progress: one reservation per
 * selection, then one binary request per photo. A retry first asks whether the
 * earlier request already saved the photo. `onSaved` runs after photos saved.
 */
export function useEquipmentPhotoUploads({ onSaved }: { onSaved?: () => void } = {}) {
	const { t } = useTranslate();
	const [entries, setEntries] = useState<EquipmentPhotoUpload[]>([]);
	const queue = useRef<EquipmentPhotoUpload[]>([]);
	function update(entry: EquipmentPhotoUpload, patch: Partial<EquipmentPhotoUpload>) {
		Object.assign(entry, patch);
		setEntries(queue.current.map((item) => ({ ...item })));
	}
	function settle(entry: EquipmentPhotoUpload, outcome: Outcome) {
		if (outcome.ok) update(entry, { status: "saved" });
		else
			update(entry, {
				status: "failed",
				message: actionErrorMessage(
					t,
					outcome.failure,
					EQUIPMENT_PHOTO_REFUSALS,
					PHOTO_UPLOAD_FAILED,
				),
				retryable: isRetryablePhotoRefusal(outcome.failure?.refusal),
			});
		return outcome.ok;
	}
	/** Upload a selection for one type or item; resolves once every photo settled. */
	async function upload(subject: EquipmentPhotoSubject, files: File[]) {
		const selected = files.map((file): EquipmentPhotoUpload => ({
			id: crypto.randomUUID(),
			file,
			subject,
			status: "uploading",
			reserved: false,
		}));
		queue.current.push(...selected);
		setEntries(queue.current.map((item) => ({ ...item })));
		let saved = false;
		await sendSelection(
			subject,
			selected,
			(entry, outcome) => {
				if (settle(entry, outcome)) saved = true;
			},
			(eligible) => {
				for (const entry of eligible) update(entry, { reserved: true });
			},
		);
		if (saved) onSaved?.();
	}
	async function retry(id: string) {
		const entry = queue.current.find((candidate) => candidate.id === id);
		if (entry?.status !== "failed" || !entry.retryable) return;
		if (!entry.reserved) {
			queue.current = queue.current.filter((candidate) => candidate !== entry);
			await upload(entry.subject, [entry.file]);
			return;
		}
		update(entry, { status: "uploading", message: undefined });
		const known = await reconcileEquipmentPhoto({ uploadId: entry.id }).catch(() => null);
		if (!known?.success) {
			settle(entry, { ok: false, failure: known ? photoFailure(known) : undefined });
			return;
		}
		if (settle(entry, known.data.photo ? { ok: true } : await transfer(entry.id, entry.file)))
			onSaved?.();
	}
	return {
		entries,
		upload,
		retry,
		busy: entries.some((entry) => entry.status === "uploading"),
	};
}
