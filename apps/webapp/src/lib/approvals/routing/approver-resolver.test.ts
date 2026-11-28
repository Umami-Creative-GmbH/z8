import { describe, expect, it } from "vitest";
import type {
	EligibleManagerEmployee,
	EligibleManagerLink,
	EligibleTeam,
	EligibleTeamMembership,
} from "../policies/manager-eligibility";
import {
	ApprovalStageActivationError,
	type ApprovalStageResolverSnapshot,
	resolveApprovalStageReviewers,
} from "./approver-resolver";
import type { ApprovalRoutingContext } from "./types";

interface Directory {
	employees: EligibleManagerEmployee[];
	managerLinks: EligibleManagerLink[];
	teamMemberships: EligibleTeamMembership[];
	teams: EligibleTeam[];
	departureReplacements?: Array<{ employeeId: string; replacementEmployeeId: string }>;
}

function context(): ApprovalRoutingContext {
	return {
		organizationId: "org-1",
		workflowType: "manual_time_submission",
		source: { type: "time_entry", id: "entry-1" },
		requesterEmployeeId: "requester",
		teamIds: [],
		locationId: null,
		absenceCategoryId: null,
		travelExpenseAmount: null,
		overtimeRisk: null,
		employeeGroupIds: [],
	};
}

function stage(
	overrides: Partial<ApprovalStageResolverSnapshot> = {},
): ApprovalStageResolverSnapshot {
	return {
		approverType: "direct_manager",
		fallbackBehavior: "fail",
		...overrides,
	};
}

function directory(overrides: Partial<Directory> = {}): Directory {
	return {
		employees: [
			{
				id: "requester",
				organizationId: "org-1",
				isActive: true,
				role: "employee",
			},
			{
				id: "manager-a",
				organizationId: "org-1",
				isActive: true,
				role: "manager",
			},
			{
				id: "manager-b",
				organizationId: "org-1",
				isActive: true,
				role: "manager",
			},
			{
				id: "director-a",
				organizationId: "org-1",
				isActive: true,
				role: "manager",
			},
			{
				id: "director-b",
				organizationId: "org-1",
				isActive: true,
				role: "manager",
			},
			{
				id: "team-lead",
				organizationId: "org-1",
				isActive: true,
				role: "manager",
			},
			{ id: "admin-a", organizationId: "org-1", isActive: true, role: "admin" },
			{ id: "admin-b", organizationId: "org-1", isActive: true, role: "admin" },
			{
				id: "inactive",
				organizationId: "org-1",
				isActive: false,
				role: "admin",
			},
			{
				id: "foreign",
				organizationId: "org-2",
				isActive: true,
				role: "admin",
			},
		],
		managerLinks: [],
		teamMemberships: [],
		teams: [],
		...overrides,
	};
}

function expectActivationError(
	resolve: () => unknown,
	code: ApprovalStageActivationError["code"],
	message: string,
) {
	try {
		resolve();
	} catch (error) {
		expect(error).toBeInstanceOf(ApprovalStageActivationError);
		expect(error).toMatchObject({ code, message });
		return;
	}

	throw new Error("Expected reviewer resolution to throw an activation error.");
}

describe("resolveApprovalStageReviewers", () => {
	it("returns every sorted eligible direct manager", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage(),
				directory: directory({
					managerLinks: [
						{ employeeId: "requester", managerId: "manager-b" },
						{
							employeeId: "requester",
							managerId: "manager-a",
							isPrimary: true,
						},
					],
				}),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["manager-a", "manager-b"],
		});
	});

	it("uses team managers when the requester has no direct manager", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage(),
				directory: directory({
					teamMemberships: [{ employeeId: "requester", teamId: "team-a" }],
					teams: [
						{
							id: "team-a",
							organizationId: "org-1",
							primaryManagerId: "manager-a",
						},
					],
				}),
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["manager-a"] });
	});

	it("uses the deterministic primary team manager and only its direct managers for manager_manager", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({ approverType: "manager_manager" }),
				directory: directory({
					managerLinks: [
						{ employeeId: "manager-a", managerId: "director-a" },
						{ employeeId: "manager-b", managerId: "director-b" },
					],
					teamMemberships: [
						{ employeeId: "requester", teamId: "team-b" },
						{ employeeId: "requester", teamId: "team-a" },
						{ employeeId: "manager-a", teamId: "leadership" },
					],
					teams: [
						{
							id: "team-a",
							organizationId: "org-1",
							primaryManagerId: "manager-a",
						},
						{
							id: "team-b",
							organizationId: "org-1",
							primaryManagerId: "manager-b",
						},
						{
							id: "leadership",
							organizationId: "org-1",
							primaryManagerId: "team-lead",
						},
					],
				}),
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["director-a"] });
	});

	it("uses the primary direct manager's active direct manager for manager_manager", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({ approverType: "manager_manager" }),
				directory: directory({
					managerLinks: [
						{ employeeId: "requester", managerId: "manager-b" },
						{
							employeeId: "requester",
							managerId: "manager-a",
							isPrimary: true,
						},
						{ employeeId: "manager-a", managerId: "director-a" },
					],
				}),
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["director-a"] });
	});

	it("does not use a selected primary manager's team fallback for manager_manager", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({ approverType: "manager_manager" }),
					directory: directory({
						managerLinks: [
							{
								employeeId: "requester",
								managerId: "manager-a",
								isPrimary: true,
							},
						],
						teamMemberships: [
							{ employeeId: "manager-a", teamId: "leadership" },
						],
						teams: [
							{
								id: "leadership",
								organizationId: "org-1",
								primaryManagerId: "team-lead",
							},
						],
					}),
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it("returns every active organization admin", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({ approverType: "org_admin" }),
				directory: directory(),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["admin-a", "admin-b"],
		});
	});

	it("returns an active specific employee in the organization", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "manager-a",
				}),
				directory: directory(),
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["manager-a"] });
	});

	it.each([
		"inactive",
		"foreign",
	])("fails closed for a %s specific employee", (approverEmployeeId) => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId,
					}),
					directory: directory(),
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it("returns requester auto approval when the requester is an eligible candidate", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "requester",
				}),
				directory: directory(),
			}),
		).toEqual({
			activationMode: "requester_auto_approve",
			reason: "requester_is_approver",
		});
	});

	describe("a period submission routed to its own requester (#1059)", () => {
		const periodContext = (): ApprovalRoutingContext => ({
			...context(),
			workflowType: "period_submission",
			source: { type: "period_submission", id: "submission-1" },
		});
		const requesterIsAdmin = () =>
			directory({
				employees: directory().employees.map((employee) =>
					employee.id === "requester" ? { ...employee, role: "admin" } : employee,
				),
			});

		it("never auto-approves: the other candidates of the stage decide", () => {
			expect(
				resolveApprovalStageReviewers({
					context: periodContext(),
					stage: stage({ approverType: "org_admin" }),
					directory: requesterIsAdmin(),
				}),
			).toEqual({ activationMode: "human", approverEmployeeIds: ["admin-a", "admin-b"] });
		});

		it("is left to the organization's admins when the requester is their own default approver", () => {
			expect(
				resolveApprovalStageReviewers({
					context: periodContext(),
					stage: stage({ approverType: "specific_employee", approverEmployeeId: "requester" }),
					stageOrigin: "default_approver",
					directory: directory(),
				}),
			).toEqual({ activationMode: "human", approverEmployeeIds: ["admin-a", "admin-b"] });
		});

		it("honours a policy stage's fail fallback when the requester is its only candidate", () => {
			expectActivationError(
				() =>
					resolveApprovalStageReviewers({
						context: periodContext(),
						stage: stage({ approverType: "specific_employee", approverEmployeeId: "requester" }),
						directory: directory(),
					}),
				"no_eligible_reviewer",
				"No eligible reviewer.",
			);
		});

		it("uses a policy stage's own fallback when the requester is its only candidate", () => {
			expect(
				resolveApprovalStageReviewers({
					context: periodContext(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "requester",
						fallbackBehavior: "organization_admin",
					}),
					directory: requesterIsAdmin(),
				}),
			).toEqual({ activationMode: "human", approverEmployeeIds: ["admin-a", "admin-b"] });
		});

		it("is refused when nobody but the requester could decide", () => {
			expectActivationError(
				() =>
					resolveApprovalStageReviewers({
						context: periodContext(),
						stage: stage({ approverType: "specific_employee", approverEmployeeId: "requester" }),
						stageOrigin: "default_approver",
						directory: directory({
							employees: directory().employees.filter(
								(employee) => employee.role !== "admin",
							),
						}),
					}),
				"no_eligible_reviewer",
				"No eligible reviewer.",
			);
		});
	});

	it("uses every sorted normal manager when default_manager follows an ineligible primary", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "inactive",
					fallbackBehavior: "default_manager",
				}),
				directory: directory({
					managerLinks: [
						{ employeeId: "requester", managerId: "manager-b" },
						{ employeeId: "requester", managerId: "manager-a" },
						{ employeeId: "requester", managerId: "manager-b" },
					],
				}),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["manager-a", "manager-b"],
		});
	});

	it("uses active in-organization admins when organization_admin follows an ineligible primary", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "inactive",
					fallbackBehavior: "organization_admin",
				}),
				directory: directory({
					employees: [
						...directory().employees,
						{
							id: "admin-b",
							organizationId: "org-1",
							isActive: true,
							role: "admin",
						},
					],
				}),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["admin-a", "admin-b"],
		});
	});

	it("auto-approves when the requester is an organization_admin fallback candidate", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "inactive",
					fallbackBehavior: "organization_admin",
				}),
				directory: directory({
					employees: directory().employees.map((employee) =>
						employee.id === "requester"
							? { ...employee, role: "admin" }
							: employee,
					),
				}),
			}),
		).toEqual({
			activationMode: "requester_auto_approve",
			reason: "requester_is_approver",
		});
	});

	it("does not use a human fallback when fail follows an ineligible primary", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "inactive",
						fallbackBehavior: "fail",
					}),
					directory: directory({
						managerLinks: [{ employeeId: "requester", managerId: "manager-a" }],
					}),
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it.each([
		["default_manager", directory()],
		[
			"organization_admin",
			directory({
				employees: directory().employees.filter(
					(employee) => employee.role !== "admin",
				),
			}),
		],
	])("fails closed when the %s fallback has no candidate", (fallbackBehavior, fallbackDirectory) => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "inactive",
						fallbackBehavior,
					}),
					directory: fallbackDirectory,
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it("fails closed for an unsupported persisted fallback value", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "inactive",
						fallbackBehavior: "unknown",
					}),
					directory: directory(),
				}),
			"invalid_stage_resolver",
			"Unsupported fallback behavior.",
		);
	});

	it("fails closed for an unsupported fallback when the primary has a human reviewer", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "manager-a",
						fallbackBehavior: "unknown",
					}),
					directory: directory(),
				}),
			"invalid_stage_resolver",
			"Unsupported fallback behavior.",
		);
	});

	it("fails closed for an unsupported fallback when the primary auto-approves", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "requester",
						fallbackBehavior: "unknown",
					}),
					directory: directory(),
				}),
			"invalid_stage_resolver",
			"Unsupported fallback behavior.",
		);
	});

	it.each([
		[
			"missing",
			undefined,
			"default_manager",
			directory({
				managerLinks: [{ employeeId: "requester", managerId: "manager-a" }],
			}),
		],
		["blank", "", "organization_admin", directory()],
		[
			"non-string",
			42 as unknown as string,
			"default_manager",
			directory({
				managerLinks: [{ employeeId: "requester", managerId: "manager-a" }],
			}),
		],
	])("fails closed for a %s specific_employee ID before fallback resolution", (_description, approverEmployeeId, fallbackBehavior, fallbackDirectory) => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId,
						fallbackBehavior,
					}),
					directory: fallbackDirectory,
				}),
			"invalid_stage_resolver",
			"Unsupported specific employee.",
		);
	});

	it("uses organization_admin fallback when an inactive requester has no primary candidate", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "manager-a",
					fallbackBehavior: "organization_admin",
				}),
				directory: directory({
					employees: directory().employees.map((employee) =>
						employee.id === "requester"
							? { ...employee, isActive: false, role: "admin" }
							: employee,
					),
				}),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["admin-a", "admin-b"],
		});
	});

	it("fails closed when an inactive requester has no primary candidate and fallback is fail", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType: "specific_employee",
						approverEmployeeId: "inactive",
						fallbackBehavior: "fail",
					}),
					directory: directory({
						employees: directory().employees.map((employee) =>
							employee.id === "requester"
								? { ...employee, isActive: false }
								: employee,
						),
					}),
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it("resolves the managers of a departed requester for an existing workflow stage", () => {
		const departed = directory({
			employees: directory().employees.map((employee) =>
				employee.id === "requester" ? { ...employee, isActive: false } : employee,
			),
			managerLinks: [
				{ employeeId: "requester", managerId: "manager-a", isPrimary: true },
				{ employeeId: "manager-a", managerId: "director-a", isPrimary: true },
			],
		});
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage(),
				directory: departed,
				requesterMode: "existing_workflow",
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["manager-a"] });
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({ approverType: "manager_manager" }),
				directory: departed,
				requesterMode: "existing_workflow",
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["director-a"] });
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage(),
					directory: departed,
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it("does not resolve a foreign historical requester for an existing workflow stage", () => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage(),
					directory: directory({
						employees: directory().employees.map((employee) =>
							employee.id === "requester"
								? { ...employee, organizationId: "org-2", isActive: false }
								: employee,
						),
						managerLinks: [{ employeeId: "requester", managerId: "manager-a" }],
					}),
					requesterMode: "existing_workflow",
				}),
			"no_eligible_reviewer",
			"No eligible reviewer.",
		);
	});

	it("routes an explicit stage for a departed approver to the captured replacement", () => {
		const departedDirectory = directory({
			employees: directory().employees.map((employee) =>
				employee.id === "manager-a" ? { ...employee, isActive: false } : employee,
			),
			departureReplacements: [{ employeeId: "manager-a", replacementEmployeeId: "manager-b" }],
		});
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({ approverType: "specific_employee", approverEmployeeId: "manager-a" }),
				directory: departedDirectory,
			}),
		).toEqual({ activationMode: "human", approverEmployeeIds: ["manager-b"] });
	});

	it("fails visibly instead of auto-approving when a departed approver has no usable replacement", () => {
		for (const replacements of [
			[],
			[{ employeeId: "manager-a", replacementEmployeeId: "inactive" }],
			// A replacement who is the requester would auto-approve their own request.
			[{ employeeId: "manager-a", replacementEmployeeId: "requester" }],
		]) {
			expectActivationError(
				() =>
					resolveApprovalStageReviewers({
						context: context(),
						stage: stage({ approverType: "specific_employee", approverEmployeeId: "manager-a" }),
						directory: directory({
							employees: directory().employees.map((employee) =>
								employee.id === "manager-a" ? { ...employee, isActive: false } : employee,
							),
							departureReplacements: replacements,
						}),
					}),
				"no_eligible_reviewer",
				"No eligible reviewer.",
			);
		}
	});

	it("uses organization_admin fallback when the requester is absent from the directory", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "manager-a",
					fallbackBehavior: "organization_admin",
				}),
				directory: directory({
					employees: directory().employees.filter(
						(employee) => employee.id !== "requester",
					),
				}),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["admin-a", "admin-b"],
		});
	});

	it("uses organization_admin fallback when the requester belongs to another organization", () => {
		expect(
			resolveApprovalStageReviewers({
				context: context(),
				stage: stage({
					approverType: "specific_employee",
					approverEmployeeId: "manager-a",
					fallbackBehavior: "organization_admin",
				}),
				directory: directory({
					employees: directory().employees.map((employee) =>
						employee.id === "requester"
							? { ...employee, organizationId: "org-2", role: "admin" }
							: employee,
					),
				}),
			}),
		).toEqual({
			activationMode: "human",
			approverEmployeeIds: ["admin-a", "admin-b"],
		});
	});

	it.each([
		"team_lead",
		"unknown",
	])("rejects unsupported %s resolver types without fallback", (approverType) => {
		expectActivationError(
			() =>
				resolveApprovalStageReviewers({
					context: context(),
					stage: stage({
						approverType,
						fallbackBehavior: "organization_admin",
					}),
					directory: directory(),
				}),
			"invalid_stage_resolver",
			"Unsupported approver type.",
		);
	});

	describe("a stage naming its reviewers (kind-supplied routing, #2072)", () => {
		const named = (approverEmployeeIds: string[]) =>
			stage({ approverType: "named_employees", approverEmployeeIds });

		it("assigns every named active employee of the organization but the requester", () => {
			expect(
				resolveApprovalStageReviewers({
					context: context(),
					stage: named(["manager-b", "requester", "admin-a", "inactive", "foreign"]),
					directory: directory(),
				}),
			).toEqual({ activationMode: "human", approverEmployeeIds: ["admin-a", "manager-b"] });
		});

		it("completes at once as the requester's own when the requester alone is named", () => {
			expect(
				resolveApprovalStageReviewers({
					context: context(),
					stage: named(["requester", "inactive"]),
					directory: directory(),
				}),
			).toEqual({ activationMode: "requester_auto_approve", reason: "requester_is_approver" });
		});

		it("refuses a stage naming no one who can review, never falling back", () => {
			expectActivationError(
				() =>
					resolveApprovalStageReviewers({
						context: context(),
						stage: { ...named(["inactive"]), fallbackBehavior: "organization_admin" },
						directory: directory(),
					}),
				"invalid_stage_resolver",
				"A stage naming its reviewers has no fallback.",
			);
			expectActivationError(
				() =>
					resolveApprovalStageReviewers({
						context: context(),
						stage: named(["inactive", "foreign"]),
						directory: directory(),
					}),
				"no_eligible_reviewer",
				"No eligible reviewer.",
			);
		});

		it("refuses a named stage without its list", () => {
			expectActivationError(
				() =>
					resolveApprovalStageReviewers({
						context: context(),
						stage: stage({ approverType: "named_employees" }),
						directory: directory(),
					}),
				"invalid_stage_resolver",
				"Unsupported named employees.",
			);
		});
	});
});
