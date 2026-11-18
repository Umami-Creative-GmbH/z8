"use client";

import { IconPencil, IconPlus } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import {
	getApprovalPolicies,
	upsertApprovalPolicy,
} from "@/app/[locale]/(app)/settings/approval-policies/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { useGuardedApprovalRead } from "../approval-settings/approval-capability";
import { ApprovalCapabilityBoundary } from "../approval-settings/approval-capability-boundary";
import { useApprovalReadKey } from "../approval-settings/approval-task";
import { ApprovalPolicyDialog } from "./approval-policy-dialog";
import { type ApprovalPolicyPayload, policyEditorValues } from "./approval-policy-dialog-utils";
import { ApprovalPolicyPreview } from "./approval-policy-preview";

const approvalPolicyQueryKey = (organizationId: string) =>
	["approval-policies", organizationId] as const;

type ApprovalPolicyData = Extract<
	Awaited<ReturnType<typeof getApprovalPolicies>>,
	{ success: true }
>["data"][number];

interface ApprovalPolicyManagementProps {
	organizationId: string;
}

function conditionsCount(policy: ApprovalPolicyData) {
	return policy.conditions.length;
}

function stagesCount(policy: ApprovalPolicyData) {
	return policy.stages.length;
}

export function ApprovalPolicyManagement({ organizationId }: ApprovalPolicyManagementProps) {
	return (
		<ApprovalCapabilityBoundary capability="policies" scope={organizationId}>
			<ApprovalPolicyPanel organizationId={organizationId} />
		</ApprovalCapabilityBoundary>
	);
}

function ApprovalPolicyPanel({ organizationId }: ApprovalPolicyManagementProps) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [dialogOpen, setDialogOpen] = useState(false);
	const [selected, setSelected] = useState<ApprovalPolicyData | null>(null);
	const policyQueryKey = approvalPolicyQueryKey(organizationId);
	const readKey = useApprovalReadKey();
	const read = useGuardedApprovalRead();
	const { data, isLoading, isError, refetch, isFetching } = useQuery({
		queryKey: [...policyQueryKey, readKey],
		queryFn: () => read(getApprovalPolicies),
	});
	const policies = data || [];
	const mutation = useMutation({
		mutationFn: ({
			payload,
			current,
		}: {
			payload: ApprovalPolicyPayload;
			current: () => boolean;
		}) => (current() ? upsertApprovalPolicy(payload) : Promise.resolve(null)),
		onSuccess: async (result, { current }) => {
			if (result?.success && current()) {
				await queryClient.invalidateQueries({ queryKey: policyQueryKey });
			}
		},
	});

	async function handleSubmit(payload: ApprovalPolicyPayload, current: () => boolean) {
		const result = await mutation.mutateAsync({ payload, current });
		if (result && !result.success)
			throw new Error(
				actionErrorMessage(t, result, {}, [
					"settings.approvalPolicies.toast.saveFailed",
					"Approval policy could not be saved.",
				]),
			);
	}

	return (
		<div className="flex flex-col gap-4">
			<Card>
				<CardHeader>
					<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
						<div className="space-y-1.5">
							<CardTitle>
								{t("settings.approvalPolicies.activePolicyTable", "Active Policy Table")}
							</CardTitle>
							<CardDescription>
								{t(
									"settings.approvalPolicies.activePolicyTableDescription",
									"Policies are evaluated by priority; the first matching active policy provides the approval chain.",
								)}
							</CardDescription>
						</div>
						<Button
							onClick={() => {
								setSelected(null);
								setDialogOpen(true);
							}}
						>
							<IconPlus className="mr-2 size-4" aria-hidden="true" />
							{t("settings.approvalPolicies.addPolicy", "Add Policy")}
						</Button>
					</div>
				</CardHeader>
				<CardContent>
					{isError ? (
						<div
							role="alert"
							className="mb-4 flex flex-wrap items-center gap-3 text-sm text-destructive"
						>
							{t("settings.approvalPolicies.loadFailed", "Approval policies could not be loaded.")}
							<Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
								{t("common.retry", "Retry")}
							</Button>
						</div>
					) : null}
					{isLoading ? (
						<div className="py-6 text-sm text-muted-foreground">
							{t("settings.approvalPolicies.loading", "Loading policies…")}
						</div>
					) : isError && !data ? (
						<output className="block py-6 text-sm text-destructive">
							{t("settings.approvalPolicies.loadFailed", "Approval policies could not be loaded.")}
						</output>
					) : policies.length === 0 ? (
						<div className="py-6 text-sm text-muted-foreground">
							{t(
								"settings.approvalPolicies.empty",
								"No approval policies configured yet. Create a policy to define your first approval chain.",
							)}
						</div>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{t("settings.approvalPolicies.priority", "Priority")}</TableHead>
									<TableHead className="min-w-0">{t("common.name", "Name")}</TableHead>
									<TableHead>
										{t("settings.approvalPolicies.activeStatus", "Active status")}
									</TableHead>
									<TableHead>
										{t("settings.approvalPolicies.conditionsCount", "Conditions count")}
									</TableHead>
									<TableHead>
										{t("settings.approvalPolicies.stagesCount", "Stages count")}
									</TableHead>
									<TableHead className="w-[80px]">{t("common.actions", "Actions")}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{policies.map((policy) => (
									<TableRow key={policy.id}>
										<TableCell>{policy.priority}</TableCell>
										<TableCell className="min-w-0 max-w-[18rem] font-medium">
											<div className="truncate" title={policy.name}>
												{policy.name}
											</div>
										</TableCell>
										<TableCell>
											<Badge variant={policy.isActive ? "default" : "outline"}>
												{policy.isActive
													? t("settings.approvalPolicies.status.active", "Active")
													: t("settings.approvalPolicies.status.inactive", "Inactive")}
											</Badge>
										</TableCell>
										<TableCell>{conditionsCount(policy)}</TableCell>
										<TableCell>{stagesCount(policy)}</TableCell>
										<TableCell>
											<Button
												variant="ghost"
												size="icon"
												disabled={isError}
												onClick={() => {
													setSelected(policy);
													setDialogOpen(true);
												}}
												aria-label={t("settings.approvalPolicies.editPolicy", "Edit policy")}
											>
												<IconPencil className="size-4" aria-hidden="true" />
											</Button>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>
			<ApprovalPolicyPreview />

			<ApprovalPolicyDialog
				key={selected?.id ?? "create"}
				open={dialogOpen}
				onOpenChange={setDialogOpen}
				onSubmit={handleSubmit}
				policyId={selected?.id}
				initialValues={selected ? policyEditorValues(selected) : undefined}
				storedConditions={selected?.conditions}
			/>
		</div>
	);
}
