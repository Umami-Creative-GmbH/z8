import { db } from "@/db";
import {
	type AppAbility,
	canAccessApprovalInbox,
	canManageCompliance,
	hasEmployeePrincipal,
} from "@/lib/authorization";
import { decidesAnyPersonalDetails } from "@/lib/organization/personal-details/access";

/**
 * What opens the Approval inbox to an employee, each way on its own:
 *
 * - `approver`: approver access (`canAccessApprovalInbox`): every approval source, eligible
 *   manager scope and "Covering for" section the inbox has.
 * - `complianceExceptions`: managing Compliance (#1977): the organization's compliance exceptions.
 * - `personalDetails`: the personal details rule makes them a decider for someone (#2072): the
 *   personal details change requests they decide now, whatever their employee role or approval
 *   rights. Without approver access it opens that kind alone (`currentRightKindsOnly`), no other
 *   kind, eligibility scope, cover or count. An approver reads that kind through their approver
 *   access, so it is true for them without reading the rule.
 */
export type ApprovalInboxAccess = {
	approver: boolean;
	complianceExceptions: boolean;
	personalDetails: boolean;
};

export type ApprovalInboxViewer = {
	id: string;
	userId: string;
	organizationId: string;
	role: "admin" | "manager" | "employee";
};

/**
 * How this employee may open the Approval inbox, or null when they may not: the one decision the
 * inbox page, its navigation entry, list, badge, detail and decision routes share. The personal
 * details rule is read only for someone the ability alone does not let in.
 */
export async function resolveApprovalInboxAccess(input: {
	ability: AppAbility;
	employee: ApprovalInboxViewer;
}): Promise<ApprovalInboxAccess | null> {
	const { ability, employee } = input;
	if (!hasEmployeePrincipal(ability, employee)) return null;
	const approver = canAccessApprovalInbox(ability, employee);
	const complianceExceptions = canManageCompliance(ability);
	if (approver) return { approver, complianceExceptions, personalDetails: true };
	const personalDetails = await decidesAnyPersonalDetails(db, {
		organizationId: employee.organizationId,
		actorUserId: employee.userId,
	});
	if (!complianceExceptions && !personalDetails) return null;
	return { approver, complianceExceptions, personalDetails };
}
