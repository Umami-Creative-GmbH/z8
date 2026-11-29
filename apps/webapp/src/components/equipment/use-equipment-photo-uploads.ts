"use client";

import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import {
	initiateEquipmentPhotoUpload,
	reconcileEquipmentPhoto,
	setEquipmentPhotoCover,
} from "@/lib/organization/equipment/photo-actions";
import type { EquipmentPhotoSubject } from "@/lib/organization/equipment/photo-types";
import { equipmentPhotoUrl } from "@/lib/organization/equipment/photo-types";
import {
	type ActionFailure,
	actionErrorMessage,
} from "@/lib/organization-action/action-error-message";
import { MAX_PRIVATE_PHOTO_BYTES, PRIVATE_PHOTO_TYPES } from "@/lib/storage/private-photo-limits";
import {
	EQUIPMENT_PHOTO_REFUSALS,
	isRetryablePhotoRefusal,
	PHOTO_UPLOAD_FAILED,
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
type Outcome = { ok: true } | { ok: false; failure?: ActionFailure };

const accepted: readonly string[] = PRIVATE_PHOTO_TYPES;

/** What the browser can refuse before sending anything. */
function precheck(file: File): ActionFailure | null {
	if (!accepted.includes(file.type)) return { refusal: "unsupported_image" };
	if (file.size > MAX_PRIVATE_PHOTO_BYTES) return { refusal: "photo_too_large" };
	return null;
}

/** Reserve upload identities for one selection. */
async function reserve(subject: EquipmentPhotoSubject, uploadIds: string[]): Promise<Outcome> {
	const reserved = await initiateEquipmentPhotoUpload({ subject, uploadIds }).catch(() => null);
	if (!reserved) return { ok: false };
	if (!reserved.success) return { ok: false, failure: reserved };
	if (!reserved.data.ok)
		return {
			ok: false,
			failure: { refusal: reserved.data.reason, details: { remaining: reserved.data.remaining } },
		};
	return { ok: true };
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
		return { ok: false, failure: response.status >= 500 ? undefined : { refusal: outcome.reason } };
	} catch {
		return { ok: false };
	}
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
	const failures: (ActionFailure | undefined)[] = [];
	const eligible = files.filter((file) => {
		const refused = precheck(file);
		if (refused) failures.push(refused);
		return !refused;
	});
	const ids = eligible.map(() => crypto.randomUUID());
	let saved = 0;
	let coverFailed = false;
	if (eligible.length) {
		const reserved = await reserve(subject, ids);
		if (!reserved.ok) failures.push(reserved.failure);
		else {
			const outcomes = await Promise.all(eligible.map((file, i) => transfer(ids[i], file)));
			for (const outcome of outcomes) {
				if (outcome.ok) saved++;
				else failures.push(outcome.failure);
			}
			const chosen = cover ? eligible.indexOf(cover) : -1;
			if (saved > 1 && chosen >= 0 && outcomes[chosen].ok) {
				const chose = await setEquipmentPhotoCover({ photoId: ids[chosen] }).catch(() => null);
				coverFailed = !chose?.success || !chose.data.ok;
			}
		}
	}
	return { saved, failed: files.length - saved, failure: failures[0], coverFailed };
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
		const eligible = selected.filter((entry) => {
			const refused = precheck(entry.file);
			if (refused) settle(entry, { ok: false, failure: refused });
			return !refused;
		});
		if (!eligible.length) return;
		const reserved = await reserve(
			subject,
			eligible.map((entry) => entry.id),
		);
		if (!reserved.ok) {
			for (const entry of eligible) settle(entry, reserved);
			return;
		}
		for (const entry of eligible) update(entry, { reserved: true });
		const saved = await Promise.all(
			eligible.map(async (entry) => settle(entry, await transfer(entry.id, entry.file))),
		);
		if (saved.some(Boolean)) onSaved?.();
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
			settle(entry, { ok: false, failure: known ?? undefined });
			return;
		}
		const outcome = known.data;
		if (!outcome.ok) {
			settle(entry, { ok: false, failure: { refusal: outcome.reason } });
			return;
		}
		if (settle(entry, outcome.photo ? { ok: true } : await transfer(entry.id, entry.file)))
			onSaved?.();
	}
	return {
		entries,
		upload,
		retry,
		busy: entries.some((entry) => entry.status === "uploading"),
	};
}
