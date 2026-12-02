import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
	changeEquipmentSetup,
	getEquipmentSetup,
	getEquipmentSetupDetail,
} from "@/lib/organization/equipment/actions";
import type {
	EquipmentSetupBulkItemResult,
	EquipmentSetupChange,
	EquipmentSetupView,
} from "@/lib/organization/equipment/contracts";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { EquipmentArchiveTarget } from "./equipment-archive-dialog";
import { EQUIPMENT_SETUP_REFUSALS } from "./equipment-refusals";

function successMessage(
	change: EquipmentSetupChange,
	outcome:
		| { id: string; identifier?: string }
		| { items: EquipmentSetupBulkItemResult[] },
	t: ReturnType<typeof useTranslate>["t"],
) {
	switch (change.kind) {
		case "configure_policy":
			return t("settings.equipment.retention.saved", "Retention policy saved.");
		case "create_type":
		case "update_type":
			return t("settings.equipment.types.saved", "Equipment type saved.");
		case "archive_type":
			return t(
				"settings.equipment.types.archivedToast",
				"Equipment type archived.",
			);
		case "set_type_accessories":
			return t(
				"settings.equipment.accessories.typeSaved",
				"Default accessories saved.",
			);
		case "register_item":
			if (
				change.identifierMode === "generate" &&
				"identifier" in outcome &&
				outcome.identifier
			) {
				return t(
					"settings.equipment.items.registeredGenerated",
					"Equipment item registered as {identifier}.",
					{ identifier: outcome.identifier },
				);
			}
			return t(
				"settings.equipment.items.registered",
				"Equipment item registered.",
			);
		case "register_items_bulk":
			return t(
				"settings.equipment.items.registeredBulk",
				"{count, plural, one {# equipment item registered.} other {# equipment items registered.}}",
				{ count: "items" in outcome ? outcome.items.length : change.count },
			);
		case "archive_item":
			return t(
				"settings.equipment.items.archivedToast",
				"Equipment item archived.",
			);
	}
}

/**
 * The local copy of the equipment setup and its commands. A change reports
 * success only once the refreshed setup has loaded.
 */
export function useEquipmentSetup(initialData: EquipmentSetupView) {
	const { t } = useTranslate();
	const [data, setData] = useState(initialData);
	// A server refresh (header reload, officer change) replaces the local copy.
	const [source, setSource] = useState(initialData);
	if (initialData !== source) {
		setSource(initialData);
		setData(initialData);
	}
	const [pending, setPending] = useState(false);
	// A retried archive of the same record revision keeps its request identity.
	const archiveRequests = useRef(new Map<string, string>());

	async function reload() {
		const result = await getEquipmentSetup().catch(() => null);
		if (!result?.success) return false;
		setData(result.data);
		return true;
	}

	/** Resolves with the saved record(s) once the refreshed setup loaded, else `false`. Bulk batches are always returned once confirmed so labels remain printable even if the list refresh fails. */
	async function submit(
		change: EquipmentSetupChange,
	): Promise<
		| false
		| { id: string; identifier?: string }
		| { items: EquipmentSetupBulkItemResult[]; refreshFailed?: boolean }
	> {
		setPending(true);
		const result = await changeEquipmentSetup(change).catch(() => null);
		if (!result?.success) {
			setPending(false);
			toast.error(
				t(
					"settings.equipment.errors.unavailable",
					"Equipment setup is unavailable. Check your organization access and try again.",
				),
			);
			return false;
		}
		if (!result.data.ok) {
			setPending(false);
			toast.error(actionErrorMessage(t, { refusal: result.data.reason }, EQUIPMENT_SETUP_REFUSALS));
			return false;
		}
		const refreshed = await reload();
		setPending(false);
		if (!refreshed) {
			if ("items" in result.data) {
				toast.error(
					t(
						"settings.equipment.bulk.refreshFailed",
						"Items were registered, but the setup list could not be refreshed. You can print their labels now or retry loading the list.",
					),
				);
				return { items: result.data.items, refreshFailed: true };
			}
			toast.error(
				t(
					"settings.equipment.errors.retry",
					"The result could not be loaded. Retry the same submission or reload the setup.",
				),
			);
			return false;
		}
		const saved =
			"items" in result.data
				? { items: result.data.items }
				: {
						id: result.data.id,
						...(result.data.identifier !== undefined
							? { identifier: result.data.identifier }
							: {}),
					};
		toast.success(successMessage(change, saved, t));
		return saved;
	}

	/** The current active type for editing; `null` once a load failure is reported. */
	async function loadType(id: string) {
		setPending(true);
		const result = await getEquipmentSetupDetail({ kind: "type", id }).catch(
			() => null,
		);
		setPending(false);
		if (
			!result?.success ||
			result.data?.kind !== "type" ||
			result.data.record.archived
		) {
			toast.error(
				t(
					"settings.equipment.errors.load",
					"Equipment setup could not be loaded. Reload the page.",
				),
			);
			return null;
		}
		return result.data.record;
	}

	/** Archives a type or item; resolves true once it is archived and the setup reloaded. */
	function archive(target: EquipmentArchiveTarget) {
		const key = `${target.kind}:${target.id}:${target.expectedRevision}`;
		let requestId = archiveRequests.current.get(key);
		if (!requestId) {
			requestId = crypto.randomUUID();
			archiveRequests.current.set(key, requestId);
		}
		const { kind, id, expectedRevision } = target;
		return submit({ kind, id, expectedRevision, requestId });
	}

	return { data, pending, submit, loadType, archive, reload };
}
