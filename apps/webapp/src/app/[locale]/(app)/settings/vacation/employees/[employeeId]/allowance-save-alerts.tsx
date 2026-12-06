"use client";

import { IconAlertCircle, IconAlertTriangle, IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { EmployeeAllowanceSaveRefusalCode } from "@/lib/absences/employee-allowance-save";
import {
	type ActionFailure,
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";

const ALLOWANCE_SAVE_REFUSALS = {
	policy_configuration: [
		"settings.vacation.employees.detail.saveRefused.policyConfiguration",
		"This policy can't apply from today. Choose another one or check its configuration.",
	],
	adjustment_replay_mismatch: [
		"settings.vacation.employees.detail.saveRefused.adjustmentAlreadyRecorded",
		"This adjustment was already recorded with different details. Reload the page and check the adjustment history.",
	],
	adjustment_needs_employee_profile: [
		"settings.vacation.employees.detail.saveRefused.adjustmentNeedsProfile",
		"Only someone with an employee profile in this organization can record an adjustment.",
	],
	former_employee: [
		"settings.vacation.employees.detail.saveRefused.formerEmployee",
		"This employee has left the organization, so a new policy can't be assigned.",
	],
	NotFoundError: [
		"settings.vacation.employees.detail.saveRefused.employeeNotFound",
		"This employee was not found in your organization.",
	],
} satisfies RefusalMessages<EmployeeAllowanceSaveRefusalCode | "former_employee" | "NotFoundError">;

/** A definite refusal: which section was refused and why. The form keeps the entered values. */
export function SaveRefusedAlert({ failure }: { failure: ActionFailure }) {
	const { t } = useTranslate();
	const section = failure.details?.section;
	return (
		<Alert variant="destructive">
			<IconAlertCircle aria-hidden="true" />
			<AlertTitle>
				{section === "policy"
					? t(
							"settings.vacation.employees.detail.saveRefused.policyTitle",
							"The policy assignment was refused",
						)
					: section === "adjustment"
						? t(
								"settings.vacation.employees.detail.saveRefused.adjustmentTitle",
								"The manual adjustment was refused",
							)
						: t("settings.vacation.employees.detail.saveRefused.title", "The save was refused")}
			</AlertTitle>
			<AlertDescription>
				<p>{actionErrorMessage(t, failure, ALLOWANCE_SAVE_REFUSALS)}</p>
				{/* "This attempt": an earlier unconfirmed one may have been saved. */}
				<p>
					{t(
						"settings.vacation.employees.detail.saveRefused.description",
						"This attempt saved nothing. Your entries are kept.",
					)}
				</p>
			</AlertDescription>
		</Alert>
	);
}

/** No definite answer: the save may have gone through, so it is resent as it was or dropped. */
export function UnconfirmedSaveAlert({
	isRetrying,
	onRetry,
	onDiscard,
}: {
	isRetrying: boolean;
	onRetry: () => void;
	onDiscard: () => void;
}) {
	const { t } = useTranslate();
	return (
		<Alert>
			<IconAlertTriangle aria-hidden="true" />
			<AlertTitle>
				{t("settings.vacation.employees.detail.unconfirmedSave.title", "Save not confirmed")}
			</AlertTitle>
			<AlertDescription>
				<p>
					{t(
						"settings.vacation.employees.detail.unconfirmedSave.retryDescription",
						"Your changes may or may not have been saved. Retry sends the same changes again; an adjustment is never recorded twice.",
					)}
				</p>
				<p>
					{t(
						"settings.vacation.employees.detail.unconfirmedSave.discardDescription",
						"Discard and reload drops your entries here and loads the stored values. It does not undo the original save, which may have succeeded.",
					)}
				</p>
				<div className="mt-1 flex flex-wrap gap-2">
					<Button type="button" size="sm" disabled={isRetrying} onClick={onRetry}>
						{isRetrying && <IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />}
						{t("settings.vacation.employees.detail.unconfirmedSave.retry", "Retry")}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={isRetrying}
						onClick={onDiscard}
					>
						{t("settings.vacation.employees.detail.unconfirmedSave.discard", "Discard and reload")}
					</Button>
				</div>
			</AlertDescription>
		</Alert>
	);
}
