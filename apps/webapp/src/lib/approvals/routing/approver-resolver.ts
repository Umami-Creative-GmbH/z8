import {
	type EligibleManagerEmployee,
	type EligibleManagerLink,
	type EligibleTeam,
	type EligibleTeamMembership,
	type RequesterEligibilityMode,
	requesterMayBeResolved,
	resolveDirectEligibleManagers,
	resolveEligibleManagers,
	resolvePrimaryEligibleManager,
} from "../policies/manager-eligibility";
import type { ApprovalRoutingContext } from "./types";

export interface ApprovalStageResolverSnapshot {
	approverType: string;
	approverEmployeeId?: string;
	/**
	 * `named_employees` only: every employee the kind names as a reviewer of the
	 * request, the requester included when they would review others' (#2072).
	 */
	approverEmployeeIds?: string[];
	fallbackBehavior: string;
}

export interface ApprovalStageReviewerDirectory {
	employees: EligibleManagerEmployee[];
	managerLinks: EligibleManagerLink[];
	teamMemberships: EligibleTeamMembership[];
	teams: EligibleTeam[];
	/** Replacements captured by effective departures, keyed by departed employee. */
	departureReplacements?: Array<{ employeeId: string; replacementEmployeeId: string; }>;
}

export type ApprovalStageReviewerResolution =
	| { activationMode: "human"; approverEmployeeIds: string[] }
	| {
			activationMode: "requester_auto_approve";
			reason: "requester_is_approver";
	  };

export class ApprovalStageActivationError extends Error {
	constructor(
		readonly code: "no_eligible_reviewer" | "invalid_stage_resolver",
		message: string,
	) {
		super(message);
		this.name = "ApprovalStageActivationError";
	}
}

function activeEmployeeInOrganization(
	employees: EligibleManagerEmployee[],
	organizationId: string,
	employeeId: string,
) {
	return employees.find(
		(employee) =>
			employee.id === employeeId &&
			employee.organizationId === organizationId &&
			employee.isActive,
	);
}

function activeOrganizationAdminIds(
	directory: ApprovalStageReviewerDirectory,
	organizationId: string,
) {
	return directory.employees.flatMap((employee) =>
		employee.organizationId === organizationId &&
		employee.isActive &&
		employee.role === "admin"
			? [employee.id]
			: [],
	);
}

/**
 * An explicit approver who has departed is replaced by the replacement their
 * effective departure captured, if that person is active and is not the
 * requester (which would silently auto-approve). Otherwise the stage has no
 * primary candidate and its configured fallback decides, visibly failing
 * with `fail` rather than waiting on a departed person.
 */
function specificApproverIds(
	directory: ApprovalStageReviewerDirectory,
	context: ApprovalRoutingContext,
	approverEmployeeId: string | undefined,
): string[] {
	if (!approverEmployeeId) return [];
	if (
		activeEmployeeInOrganization(
			directory.employees,
			context.organizationId,
			approverEmployeeId
		)
	) {
		return [approverEmployeeId];
	}
	const replacementId = directory.departureReplacements?.find(
		(replacement) => replacement.employeeId === approverEmployeeId,
	)?.replacementEmployeeId;
	return replacementId &&
		replacementId !== context.requesterEmployeeId &&
		activeEmployeeInOrganization(
			directory.employees,
			context.organizationId,
			replacementId
		)
		? [replacementId]
		: [];
}

function resolveDisposition(
	candidateIds: string[],
	context: ApprovalRoutingContext,
): ApprovalStageReviewerResolution {
	const approverEmployeeIds = Array.from(new Set(candidateIds)).toSorted(
		(left, right) => left.localeCompare(right),
	);
	if (approverEmployeeIds.length === 0) {
		throw new ApprovalStageActivationError(
			"no_eligible_reviewer",
			"No eligible reviewer."
		);
	}

	if (approverEmployeeIds.includes(context.requesterEmployeeId)) {
		return {
			activationMode: "requester_auto_approve",
			reason: "requester_is_approver",
		};
	}

	return { activationMode: "human", approverEmployeeIds };
}

/**
 * Kinds a requester never completes by being their own approver (#1059). The requester is never a
 * candidate of their own stage, so a stage that resolves to the requester among others goes to the
 * others. One that resolves to the requester alone runs the stage's configured fallback without
 * the requester (a `fail` fallback refuses). Only the default stage (the primary manager, no policy)
 * falls back to the organization's admins other than the requester. Without anyone it is refused.
 */
const REQUESTER_NEVER_AUTO_APPROVES: ReadonlySet<string> = new Set(["period_submission",
	"absence_change",]);

/** Whether a stage came from a matched policy or from the default approver (no policy). */
export type ApprovalStageOrigin = "policy" | "default_approver";

/**
 * A stage whose kind names its reviewers itself, such as a personal details
 * change request's deciders (#2072): routing is fixed by the kind, never by
 * approval policies, managers or a fallback. Every named active employee of the
 * organization but the requester reviews. Only when the requester alone is
 * named does the stage complete at once as their own (`requester_auto_approve`);
 * with no one at all it is refused.
 */
function resolveNamedReviewers(
	directory: ApprovalStageReviewerDirectory,
	context: ApprovalRoutingContext,
	stage: ApprovalStageResolverSnapshot,
): ApprovalStageReviewerResolution {
	if (
		!Array.isArray(stage.approverEmployeeIds) ||
		!stage.approverEmployeeIds.every((id) => typeof id === "string" && id.trim().length > 0)
	) {
		throw new ApprovalStageActivationError("invalid_stage_resolver", "Unsupported named employees.");
	}
	if (stage.fallbackBehavior !== "fail") {
		throw new ApprovalStageActivationError(
			"invalid_stage_resolver",
			"A stage naming its reviewers has no fallback.",
		);
	}
	const active = stage.approverEmployeeIds.filter((id) =>
		activeEmployeeInOrganization(directory.employees, context.organizationId, id),
	);
	const others = active.filter((id) => id !== context.requesterEmployeeId);
	if (others.length === 0 && active.includes(context.requesterEmployeeId)) {
		return { activationMode: "requester_auto_approve", reason: "requester_is_approver" };
	}
	return resolveDisposition(others, context);
}

export function resolveApprovalStageReviewers({
	context,
	stage,
	directory,
	requesterMode = "new_submission",
	stageOrigin = "policy",
}: {
	context: ApprovalRoutingContext;
	stage: ApprovalStageResolverSnapshot;
	directory: ApprovalStageReviewerDirectory;
	/** `existing_workflow` only for a stage of an already persisted workflow. */
	requesterMode?: RequesterEligibilityMode;
	stageOrigin?: ApprovalStageOrigin;
}): ApprovalStageReviewerResolution {
	if (stage.approverType === "named_employees") {
		return resolveNamedReviewers(directory, context, stage);
	}
	if (
		stage.approverType !== "direct_manager" &&
		stage.approverType !== "manager_manager" &&
		stage.approverType !== "org_admin" &&
		stage.approverType !== "specific_employee"
	) {
		throw new ApprovalStageActivationError(
			"invalid_stage_resolver",
			"Unsupported approver type."
		);
	}

	if (
		stage.approverType === "specific_employee" &&
		(typeof stage.approverEmployeeId !== "string" ||
			stage.approverEmployeeId.trim().length === 0)
	) {
		throw new ApprovalStageActivationError(
			"invalid_stage_resolver",
			"Unsupported specific employee.",
		);
	}

	if (
		stage.fallbackBehavior !== "fail" &&
		stage.fallbackBehavior !== "default_manager" &&
		stage.fallbackBehavior !== "organization_admin"
	) {
		throw new ApprovalStageActivationError(
			"invalid_stage_resolver",
			"Unsupported fallback behavior.",
		);
	}

	const requester = directory.employees.find(
		(employee) =>
			employee.id === context.requesterEmployeeId &&
			employee.organizationId === context.organizationId,
	);
	const requesterResolvable = requesterMayBeResolved({
		requesterExistsInOrganization: requester !== undefined,
		requesterIsActive: requester?.isActive === true,
		mode: requesterMode,
	});

	const managerInput = {
		...directory,
		organizationId: context.organizationId,
		requesterEmployeeId: context.requesterEmployeeId,
		requesterMode,
	};

	const primaryCandidateIds = requesterResolvable
		? (() => {
				switch (stage.approverType) {
					case "direct_manager": {
						const result = resolveEligibleManagers(managerInput);
						return result.ok ? result.managerIds : [];
					}
					case "manager_manager": {
						const primary = resolvePrimaryEligibleManager(managerInput);
						if (!primary.ok) {
							return [];
						}

						// The intermediate manager is a current approver, never historical.
						const result = resolveDirectEligibleManagers({
							...managerInput,
							requesterEmployeeId: primary.managerId,
							requesterMode: "new_submission",
						});
						return result.ok ? result.managerIds : [];
					}
					case "org_admin":
						return activeOrganizationAdminIds(
							directory,
							context.organizationId
						);
					case "specific_employee":
						return specificApproverIds(
							directory,
							context,
							stage.approverEmployeeId
						);
				}
			})()
		: [];

	const fallbackCandidateIds = (): string[] => {
		switch (stage.fallbackBehavior) {
			case "fail":
				return [];
			case "default_manager": {
				const result = resolveEligibleManagers(managerInput);
				return result.ok ? result.managerIds : [];
			}
			case "organization_admin":
				return activeOrganizationAdminIds(directory, context.organizationId);
			default:
				throw new ApprovalStageActivationError(
					"invalid_stage_resolver",
					"Unsupported fallback behavior.",
				);
		}
	};

	if (REQUESTER_NEVER_AUTO_APPROVES.has(context.workflowType)) {
		const withoutRequester = (ids: string[]) =>
			ids.filter((id) => id !== context.requesterEmployeeId);
		const primary = withoutRequester(primaryCandidateIds);
		if (primary.length > 0) {
			return resolveDisposition(primary, context);
		}
		const requesterWasTheOnlyCandidate = primaryCandidateIds.length > 0;
		if (stageOrigin === "default_approver" && requesterWasTheOnlyCandidate) {
			return resolveDisposition(
				withoutRequester(activeOrganizationAdminIds(directory, context.organizationId)),
				context,
			);
		}
		return resolveDisposition(withoutRequester(fallbackCandidateIds()), context);
	}

	if (primaryCandidateIds.length > 0) {
		return resolveDisposition(primaryCandidateIds, context);
	}
	return resolveDisposition(fallbackCandidateIds(), context);
}
