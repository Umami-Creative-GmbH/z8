"use client";
import { useTranslate } from "@tolgee/react";
import { type StoredConditions, storedPolicyConditions } from "./approval-policy-dialog-utils";

export function ApprovalPolicyConditions({ conditions }: { conditions: StoredConditions }) {
	const { t } = useTranslate();
	const labels = {
		approval_type: t("settings.approvalPolicies.approvalTypes", "Approval types"),
		team: t("settings.approvalPolicies.condition.team", "Team"),
		location: t("settings.approvalPolicies.condition.location", "Location"),
		absence_category: t("settings.approvalPolicies.condition.absenceCategory", "Absence category"),
		employee_group: t("settings.approvalPolicies.condition.employeeGroup", "Employee group"),
		travel_expense_amount: t(
			"settings.approvalPolicies.condition.expenseAmount",
			"Travel expense amount",
		),
		overtime_risk: t("settings.approvalPolicies.condition.overtimeRisk", "Overtime risk"),
	};
	const operators = {
		equals: t("settings.approvalPolicies.condition.equals", "Equals"),
		in: t("settings.approvalPolicies.condition.in", "Any of"),
		gte: t("settings.approvalPolicies.condition.gte", "At least"),
		lte: t("settings.approvalPolicies.condition.lte", "At most"),
		between: t("settings.approvalPolicies.condition.between", "Between"),
	};
	return (
		<div className="space-y-2 text-sm">
			<p>
				{t(
					"settings.approvalPolicies.conditionsRetained",
					"Existing policy conditions are retained when you save.",
				)}
			</p>
			<ul className="list-inside list-disc break-words text-muted-foreground">
				{storedPolicyConditions(conditions).map((condition, index) => (
					<li key={conditions[index].id}>
						{labels[condition.conditionType]} · {operators[condition.operator]} ·{" "}
						{[
							condition.value,
							...(condition.values ?? []),
							condition.amountMin,
							condition.amountMax,
						]
							.filter((value) => value != null)
							.join(" · ")}
					</li>
				))}
			</ul>
		</div>
	);
}
