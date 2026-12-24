import type { useTranslate } from "@tolgee/react";
import { describe, expect, it } from "vitest";
import {
	contractChangeBatchExecutionModes,
	contractChangeBatchItemStatuses,
	contractChangeBatchOperationKinds,
	contractChangeBatchStatuses,
} from "@/db/schema/contract-types";
import {
	contractBatchExecutionModeLabel,
	contractBatchOperationKindLabel,
	contractBatchStatusLabel,
} from "./contract-batch-labels";

const t = ((_key: string, fallback: string) => fallback) as ReturnType<typeof useTranslate>["t"];

describe("contract batch labels (#2426)", () => {
	it("labels every stored status, kind and mode instead of printing the raw value", () => {
		const labels: [string, string][] = [
			...[...contractChangeBatchStatuses, ...contractChangeBatchItemStatuses].map(
				(value): [string, string] => [value, contractBatchStatusLabel(value, t)],
			),
			...contractChangeBatchOperationKinds.map((value): [string, string] => [
				value,
				contractBatchOperationKindLabel(value, t),
			]),
			...contractChangeBatchExecutionModes.map((value): [string, string] => [
				value,
				contractBatchExecutionModeLabel(value, t),
			]),
		];

		for (const [value, label] of labels) {
			expect(label, value).toBeTruthy();
			expect(label).not.toBe(value);
			expect(label).not.toContain("_");
		}
		expect(contractBatchStatusLabel("completed_with_errors", t)).toBe("Completed with errors");
	});
});
