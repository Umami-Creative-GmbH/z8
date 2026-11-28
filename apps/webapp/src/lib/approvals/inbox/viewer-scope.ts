import { db } from "@/db";
import { loadInboxCovers } from "@/lib/approvals/deputy/deputy-decision-store";
import { getEligibleApprovalScopesForManager } from "@/lib/approvals/policies/manager-eligibility-db";
import type { AppAbility } from "@/lib/authorization";
import { type Clock, systemClock } from "@/lib/datetime/temporal-core";
import { resolveComplianceExceptionInboxScope } from "./compliance-exception-inbox";
import { type ApprovalInboxViewer, resolveApprovalInboxAccess } from "./inbox-access";
import type { ApprovalInboxListParams } from "./read-service";

/** What a viewer's Approval inbox reads: the same for its list, its badge and its summaries. */
export type ApprovalInboxViewerScope = Pick<
	ApprovalInboxListParams,
	| "approverId"
	| "organizationId"
	| "includeAllApprovers"
	| "eligibleApprovalScopes"
	| "covering"
	| "complianceExceptionsOnly"
	| "currentRightKindsOnly"
	| "complianceExceptionScope"
>;

/**
 * The approvals and compliance exceptions this employee's inbox shows, or null when they may
 * not open it (#1977, `resolveApprovalInboxAccess`). With `manage Approval` every approval of the
 * organization, else their assignments, eligible manager scopes and the absent approvers they
 * cover for. Without approver access, managing Compliance shows compliance exceptions, and
 * deciding personal details (#2072) the personal details change requests they decide, nothing else.
 */
export async function resolveApprovalInboxViewerScope(input: {
	ability: AppAbility;
	employee: ApprovalInboxViewer;
	clock?: Clock;
	/**
	 * False for a caller that shows no "Covering for" sections (the manager briefing, #1980): its
	 * deputy covers are not read. Defaults to true.
	 */
	includeCovering?: boolean;
}): Promise<ApprovalInboxViewerScope | null> {
	const { ability, employee } = input;
	const access = await resolveApprovalInboxAccess({ ability, employee });
	if (!access) return null;
	const canManageApprovals = ability.cannot("manage", "Approval") === false;
	const approverAccess = access.approver;
	const readsEligibility = approverAccess && !canManageApprovals;
	const eligibleApprovalScopes = readsEligibility
		? await getEligibleApprovalScopesForManager({
				db,
				managerEmployeeId: employee.id,
				organizationId: employee.organizationId,
			})
		: [];
	return {
		approverId: employee.id,
		organizationId: employee.organizationId,
		includeAllApprovers: canManageApprovals || undefined,
		eligibleApprovalScopes,
		// "Covering for": absent approvers this employee covers for now (#1016).
		covering:
			approverAccess && input.includeCovering !== false
				? await loadInboxCovers(db, {
						organizationId: employee.organizationId,
						deputyEmployeeId: employee.id,
						at: (input.clock ?? systemClock).nowInstant(),
					})
				: [],
		...(approverAccess
			? {}
			: access.personalDetails
				? { currentRightKindsOnly: true }
				: { complianceExceptionsOnly: true }),
		// ArbZG compliance exceptions this employee sees (ADR-0005), from the eligibility read
		// above when there was one; without approver access only by managing Compliance.
		complianceExceptionScope:
			approverAccess || access.complianceExceptions
				? await resolveComplianceExceptionInboxScope({
						organizationId: employee.organizationId,
						employeeId: employee.id,
						canManageCompliance: access.complianceExceptions,
						...(readsEligibility ? { eligibleApprovalScopes } : {}),
					})
				: null,
	};
}
