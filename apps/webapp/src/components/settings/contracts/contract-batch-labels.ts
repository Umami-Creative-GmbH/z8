import type { useTranslate } from "@tolgee/react";
import type {
	ContractChangeBatchExecutionMode,
	ContractChangeBatchItemStatus,
	ContractChangeBatchOperationKind,
	ContractChangeBatchStatus,
} from "@/db/schema/contract-types";

type Translate = ReturnType<typeof useTranslate>["t"];

/** The status of a contract change batch, or of one employee's item in it. */
export function contractBatchStatusLabel(
	status: ContractChangeBatchStatus | ContractChangeBatchItemStatus,
	t: Translate,
): string {
	switch (status) {
		case "pending":
			return t("settings.contracts.batches.status.pending", "Pending");
		case "running":
			return t("settings.contracts.batches.status.running", "Running");
		case "completed":
			return t("settings.contracts.batches.status.completed", "Completed");
		case "completed_with_errors":
			return t("settings.contracts.batches.status.completedWithErrors", "Completed with errors");
		case "skipped":
			return t("settings.contracts.batches.status.skipped", "Skipped");
		case "failed":
			return t("settings.contracts.batches.status.failed", "Failed");
		case "canceled":
			return t("settings.contracts.batches.status.canceled", "Canceled");
	}
}

/** What a batch does, named like the option that started it. */
export function contractBatchOperationKindLabel(
	operationKind: ContractChangeBatchOperationKind,
	t: Translate,
): string {
	switch (operationKind) {
		case "bulk_template_apply":
			return t("settings.contracts.bulk.kindApplyTemplate", "Apply Contract Template");
		case "bulk_adopt_default":
			return t(
				"settings.contracts.bulk.kindAdoptDefault",
				"Adopt Org/Team Default (migrated legacy terms)",
			);
		case "bulk_terms_update":
			return t("settings.contracts.bulk.kindOperationalUpdate", "Bulk Operational Rule Update");
		case "csv_contract_import":
			return t("settings.contracts.csv.typeContracts", "Contract updates CSV");
		case "csv_departure_import":
			return t("settings.contracts.csv.typeLeavingDates", "Leaving dates CSV");
	}
}

/** Whether a batch runs right away or in the background. */
export function contractBatchExecutionModeLabel(
	executionMode: ContractChangeBatchExecutionMode,
	t: Translate,
): string {
	switch (executionMode) {
		case "inline":
			return t("settings.contracts.batches.mode.inline", "Immediate");
		case "async":
			return t("settings.contracts.batches.mode.async", "Background");
	}
}
