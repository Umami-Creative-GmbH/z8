"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useApprovalTask } from "@/components/settings/approval-settings/approval-task";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { Textarea } from "@/components/ui/textarea";
import { ApprovalPolicyConditions } from "./approval-policy-conditions";
import {
	type ApprovalPolicyFormValues,
	type ApprovalPolicyPayload,
	approvalTypeOptions,
	buildApprovalPolicyPayload,
	defaultApprovalPolicyFormValues,
	type StoredConditions,
	storedPolicyConditions,
} from "./approval-policy-dialog-utils";
import { ApprovalPolicyStagesField } from "./approval-policy-stages-field";

interface ApprovalPolicyDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSubmit: (payload: ApprovalPolicyPayload, current: () => boolean) => Promise<void>;
	policyId?: string;
	initialValues?: ApprovalPolicyFormValues;
	storedConditions?: StoredConditions;
}

function newStage(label: string): ApprovalPolicyFormValues["stages"][number] {
	return {
		localId: crypto.randomUUID(),
		label,
		approverType: "direct_manager",
		approverEmployeeId: "",
		fallbackBehavior: "fail",
	};
}

export function ApprovalPolicyDialog({
	open,
	onOpenChange,
	onSubmit,
	policyId,
	initialValues = defaultApprovalPolicyFormValues,
	storedConditions,
}: ApprovalPolicyDialogProps) {
	const { t } = useTranslate();
	const task = useApprovalTask("policy-save", `${policyId ?? "new"}:${open}`);
	const activation = useRef<ReturnType<typeof task.reserve<ApprovalPolicyFormValues>>>(null);
	const element = useRef<HTMLFormElement>(null);
	const [error, setError] = useState<string | null>(null);
	function approvalTypeLabel(value: (typeof approvalTypeOptions)[number]["value"]) {
		switch (value) {
			case "absence":
				return t("settings.approvalPolicies.approvalType.absence", "Absence");
			case "time_correction":
				return t("settings.approvalPolicies.approvalType.timeCorrection", "Time correction");
			case "manual_time_submission":
				return t(
					"settings.approvalPolicies.approvalType.manualTimeSubmission",
					"Manual time submission",
				);
			case "policy_clock_out":
				return t("settings.approvalPolicies.approvalType.policyClockOut", "Policy clock-out");
			case "travel_expense":
				return t("settings.approvalPolicies.approvalType.travelExpense", "Travel expense");
			case "shift_request":
				return t("settings.approvalPolicies.approvalType.shiftRequest", "Shift request");
			case "compliance_exception":
				return t(
					"settings.approvalPolicies.approvalType.complianceException",
					"Compliance exception",
				);
			case "period_submission":
				return t("settings.approvalPolicies.approvalType.periodSubmission", "Period submission");
		}
	}
	const form = useForm({
		defaultValues: initialValues,
		onSubmitInvalid: () => {
			element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
		},
		onSubmit: async () => {
			const ticket = activation.current;
			if (!ticket?.current()) return;
			const value = ticket.values;
			try {
				const payload: ApprovalPolicyPayload = buildApprovalPolicyPayload(value, {
					activePolicyRequiresStage: t(
						"settings.approvalPolicies.validation.activePolicyRequiresStage",
						"Active policies require at least one approval stage.",
					),
					specificEmployeeRequiresId: t(
						"settings.approvalPolicies.validation.specificEmployeeRequiresId",
						"Specific employee stages require an approver employee ID.",
					),
				});
				if (policyId) payload.id = policyId;
				if (storedConditions) payload.conditions = storedPolicyConditions(storedConditions);
				await onSubmit(payload, ticket.current);
				if (ticket.current()) {
					toast.success(
						policyId
							? t("settings.approvalPolicies.toast.saved", "Approval policy saved")
							: t("settings.approvalPolicies.toast.created", "Approval policy created"),
					);
					form.reset(initialValues);
					onOpenChange(false);
				}
			} catch (error) {
				if (ticket.current())
					setError(
						error instanceof Error
							? error.message
							: t(
									"settings.approvalPolicies.toast.saveFailed",
									"Approval policy could not be saved.",
								),
					);
			}
		},
	});

	return (
		<ActionPanel
			open={open && task.available}
			onOpenChange={(next) => {
				if (!task.pending) {
					if (!next) {
						form.reset(initialValues);
						setError(null);
					}
					onOpenChange(next);
				}
			}}
		>
			<ActionPanelContent size="wide" showCloseButton={!task.pending}>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{policyId
							? t("settings.approvalPolicies.editPolicy", "Edit policy")
							: t("settings.approvalPolicies.createPolicy", "Create Approval Policy")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.approvalPolicies.dialogDescription",
							"Define when an approval chain applies and which approvers handle each sequential stage.",
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>

				<form
					ref={element}
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						const ticket = task.reserve(form.state.values);
						if (!ticket) return;
						activation.current = ticket;
						setError(null);
						void task.run(() => form.handleSubmit(), ticket.finish);
					}}
					className="flex min-h-0 flex-1 flex-col"
				>
					<ActionPanelBody className="space-y-5">
						{error ? (
							<Alert variant="destructive">
								<AlertDescription>{error}</AlertDescription>
							</Alert>
						) : null}
						<fieldset disabled={task.pending} className="min-w-0 space-y-5">
							<form.Field
								name="name"
								validators={{
									onChange: ({ value }) =>
										value.trim()
											? undefined
											: t("settings.approvalPolicies.nameRequired", "Enter a policy name."),
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel required hasError={fieldHasError(field)}>
											{t("common.name", "Name")}
										</TFormLabel>
										<TFormControl hasError={fieldHasError(field)}>
											<Input
												name="name"
												autoComplete="off"
												value={field.state.value}
												onChange={(event) => field.handleChange(event.target.value)}
												onBlur={field.handleBlur}
												placeholder={t(
													"settings.approvalPolicies.namePlaceholder",
													"Example: Absence escalation…",
												)}
											/>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>

							<form.Field name="description">
								{(field) => (
									<TFormItem>
										<TFormLabel>{t("common.description", "Description")}</TFormLabel>
										<TFormControl>
											<Textarea
												name="description"
												autoComplete="off"
												value={field.state.value}
												onChange={(event) => field.handleChange(event.target.value)}
												onBlur={field.handleBlur}
												placeholder={t(
													"settings.approvalPolicies.descriptionPlaceholder",
													"Example: Escalates sensitive workflows to operations…",
												)}
											/>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>

							<div className="grid gap-4 sm:grid-cols-2">
								<form.Field
									name="priority"
									validators={{
										onChange: ({ value }) =>
											Number.isInteger(Number(value)) && Number(value) >= 1
												? undefined
												: t(
														"settings.approvalPolicies.priorityInvalid",
														"Enter a whole-number priority of at least 1.",
													),
									}}
								>
									{(field) => (
										<TFormItem>
											<TFormLabel required hasError={fieldHasError(field)}>
												{t("settings.approvalPolicies.priority", "Priority")}
											</TFormLabel>
											<TFormControl hasError={fieldHasError(field)}>
												<Input
													name="priority"
													autoComplete="off"
													type="number"
													min="1"
													step="1"
													value={field.state.value}
													onChange={(event) => field.handleChange(event.target.value)}
													onBlur={field.handleBlur}
												/>
											</TFormControl>
											<TFormMessage field={field} />
										</TFormItem>
									)}
								</form.Field>

								<form.Field name="isActive">
									{(field) => (
										<div className="flex items-center justify-between rounded-lg border p-4">
											<div className="space-y-0.5">
												<Label htmlFor="approval-policy-active" className="text-base">
													{t("settings.approvalPolicies.activeLabel", "Active policy")}
												</Label>
												<p className="text-sm text-muted-foreground">
													{t(
														"settings.approvalPolicies.activeDescription",
														"Eligible requests can match this policy.",
													)}
												</p>
											</div>
											<Switch
												id="approval-policy-active"
												checked={field.state.value}
												onCheckedChange={field.handleChange}
											/>
										</div>
									)}
								</form.Field>
							</div>

							{storedConditions ? (
								<ApprovalPolicyConditions conditions={storedConditions} />
							) : (
								<form.Field name="approvalTypes">
									{(field) => (
										<fieldset className="space-y-3 rounded-lg border p-4">
											<legend className="text-sm font-medium">
												{t("settings.approvalPolicies.approvalTypes", "Approval types")}
											</legend>
											<div className="grid gap-2 sm:grid-cols-3">
												{approvalTypeOptions.map((option) => (
													<label key={option.value} className="flex items-center gap-2 text-sm">
														<input
															type="checkbox"
															aria-label={approvalTypeLabel(option.value)}
															checked={field.state.value.includes(option.value)}
															onChange={(event) =>
																field.handleChange(
																	event.target.checked
																		? [...field.state.value, option.value]
																		: field.state.value.filter((value) => value !== option.value),
																)
															}
														/>
														{approvalTypeLabel(option.value)}
													</label>
												))}
											</div>
										</fieldset>
									)}
								</form.Field>
							)}

							<form.Field
								name="stages"
								validators={{
									onChange: ({ value, fieldApi }) => {
										if (fieldApi.form.getFieldValue("isActive") && value.length === 0)
											return t(
												"settings.approvalPolicies.validation.activePolicyRequiresStage",
												"Active policies require at least one approval stage.",
											);
										if (value.some((stage) => !stage.label.trim()))
											return t(
												"settings.approvalPolicies.stageLabelRequired",
												"Enter a label for each approval stage.",
											);
										if (
											value.some(
												(stage) =>
													stage.approverType === "specific_employee" &&
													!stage.approverEmployeeId.trim(),
											)
										)
											return t(
												"settings.approvalPolicies.validation.specificEmployeeRequiresId",
												"Specific employee stages require an approver employee ID.",
											);
										return undefined;
									},
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormControl hasError={fieldHasError(field)}>
											<fieldset tabIndex={-1}>
												<ApprovalPolicyStagesField
													stages={field.state.value}
													onChange={field.handleChange}
													onAddStage={() =>
														field.handleChange([
															...field.state.value,
															newStage(
																t("settings.approvalPolicies.defaultStageLabel", "Manager review"),
															),
														])
													}
													t={t}
												/>
											</fieldset>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						</fieldset>
					</ActionPanelBody>

					<ActionPanelFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => {
								if (!task.pending) {
									form.reset(initialValues);
									setError(null);
									onOpenChange(false);
								}
							}}
							disabled={task.pending}
						>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" disabled={task.pending}>
							{task.pending && (
								<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
							)}
							{policyId ? t("common.save", "Save") : t("common.create", "Create")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
