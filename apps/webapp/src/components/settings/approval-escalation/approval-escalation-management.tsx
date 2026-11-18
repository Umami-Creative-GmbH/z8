"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { type ReactNode, useState } from "react";
import {
	disposeApprovalEscalationAttention,
	getApprovalEscalationOverview,
	recheckApprovalEscalationAttention,
	retryApprovalEscalationDelivery,
	reviewApprovalEscalationPolicyConflicts,
	transferApprovalEscalationAssignment,
	updateApprovalEscalationPolicy,
} from "@/app/[locale]/(app)/settings/approval-escalation/actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { EscalationManagementOverview } from "@/lib/approvals/escalation/management-overview";
import {
	type ActionFailure,
	actionErrorMessage,
	type RefusalOverrides,
} from "@/lib/organization-action/action-error-message";
import { useGuardedApprovalRead } from "../approval-settings/approval-capability";
import { ApprovalCapabilityBoundary } from "../approval-settings/approval-capability-boundary";
import { useApprovalReadKey, useApprovalTask } from "../approval-settings/approval-task";
import {
	EscalationAttentionCard,
	type EscalationTransferRequest,
} from "./escalation-attention-section";
import { canRetryDelivery } from "./escalation-labels";
import {
	EscalationChannelsCard,
	EscalationMigrationCard,
	EscalationOwnershipNotice,
	EscalationPolicyCard,
	type EscalationPolicyFormValues,
	EscalationRevisionsCard,
} from "./escalation-policy-section";

const ESCALATION_REFUSALS: RefusalOverrides = {
	ConflictError: [
		"settings.approvalEscalation.toast.conflict",
		"This changed meanwhile. Reload to see the current state.",
	],
	NotFoundError: [
		"settings.approvalEscalation.toast.notFound",
		"This item no longer exists. Reload to see the current state.",
	],
};

const approvalEscalationQueryKey = (organizationId: string) =>
	["approval-escalation", organizationId] as const;

type ApprovalEscalationManagementProps = {
	organizationId: string;
	section: "escalation" | "attention" | "channels" | "history";
};

export function ApprovalEscalationManagement(props: ApprovalEscalationManagementProps) {
	return (
		<ApprovalCapabilityBoundary capability="escalation" scope={props.organizationId}>
			<ApprovalEscalationPanel {...props} />
		</ApprovalCapabilityBoundary>
	);
}

function ApprovalEscalationPanel({ organizationId, section }: ApprovalEscalationManagementProps) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const queryKey = approvalEscalationQueryKey(organizationId);
	const task = useApprovalTask("escalation-command");
	const readKey = useApprovalReadKey();
	const readQueryKey = [...queryKey, readKey];
	const read = useGuardedApprovalRead();
	const [error, setError] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<string | null>(null);
	const mutation = useMutation({
		mutationFn: ({
			action,
			current,
		}: {
			action: () => Promise<unknown>;
			current: () => boolean;
			present: (result: unknown) => void;
		}) => {
			if (!current()) return Promise.resolve(null);
			return action().catch((error: unknown) => {
				if (!current()) return null;
				throw error;
			});
		},
		onSettled: (result, _error, { current, present }) => {
			if (result === null || !current()) return;
			// Present the result before its refresh can replace the originating editor.
			present(result);
			return queryClient.invalidateQueries({ queryKey });
		},
	});
	const { data, isLoading, isError, isFetching, refetch } = useQuery({
		queryKey: readQueryKey,
		queryFn: () => read(getApprovalEscalationOverview),
	});
	const requestFailed = () =>
		t("settings.approvalEscalation.toast.requestFailed", "The request failed. Try again.");
	/** A refused or failed request; the server's English text is never shown. */
	const failureMessage = (failure: ActionFailure | null) =>
		actionErrorMessage(t, failure, ESCALATION_REFUSALS, [
			"settings.approvalEscalation.toast.requestFailed",
			"The request failed. Try again.",
		]);
	const overview = data;

	async function command<T extends { success: boolean }>(
		input: unknown,
		action: () => Promise<T>,
		success?: (result: T) => string,
		originCurrent?: () => boolean,
	): Promise<T | null> {
		const ticket = task.reserve(input);
		if (!ticket) return null;
		const current = () => ticket.current() && (originCurrent?.() ?? true);
		setError(null);
		setFeedback(null);
		return task.run(async () => {
			let accepted: T | null = null;
			const present = (outcome: unknown) => {
				const result = outcome as T | undefined;
				if (result?.success) {
					accepted = result;
					setFeedback(
						success?.(result) ?? t("settings.approvalEscalation.completed", "Request completed."),
					);
				} else {
					setError(result ? failureMessage(result as ActionFailure) : requestFailed());
				}
			};
			await mutation.mutateAsync({ action, current, present }).catch(() => null);
			return accepted;
		}, ticket.finish);
	}
	async function handlePolicySubmit(values: EscalationPolicyFormValues, current: () => boolean) {
		if (!overview || isError) return false;
		const input = { ...values, expectedRevision: overview.policy.revision };
		return Boolean(
			await command(
				input,
				() => updateApprovalEscalationPolicy(input),
				(result) =>
					result.success && result.data.changed
						? t("settings.approvalEscalation.toast.saved", "Escalation policy saved")
						: t("settings.approvalEscalation.toast.unchanged", "No changes to save"),
				current,
			),
		);
	}
	async function handleTransfer(request: EscalationTransferRequest, current: () => boolean) {
		return Boolean(
			await command(
				request,
				() => transferApprovalEscalationAssignment(request),
				() => t("settings.approvalEscalation.toast.transferred", "Approval assignment transferred"),
				current,
			),
		);
	}
	async function handleDispose(attentionId: string, note: string, current: () => boolean) {
		return Boolean(
			await command(
				{ attentionId, note },
				() => disposeApprovalEscalationAttention({ attentionId, note }),
				() => t("settings.approvalEscalation.toast.disposed", "Attention item closed"),
				current,
			),
		);
	}

	function handleRetryDelivery(attentionId: string) {
		const workId = overview?.openAttention.find((item) => item.id === attentionId)?.evidence.workId;
		const current = () =>
			queryClient
				.getQueryData<EscalationManagementOverview>(readQueryKey)
				?.openAttention.some(
					(item) =>
						item.id === attentionId && item.evidence.workId === workId && canRetryDelivery(item),
				) ?? false;
		void command(
			{ attentionId },
			() => retryApprovalEscalationDelivery({ attentionId }),
			() => t("settings.approvalEscalation.toast.deliveryRetried", "Delivery retry scheduled"),
			current,
		);
	}

	if (isLoading) {
		return <Skeleton className="h-64 w-full" />;
	}
	if (!overview) {
		return (
			<Alert variant="destructive">
				<AlertDescription>
					{t("settings.approvalEscalation.loadFailed", "Escalation settings could not be loaded.")}
					<Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
						{t("common.retry", "Retry")}
					</Button>
				</AlertDescription>
			</Alert>
		);
	}

	let content: ReactNode;
	switch (section) {
		case "attention":
			content = (
				<div className="space-y-4">
					<EscalationOwnershipNotice control={overview.control} />
					<EscalationAttentionCard
						openAttention={overview.openAttention}
						closedAttention={overview.closedAttention}
						isRechecking={task.pending}
						isDisposing={task.pending}
						isTransferring={task.pending}
						isRetryingDelivery={task.pending}
						recheckAccess={() => void refetch()}
						onRecheck={() =>
							void command(
								null,
								() => recheckApprovalEscalationAttention(),
								(result) =>
									result.success
										? t(
												"settings.approvalEscalation.toast.rechecked",
												"Checked {checked} items, {resolved} resolved",
												{ checked: result.data.checked, resolved: result.data.resolved },
											)
										: "",
							)
						}
						onDispose={handleDispose}
						onTransfer={handleTransfer}
						onRetryDelivery={handleRetryDelivery}
					/>
				</div>
			);
			break;
		case "channels":
			content = (
				<div className="space-y-4">
					<EscalationChannelsCard
						channels={overview.channels}
						responseWindowHours={overview.policy.responseWindowHours}
					/>
					<EscalationMigrationCard
						policy={overview.policy}
						isReviewing={task.pending}
						onReview={() =>
							void command(
								null,
								() => reviewApprovalEscalationPolicyConflicts(),
								() =>
									t("settings.approvalEscalation.toast.reviewed", "Conflicts marked as reviewed"),
							)
						}
					/>
				</div>
			);
			break;
		case "history":
			content = <EscalationRevisionsCard revisions={overview.revisions} />;
			break;
		case "escalation":
			content = (
				<div className="space-y-4">
					<EscalationOwnershipNotice control={overview.control} />
					<EscalationPolicyCard
						key={overview.policy.revision}
						policy={overview.policy}
						isSaving={task.pending}
						onSubmit={handlePolicySubmit}
					/>
				</div>
			);
	}
	return (
		<div className="space-y-4">
			{feedback ? (
				<p role="status" className="text-sm">
					{feedback}
				</p>
			) : null}
			{error || isError ? (
				<Alert variant="destructive">
					<AlertDescription>
						{error ??
							t(
								"settings.approvalEscalation.loadFailed",
								"Escalation settings could not be loaded.",
							)}{" "}
						<Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
							{t("common.retry", "Retry")}
						</Button>
					</AlertDescription>
				</Alert>
			) : null}
			<fieldset disabled={isError} className="min-w-0 space-y-4">
				{content}
			</fieldset>
		</div>
	);
}
