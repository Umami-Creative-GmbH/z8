export type ApprovalPolicyApproverType =
	| "direct_manager"
	| "manager_manager"
	| "org_admin"
	| "specific_employee";

export const approvalTypeOptions = [
	{ value: "absence" },
	{ value: "time_correction" },
	{ value: "manual_time_submission" },
	{ value: "policy_clock_out" },
	{ value: "travel_expense" },
	{ value: "shift_request" },
	{ value: "compliance_exception" },
	{ value: "period_submission" },
] as const;

export type ApprovalPolicyApprovalType = (typeof approvalTypeOptions)[number]["value"];

export const fallbackBehaviorOptions = [
	{ value: "fail" },
	{ value: "default_manager" },
	{ value: "organization_admin" },
] as const;

export type ApprovalPolicyFallbackBehavior = (typeof fallbackBehaviorOptions)[number]["value"];

export interface ApprovalPolicyFormValues {
	name: string;
	description: string;
	isActive: boolean;
	priority: string;
	approvalTypes: ApprovalPolicyApprovalType[];
	stages: Array<{
		localId: string;
		label: string;
		approverType: ApprovalPolicyApproverType;
		approverEmployeeId: string;
		fallbackBehavior: ApprovalPolicyFallbackBehavior;
	}>;
}

interface ApprovalPolicyPayloadMessages {
	activePolicyRequiresStage: string;
	specificEmployeeRequiresId: string;
}

export const defaultApprovalPolicyFormValues: ApprovalPolicyFormValues = {
	name: "",
	description: "",
	isActive: false,
	priority: "10",
	approvalTypes: [],
	stages: [],
};

export function buildApprovalPolicyPayload(
	values: ApprovalPolicyFormValues,
	messages: ApprovalPolicyPayloadMessages = {
		activePolicyRequiresStage: "Active policies require at least one approval stage.",
		specificEmployeeRequiresId: "Specific employee stages require an approver employee ID.",
	},
) {
	if (values.isActive && values.stages.length === 0) {
		throw new Error(messages.activePolicyRequiresStage);
	}

	if (
		values.stages.some(
			(stage) => stage.approverType === "specific_employee" && !stage.approverEmployeeId.trim(),
		)
	) {
		throw new Error(messages.specificEmployeeRequiresId);
	}

	return {
		name: values.name.trim(),
		description: values.description.trim(),
		isActive: values.isActive,
		priority: Number(values.priority),
		conditions: values.approvalTypes.length
			? [
					{
						conditionType: "approval_type" as const,
						operator: "in" as const,
						values: values.approvalTypes,
					},
				]
			: [],
		stages: values.stages.map((stage, index) => ({
			id: stage.localId,
			stepOrder: index + 1,
			label: stage.label.trim(),
			approverType: stage.approverType,
			fallbackBehavior: stage.fallbackBehavior,
			...(stage.approverEmployeeId.trim()
				? { approverEmployeeId: stage.approverEmployeeId.trim() }
				: {}),
		})),
	};
}

import type {
	getApprovalPolicies,
	upsertApprovalPolicy,
} from "@/app/[locale]/(app)/settings/approval-policies/actions";

export type ApprovalPolicyPayload = Parameters<typeof upsertApprovalPolicy>[0];
type StoredPolicy = Extract<
	Awaited<ReturnType<typeof getApprovalPolicies>>,
	{ success: true }
>["data"][number];
export type StoredConditions = StoredPolicy["conditions"];

export function policyEditorValues(policy: StoredPolicy): ApprovalPolicyFormValues {
	return {
		name: policy.name,
		description: policy.description ?? "",
		priority: String(policy.priority),
		isActive: policy.isActive,
		approvalTypes: [],
		stages: [...policy.stages]
			.sort((a, b) => a.stepOrder - b.stepOrder)
			.map((stage) => ({
				localId: stage.id,
				label: stage.label,
				approverType: stage.approverType,
				approverEmployeeId: stage.approverEmployeeId ?? "",
				fallbackBehavior: stage.fallbackBehavior as ApprovalPolicyFallbackBehavior,
			})),
	};
}

/** Editing existing policies keeps every original condition; the editor never guesses a route. */
export function storedPolicyConditions(
	conditions: StoredConditions,
): ApprovalPolicyPayload["conditions"] {
	return conditions.map((condition) => {
		const json = condition.valueJson as { value?: string; values?: string[] } | null;
		return {
			conditionType: condition.conditionType,
			operator: condition.operator,
			value:
				json?.value ??
				condition.teamId ??
				condition.locationId ??
				condition.absenceCategoryId ??
				condition.employeeGroupId ??
				condition.overtimeRisk ??
				undefined,
			values: json?.values,
			amountMin: condition.amountMin == null ? undefined : Number(condition.amountMin),
			amountMax: condition.amountMax == null ? undefined : Number(condition.amountMax),
		};
	});
}
