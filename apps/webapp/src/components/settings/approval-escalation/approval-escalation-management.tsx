"use client";

import {
	IconAlertTriangle,
	IconLoader2,
	IconRefresh,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { toast } from "sonner";
import {
	disposeApprovalEscalationAttention,
	getApprovalEscalationOverview,
	recheckApprovalEscalationAttention,
	retryApprovalEscalationDelivery,
	reviewApprovalEscalationPolicyConflicts,
	transferApprovalEscalationAssignment,
	updateApprovalEscalationPolicy,
} from "@/app/[locale]/(app)/settings/approval-policies/escalation-actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
	type ActionFailure,
	actionErrorMessage,
	type RefusalOverrides,
} from "@/lib/organization-action/action-error-message";
import {
	EscalationAttentionCard,
	type EscalationTransferRequest,
} from "./escalation-attention-section";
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

export function ApprovalEscalationManagement({
	organizationId,
	section,
}: {
	organizationId: string;
	section: "escalation" | "attention" | "channels" | "history";
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const queryKey = approvalEscalationQueryKey(organizationId);
	const { data, isLoading, isRefetching, refetch } = useQuery({
		queryKey,
		queryFn: getApprovalEscalationOverview,
	});
	const invalidate = () => queryClient.invalidateQueries({ queryKey });
	const requestFailed = () =>
		t(
			"settings.approvalEscalation.toast.requestFailed",
			"The request failed. Try again.",
		);
	/** A refused or failed request; the server's English text is never shown. */
	const failureMessage = (failure: ActionFailure | null) =>
		actionErrorMessage(t, failure, ESCALATION_REFUSALS, [
			"settings.approvalEscalation.toast.requestFailed",
			"The request failed. Try again.",
		]);
	const overview = data?.success ? data.data : null;

	const policyMutation = useMutation({
		mutationFn: updateApprovalEscalationPolicy,
		onSettled: () => invalidate(),
	});
	const reviewMutation = useMutation({
		mutationFn: reviewApprovalEscalationPolicyConflicts,
		onSuccess: async (result) => {
			if (!result.success) {
				toast.error(failureMessage(result));
				return;
			}
			toast.success(
				t(
					"settings.approvalEscalation.toast.reviewed",
					"Conflicts marked as reviewed",
				),
			);
			await invalidate();
		},
		onError: () => toast.error(requestFailed()),
	});
	const disposeMutation = useMutation({
		mutationFn: disposeApprovalEscalationAttention,
		onSettled: () => invalidate(),
	});
	const transferMutation = useMutation({
		mutationFn: transferApprovalEscalationAssignment,
		onSettled: () => invalidate(),
	});
	const recheckMutation = useMutation({
		mutationFn: recheckApprovalEscalationAttention,
		onSuccess: async (result) => {
			if (!result.success) {
				toast.error(failureMessage(result));
				return;
			}
			toast.success(
				t(
					"settings.approvalEscalation.toast.rechecked",
					"Checked {checked} items, {resolved} resolved",
					{ checked: result.data.checked, resolved: result.data.resolved },
				),
			);
			await invalidate();
		},
		onError: () => toast.error(requestFailed()),
	});

	async function handlePolicySubmit(
		values: EscalationPolicyFormValues,
	): Promise<boolean> {
		if (!overview) return false;
		const result = await policyMutation
			.mutateAsync({
				expectedRevision: overview.policy.revision,
				enabled: values.enabled,
				responseWindowHours: values.responseWindowHours,
				reason: values.reason,
			})
			.catch(() => null);
		if (!result?.success) {
			toast.error(failureMessage(result));
			return false;
		}
		toast.success(
			result.data.changed
				? t(
						"settings.approvalEscalation.toast.saved",
						"Escalation policy saved",
					)
				: t(
						"settings.approvalEscalation.toast.unchanged",
						"No changes to save",
					),
		);
		return true;
	}

	async function handleTransfer(
		request: EscalationTransferRequest,
	): Promise<boolean> {
		const result = await transferMutation
			.mutateAsync(request)
			.catch(() => null);
		if (!result?.success) {
			toast.error(failureMessage(result));
			return false;
		}
		toast.success(
			t(
				"settings.approvalEscalation.toast.transferred",
				"Approval assignment transferred",
			),
		);
		return true;
	}

	const retryDeliveryMutation = useMutation({
		mutationFn: retryApprovalEscalationDelivery,
		onSuccess: async (result) => {
			if (!result.success) {
				toast.error(failureMessage(result));
			} else {
				toast.success(
					t(
						"settings.approvalEscalation.toast.deliveryRetried",
						"Delivery retry scheduled",
					),
				);
			}
			await invalidate();
		},
		onError: () => toast.error(requestFailed()),
	});

	async function handleDispose(
		attentionId: string,
		note: string,
	): Promise<boolean> {
		const result = await disposeMutation
			.mutateAsync({ attentionId, note })
			.catch(() => null);
		if (!result?.success) {
			toast.error(failureMessage(result));
			return false;
		}
		toast.success(
			t("settings.approvalEscalation.toast.disposed", "Attention item closed"),
		);
		return true;
	}

	if (isLoading) {
		return <Skeleton className="h-64 w-full" />;
	}
	if (!overview) {
		return (
			<Alert variant="destructive" className="max-w-xl [&>svg]:translate-y-2">
				<IconAlertTriangle className="size-4" aria-hidden="true" />
				<AlertDescription className="flex flex-wrap items-center gap-3">
					<span className="py-1.5">
						{t(
							"settings.approvalEscalation.loadFailed",
							"Escalation settings could not be loaded.",
						)}
					</span>
					<Button
						variant="outline"
						size="sm"
						onClick={() => refetch()}
						disabled={isRefetching}
					>
						{isRefetching ? (
							<IconLoader2
								className="mr-2 size-4 motion-safe:animate-spin"
								aria-hidden="true"
							/>
						) : (
							<IconRefresh className="mr-2 size-4" aria-hidden="true" />
						)}
						{t("common.retry", "Retry")}
					</Button>
				</AlertDescription>
			</Alert>
		);
	}

	switch (section) {
		case "attention":
			return (
				<div className="space-y-4">
					<EscalationOwnershipNotice control={overview.control} />
					<EscalationAttentionCard
						openAttention={overview.openAttention}
						closedAttention={overview.closedAttention}
						isRechecking={recheckMutation.isPending}
						isDisposing={disposeMutation.isPending}
						isTransferring={transferMutation.isPending}
						isRetryingDelivery={retryDeliveryMutation.isPending}
						onRecheck={() => recheckMutation.mutate()}
						onDispose={handleDispose}
						onTransfer={handleTransfer}
						onRetryDelivery={(attentionId) =>
							retryDeliveryMutation.mutate({ attentionId })
						}
					/>
				</div>
			);
		case "channels":
			return (
				<div className="space-y-4">
					<EscalationChannelsCard
						channels={overview.channels}
						responseWindowHours={overview.policy.responseWindowHours}
					/>
					<EscalationMigrationCard
						policy={overview.policy}
						isReviewing={reviewMutation.isPending}
						onReview={() => reviewMutation.mutate()}
					/>
				</div>
			);
		case "history":
			return <EscalationRevisionsCard revisions={overview.revisions} />;
		case "escalation":
			return (
				<div className="space-y-4">
					<EscalationOwnershipNotice control={overview.control} />
					<EscalationPolicyCard
						key={overview.policy.revision}
						policy={overview.policy}
						isSaving={policyMutation.isPending}
						onSubmit={handlePolicySubmit}
					/>
				</div>
			);
	}
}
