/**
 * CASL Ability Builder Tests
 *
 * Tests the role × action × subject matrix for authorization.
 * Ensures proper tenant isolation and permission flag grants.
 */

import type { ForcedSubject } from "@casl/ability";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
	canAccessApprovalInbox,
	canManageCompliance,
	canOpenApprovalInbox,
	createEmptyAbility,
	defineAbilityFor,
	type PrincipalContext,
} from "../index";
import { asAppSubject } from "../subjects";

describe("asAppSubject types", () => {
	it("preserves the literal forced subject type for ability checks", () => {
		const ability = createEmptyAbility();
		const timeEntrySubject = asAppSubject("TimeEntry", {
			employeeId: EMPLOYEE_1,
			organizationId: ORG_1,
		});

		expectTypeOf(timeEntrySubject).toMatchTypeOf<ForcedSubject<"TimeEntry">>();
		expect(ability.can("read", timeEntrySubject)).toBe(false);
	});
});

// ============================================
// TEST FIXTURES
// ============================================

const ORG_1 = "org-1";
const ORG_2 = "org-2";
const TEAM_1 = "team-1";
const EMPLOYEE_1 = "emp-1";
const EMPLOYEE_2 = "emp-2";
const USER_1 = "user-1";

function createPrincipal(overrides: Partial<PrincipalContext> = {}): PrincipalContext {
	return {
		userId: USER_1,
		isPlatformAdmin: false,
		activeOrganizationId: ORG_1,
		orgMembership: null,
		employee: null,
		permissions: { orgWide: null, byTeamId: new Map() },
		managedEmployeeIds: [],
		customRoles: [],
		...overrides,
	};
}

// ============================================
// PLATFORM ADMIN TESTS
// ============================================

describe("Platform Admin", () => {
	it("can manage all resources", () => {
		const principal = createPrincipal({ isPlatformAdmin: true });
		const ability = defineAbilityFor(principal);

		expect(ability.can("manage", "all")).toBe(true);
		expect(ability.can("manage", "Platform")).toBe(true);
		expect(ability.can("manage", "User")).toBe(true);
		expect(ability.can("manage", "Organization")).toBe(true);
	});

	it("has full access to all subjects", () => {
		const principal = createPrincipal({
			isPlatformAdmin: true,
			activeOrganizationId: ORG_1,
		});
		const ability = defineAbilityFor(principal);

		expect(ability.can("manage", "Team")).toBe(true);
		expect(ability.can("manage", "Employee")).toBe(true);
		expect(ability.can("manage", "OrgBilling")).toBe(true);
	});
});

// ============================================
// ORGANIZATION OWNER TESTS
// ============================================

describe("Organization Owner", () => {
	const ownerPrincipal = createPrincipal({
		orgMembership: {
			organizationId: ORG_1,
			role: "owner",
			status: "active",
		},
	});

	it("can manage organization settings", () => {
		const ability = defineAbilityFor(ownerPrincipal);

		expect(ability.can("manage", "OrgSettings")).toBe(true);
		expect(ability.can("update", "OrgSettings")).toBe(true);
	});

	it("can manage billing", () => {
		const ability = defineAbilityFor(ownerPrincipal);

		expect(ability.can("manage", "OrgBilling")).toBe(true);
		expect(ability.can("read", "OrgBilling")).toBe(true);
	});

	it("can manage payroll officer settings", () => {
		const ability = defineAbilityFor(ownerPrincipal);

		expect(ability.can("manage", "PayrollOfficerSettings")).toBe(true);
	});

	it("can manage webhooks", () => {
		const ability = defineAbilityFor(ownerPrincipal);

		expect(ability.can("manage", "OrgWebhooks")).toBe(true);
	});

	it("can manage members", () => {
		const ability = defineAbilityFor(ownerPrincipal);

		expect(ability.can("manage", "OrgMembers")).toBe(true);
		expect(ability.can("invite", "OrgMembers")).toBe(true);
	});

	it("can read, export, and configure Works Council mode", () => {
		const ability = defineAbilityFor(ownerPrincipal);

		expect(ability.can("read", "WorksCouncil")).toBe(true);
		expect(ability.can("export", "WorksCouncil")).toBe(true);
		expect(ability.can("configure", "WorksCouncil")).toBe(true);
	});

	it("cannot access different organization", () => {
		// Owner with different active org cannot manage ORG_2
		const principalWithDifferentOrg = createPrincipal({
			activeOrganizationId: ORG_2,
			orgMembership: {
				organizationId: ORG_2,
				role: "member", // Just a member in ORG_2
				status: "active",
			},
		});
		const ability = defineAbilityFor(principalWithDifferentOrg);

		expect(ability.can("manage", "OrgSettings")).toBe(false);
		expect(ability.can("manage", "OrgBilling")).toBe(false);
	});
});

// ============================================
// ORGANIZATION ADMIN TESTS
// ============================================

describe("Organization Admin", () => {
	const adminPrincipal = createPrincipal({
		orgMembership: {
			organizationId: ORG_1,
			role: "admin",
			status: "active",
		},
	});

	it("can read and update organization settings", () => {
		const ability = defineAbilityFor(adminPrincipal);

		expect(ability.can("read", "OrgSettings")).toBe(true);
		expect(ability.can("update", "OrgSettings")).toBe(true);
	});

	it("can manage webhooks and members", () => {
		const ability = defineAbilityFor(adminPrincipal);

		expect(ability.can("manage", "OrgWebhooks")).toBe(true);
		expect(ability.can("manage", "OrgMembers")).toBe(true);
	});

	it("can manage billing", () => {
		const ability = defineAbilityFor(adminPrincipal);

		expect(ability.can("manage", "OrgBilling")).toBe(true);
		expect(ability.can("read", "OrgBilling")).toBe(true);
	});

	it("can manage payroll officer settings", () => {
		const ability = defineAbilityFor(adminPrincipal);

		expect(ability.can("manage", "PayrollOfficerSettings")).toBe(true);
	});

	it("can read, export, and configure Works Council mode", () => {
		const ability = defineAbilityFor(adminPrincipal);

		expect(ability.can("read", "WorksCouncil")).toBe(true);
		expect(ability.can("export", "WorksCouncil")).toBe(true);
		expect(ability.can("configure", "WorksCouncil")).toBe(true);
	});
});

// ============================================
// ORGANIZATION MEMBER TESTS
// ============================================

describe("Organization Member", () => {
	const memberPrincipal = createPrincipal({
		orgMembership: {
			organizationId: ORG_1,
			role: "member",
			status: "active",
		},
	});

	it("can read organization but not update", () => {
		const ability = defineAbilityFor(memberPrincipal);

		// Members have read access to Organization
		expect(ability.can("read", "Organization")).toBe(true);
		expect(ability.can("update", "Organization")).toBe(false);
		expect(ability.can("delete", "Organization")).toBe(false);
	});

	it("cannot manage org settings", () => {
		const ability = defineAbilityFor(memberPrincipal);

		expect(ability.can("manage", "OrgSettings")).toBe(false);
		expect(ability.can("manage", "OrgBilling")).toBe(false);
		expect(ability.can("manage", "OrgMembers")).toBe(false);
	});

	it("cannot manage payroll officer settings", () => {
		const ability = defineAbilityFor(memberPrincipal);

		expect(ability.can("manage", "PayrollOfficerSettings")).toBe(false);
	});

	it("cannot read, export, or configure Works Council mode", () => {
		const ability = defineAbilityFor(memberPrincipal);

		expect(ability.can("read", "WorksCouncil")).toBe(false);
		expect(ability.can("export", "WorksCouncil")).toBe(false);
		expect(ability.can("configure", "WorksCouncil")).toBe(false);
	});
});

// ============================================
// EMPLOYEE ADMIN TESTS
// ============================================

describe("Employee Admin", () => {
	const empAdminPrincipal = createPrincipal({
		orgMembership: {
			organizationId: ORG_1,
			role: "member",
			status: "active",
		},
		employee: {
			id: EMPLOYEE_1,
			organizationId: ORG_1,
			role: "admin",
			teamId: TEAM_1,
		},
	});

	it("can manage all workforce resources in org", () => {
		const ability = defineAbilityFor(empAdminPrincipal);

		expect(ability.can("manage", "Team")).toBe(true);
		expect(ability.can("manage", "Employee")).toBe(true);
		expect(ability.can("manage", "TimeEntry")).toBe(true);
		expect(ability.can("manage", "Shift")).toBe(true);
		expect(ability.can("manage", "LeaveRequest")).toBe(true);
		expect(ability.can("manage", "Approval")).toBe(true);
	});

	it("can manage reports and locations", () => {
		const ability = defineAbilityFor(empAdminPrincipal);

		expect(ability.can("manage", "Report")).toBe(true);
		expect(ability.can("manage", "Location")).toBe(true);
	});

	it("cannot manage payroll officer settings through employee admin role alone", () => {
		const ability = defineAbilityFor(empAdminPrincipal);

		expect(ability.can("manage", "PayrollOfficerSettings")).toBe(false);
	});
});

// ============================================
// EMPLOYEE MANAGER TESTS
// ============================================

describe("Employee Manager", () => {
	const managerPrincipal = createPrincipal({
		orgMembership: {
			organizationId: ORG_1,
			role: "member",
			status: "active",
		},
		employee: {
			id: EMPLOYEE_1,
			organizationId: ORG_1,
			role: "manager",
			teamId: TEAM_1,
		},
		managedEmployeeIds: [EMPLOYEE_2],
	});

	it("can manage own employee data", () => {
		const ability = defineAbilityFor(managerPrincipal);

		// Managers can read/update their own employee record
		expect(ability.can("read", "Employee")).toBe(true);
		expect(ability.can("update", "Employee")).toBe(true);
	});

	it("can read time entries and leave requests", () => {
		const ability = defineAbilityFor(managerPrincipal);

		expect(ability.can("read", "TimeEntry")).toBe(true);
		expect(ability.can("read", "LeaveRequest")).toBe(true);
	});

	it("can approve requests from direct reports", () => {
		const ability = defineAbilityFor(managerPrincipal);

		// The ability is granted for the specific employee ID
		expect(ability.can("approve", "Approval")).toBe(true);
	});

	it("cannot approve requests from non-reports", () => {
		// Create a manager with no managed employees
		const managerNoReports = createPrincipal({
			orgMembership: {
				organizationId: ORG_1,
				role: "member",
				status: "active",
			},
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "manager",
				teamId: TEAM_1,
			},
			managedEmployeeIds: [], // No direct reports
		});
		const ability = defineAbilityFor(managerNoReports);

		// Manager with no direct reports cannot approve
		expect(ability.can("approve", "Approval")).toBe(false);
	});

	it("can reach inbox eligibility without gaining organization-wide approval ability", () => {
		const managerNoReports = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "manager",
				teamId: TEAM_1,
			},
			managedEmployeeIds: [],
		});
		const ability = defineAbilityFor(managerNoReports);

		expect(
			canAccessApprovalInbox(ability, {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "manager",
			}),
		).toBe(true);
		expect(ability.can("approve", "Approval")).toBe(false);
		expect(
			ability.can(
				"approve",
				asAppSubject("Approval", {
					organizationId: ORG_1,
					requestedBy: "emp-unmanaged",
					approverId: EMPLOYEE_1,
					status: "pending",
				}),
			),
		).toBe(false);
	});

	it("can view own team", () => {
		const ability = defineAbilityFor(managerPrincipal);

		expect(ability.can("read", "Team")).toBe(true);
		expect(ability.can("read", "Shift")).toBe(true);
	});
});

// ============================================
// EMPLOYEE (REGULAR) TESTS
// ============================================

describe("Employee (Regular)", () => {
	const employeePrincipal = createPrincipal({
		orgMembership: {
			organizationId: ORG_1,
			role: "member",
			status: "active",
		},
		employee: {
			id: EMPLOYEE_1,
			organizationId: ORG_1,
			role: "employee",
			teamId: TEAM_1,
		},
	});

	it("can access own employee data", () => {
		const ability = defineAbilityFor(employeePrincipal);

		// Regular employees can read/update their own record
		expect(ability.can("read", "Employee")).toBe(true);
		expect(ability.can("update", "Employee")).toBe(true);
	});

	it("can manage own time entries", () => {
		const ability = defineAbilityFor(employeePrincipal);

		expect(ability.can("manage", "TimeEntry")).toBe(true);
		expect(ability.can("create", "TimeEntry")).toBe(true);
	});

	it("can create and read own leave requests", () => {
		const ability = defineAbilityFor(employeePrincipal);

		expect(ability.can("create", "LeaveRequest")).toBe(true);
		expect(ability.can("read", "LeaveRequest")).toBe(true);
	});

	it("can view own team", () => {
		const ability = defineAbilityFor(employeePrincipal);

		expect(ability.can("read", "Team")).toBe(true);
		expect(ability.can("read", "Shift")).toBe(true);
	});

	it("cannot approve anything", () => {
		const ability = defineAbilityFor(employeePrincipal);

		expect(ability.can("approve", "Approval")).toBe(false);
		expect(
			canAccessApprovalInbox(ability, {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
			}),
		).toBe(false);
	});
});

describe("Approval Inbox Coarse Access", () => {
	it.each(["manager", "admin"] as const)(
		"denies an active %s employee when the ability has no approved principal",
		(role) => {
			const ability = createEmptyAbility();

			expect(
				canAccessApprovalInbox(ability, {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role,
				}),
			).toBe(false);
		},
	);

	it("allows a platform manage override for the active employee identity", () => {
		const ability = defineAbilityFor(createPrincipal({ isPlatformAdmin: true }));

		expect(
			canAccessApprovalInbox(ability, {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "manager",
			}),
		).toBe(true);
	});
});

describe("Approval Inbox opening (#1977)", () => {
	const employee = { id: EMPLOYEE_1, organizationId: ORG_1, role: "employee" as const };

	it("opens the inbox to an employee who manages Compliance without approving anything", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				orgMembership: { organizationId: ORG_1, role: "admin", status: "active" },
				employee: { ...employee, teamId: TEAM_1 },
			}),
		);

		expect(canAccessApprovalInbox(ability, employee)).toBe(false);
		expect(canOpenApprovalInbox(ability, employee)).toBe(true);
	});

	it("keeps it closed to a plain employee and follows approver access otherwise", () => {
		const plain = defineAbilityFor(
			createPrincipal({
				orgMembership: { organizationId: ORG_1, role: "member", status: "active" },
				employee: { ...employee, teamId: TEAM_1 },
			}),
		);
		expect(canOpenApprovalInbox(plain, employee)).toBe(false);

		const manager = { ...employee, role: "manager" as const };
		const managerAbility = defineAbilityFor(
			createPrincipal({ employee: { ...manager, teamId: TEAM_1 }, managedEmployeeIds: [] }),
		);
		expect(canOpenApprovalInbox(managerAbility, manager)).toBe(true);
	});

	it("needs the employee principal even with manage Compliance", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				orgMembership: { organizationId: ORG_1, role: "admin", status: "active" },
				employee: { ...employee, teamId: TEAM_1 },
			}),
		);
		// The same employee id in another organization is not this principal.
		const foreign = { ...employee, organizationId: ORG_2 };

		expect(ability.can("manage", "Compliance")).toBe(true);
		expect(canOpenApprovalInbox(ability, employee)).toBe(true);
		expect(canOpenApprovalInbox(ability, foreign)).toBe(false);
	});

	it("says an org admin manages Compliance and a plain employee does not", () => {
		const admin = defineAbilityFor(
			createPrincipal({
				orgMembership: { organizationId: ORG_1, role: "admin", status: "active" },
				employee: { ...employee, teamId: TEAM_1 },
			}),
		);
		const plain = defineAbilityFor(
			createPrincipal({
				orgMembership: { organizationId: ORG_1, role: "member", status: "active" },
				employee: { ...employee, teamId: TEAM_1 },
			}),
		);

		expect(canManageCompliance(admin)).toBe(true);
		expect(canManageCompliance(plain)).toBe(false);
	});
});

// ============================================
// PERMISSION FLAGS TESTS
// ============================================

describe("Permission Flags", () => {
	it("org-wide canCreateTeams grants create team ability", () => {
		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: null,
			},
			permissions: {
				orgWide: { canCreateTeams: true },
				byTeamId: new Map(),
			},
		});
		const ability = defineAbilityFor(principal);

		expect(ability.can("create", "Team")).toBe(true);
	});

	it("org-wide canManageTeamMembers grants update team ability", () => {
		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: null,
			},
			permissions: {
				orgWide: { canManageTeamMembers: true },
				byTeamId: new Map(),
			},
		});
		const ability = defineAbilityFor(principal);

		expect(ability.can("update", "Team")).toBe(true);
		expect(ability.can("invite", "Team")).toBe(true);
	});

	it("org-wide canApproveTeamRequests grants approval ability", () => {
		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: null,
			},
			permissions: {
				orgWide: { canApproveTeamRequests: true },
				byTeamId: new Map(),
			},
		});
		const ability = defineAbilityFor(principal);

		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("reject", "Approval")).toBe(true);
	});

	it("team-specific permissions are scoped to that team", () => {
		const teamPerms = new Map();
		teamPerms.set(TEAM_1, { canManageTeamMembers: true });

		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: null,
			},
			permissions: {
				orgWide: null,
				byTeamId: teamPerms,
			},
		});
		const ability = defineAbilityFor(principal);

		// Can update team (the ability is granted for that team)
		expect(ability.can("update", "Team")).toBe(true);
		expect(ability.can("invite", "Team")).toBe(true);
	});
});

// ============================================
// TENANT ISOLATION TESTS
// ============================================

describe("Tenant Isolation", () => {
	it("employee admin can manage workforce resources in their org", () => {
		const principal = createPrincipal({
			activeOrganizationId: ORG_1,
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "admin",
				teamId: null,
			},
		});
		const ability = defineAbilityFor(principal);

		// Admin can manage all workforce resources
		expect(ability.can("manage", "Team")).toBe(true);
		expect(ability.can("manage", "Employee")).toBe(true);
		expect(ability.can("manage", "Approval")).toBe(true);
	});

	it("manager with direct reports can approve", () => {
		const principal = createPrincipal({
			activeOrganizationId: ORG_1,
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "manager",
				teamId: null,
			},
			managedEmployeeIds: [EMPLOYEE_2],
		});
		const ability = defineAbilityFor(principal);

		// Manager can approve (has direct reports)
		expect(ability.can("approve", "Approval")).toBe(true);
	});

	it("user in different org has different abilities", () => {
		// User in ORG_2 as owner
		const principalOrg2 = createPrincipal({
			activeOrganizationId: ORG_2,
			orgMembership: {
				organizationId: ORG_2,
				role: "owner",
				status: "active",
			},
		});
		const ability = defineAbilityFor(principalOrg2);

		// Owner can manage their org
		expect(ability.can("manage", "OrgBilling")).toBe(true);
		expect(ability.can("manage", "OrgSettings")).toBe(true);
	});

	it("unauthenticated user has no abilities", () => {
		const ability = createEmptyAbility();

		expect(ability.can("read", "Organization")).toBe(false);
		expect(ability.can("read", "Employee")).toBe(false);
		expect(ability.can("manage", "all")).toBe(false);
	});

	it("user without active org has no org-level abilities", () => {
		const principal = createPrincipal({
			activeOrganizationId: null,
			orgMembership: null,
			employee: null,
		});
		const ability = defineAbilityFor(principal);

		// Without active org, no abilities for org resources
		expect(ability.can("manage", "Team")).toBe(false);
		expect(ability.can("manage", "OrgSettings")).toBe(false);
	});
});

// ============================================
// CUSTOM ROLE TESTS
// ============================================

describe("Custom Roles", () => {
	it("employee with custom role gets additional permissions", () => {
		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: TEAM_1,
			},
			customRoles: [
				{
					roleId: "role-1",
					roleName: "Team Lead",
					baseTier: "employee",
					permissions: [
						{ action: "approve", subject: "Approval" },
						{ action: "manage", subject: "Report" },
					],
				},
			],
		});
		const ability = defineAbilityFor(principal);

		// Custom role permissions granted
		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("manage", "Report")).toBe(true);

		// Base employee permissions still work
		expect(ability.can("read", "Employee")).toBe(true);
		expect(ability.can("manage", "TimeEntry")).toBe(true);

		// Permissions not granted remain denied
		expect(ability.can("manage", "OrgSettings")).toBe(false);
	});

	it("multiple custom roles merge additively", () => {
		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: TEAM_1,
			},
			customRoles: [
				{
					roleId: "role-1",
					roleName: "Approver",
					baseTier: "employee",
					permissions: [
						{ action: "approve", subject: "Approval" },
						{ action: "reject", subject: "Approval" },
					],
				},
				{
					roleId: "role-2",
					roleName: "Reporter",
					baseTier: "employee",
					permissions: [
						{ action: "read", subject: "Report" },
						{ action: "generate", subject: "Report" },
					],
				},
			],
		});
		const ability = defineAbilityFor(principal);

		// Both roles' permissions are granted
		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("reject", "Approval")).toBe(true);
		expect(ability.can("read", "Report")).toBe(true);
		expect(ability.can("generate", "Report")).toBe(true);
	});

	it("base tier inheritance still works alongside custom roles", () => {
		const principal = createPrincipal({
			orgMembership: {
				organizationId: ORG_1,
				role: "member",
				status: "active",
			},
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "manager",
				teamId: TEAM_1,
			},
			managedEmployeeIds: [EMPLOYEE_2],
			customRoles: [
				{
					roleId: "role-1",
					roleName: "Export Manager",
					baseTier: "manager",
					permissions: [{ action: "manage", subject: "Export" }],
				},
			],
		});
		const ability = defineAbilityFor(principal);

		// Manager base tier
		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("read", "Report")).toBe(true);
		expect(ability.can("read", "Team")).toBe(true);

		// Custom role addition
		expect(ability.can("manage", "Export")).toBe(true);
	});

	it("empty customRoles array does not change behavior", () => {
		const principal = createPrincipal({
			employee: {
				id: EMPLOYEE_1,
				organizationId: ORG_1,
				role: "employee",
				teamId: TEAM_1,
			},
			customRoles: [],
		});
		const ability = defineAbilityFor(principal);

		// Standard employee permissions
		expect(ability.can("read", "Employee")).toBe(true);
		expect(ability.can("manage", "TimeEntry")).toBe(true);
		expect(ability.can("create", "LeaveRequest")).toBe(true);

		// No extra permissions
		expect(ability.can("approve", "Approval")).toBe(false);
		expect(ability.can("manage", "Report")).toBe(false);
	});
});

describe("Object Subject Conditions", () => {
	const selfEmployee = {
		id: EMPLOYEE_1,
		employeeId: EMPLOYEE_1,
		organizationId: ORG_1,
		teamId: TEAM_1,
	};

	const managedEmployee = {
		id: EMPLOYEE_2,
		employeeId: EMPLOYEE_2,
		organizationId: ORG_1,
		teamId: TEAM_1,
	};

	const otherOrgEmployee = {
		id: "emp-other-org",
		employeeId: "emp-other-org",
		organizationId: ORG_2,
		teamId: TEAM_1,
	};

	const unmanagedEmployee = {
		id: "emp-unmanaged",
		employeeId: "emp-unmanaged",
		organizationId: ORG_1,
		teamId: TEAM_1,
	};

	const selfTimeEntry = {
		employeeId: EMPLOYEE_1,
		organizationId: ORG_1,
		teamId: TEAM_1,
	};

	const managedTimeEntry = {
		employeeId: EMPLOYEE_2,
		organizationId: ORG_1,
		teamId: TEAM_1,
	};

	const otherOrgTimeEntry = {
		employeeId: EMPLOYEE_1,
		organizationId: ORG_2,
		teamId: TEAM_1,
	};

	const unmanagedTimeEntry = {
		employeeId: "emp-unmanaged",
		organizationId: ORG_1,
		teamId: TEAM_1,
	};

	const selfAbsence = {
		employeeId: EMPLOYEE_1,
		organizationId: ORG_1,
		teamId: TEAM_1,
		status: "pending" as const,
	};

	const managedAbsence = {
		employeeId: EMPLOYEE_2,
		organizationId: ORG_1,
		teamId: TEAM_1,
		status: "pending" as const,
	};

	const otherOrgAbsence = {
		employeeId: EMPLOYEE_2,
		organizationId: ORG_2,
		teamId: TEAM_1,
		status: "pending" as const,
	};

	const unmanagedAbsence = {
		employeeId: "emp-unmanaged",
		organizationId: ORG_1,
		teamId: TEAM_1,
		status: "pending" as const,
	};

	const managedApproval = {
		organizationId: ORG_1,
		requestedBy: EMPLOYEE_2,
		approverId: EMPLOYEE_1,
		status: "pending" as const,
	};

	const otherOrgApproval = {
		organizationId: ORG_2,
		requestedBy: EMPLOYEE_2,
		approverId: EMPLOYEE_1,
		status: "pending" as const,
	};

	const unmanagedApproval = {
		organizationId: ORG_1,
		requestedBy: "emp-unmanaged",
		approverId: EMPLOYEE_1,
		status: "pending" as const,
	};

	it("allows employees to read and update their own employee record only in their organization", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "employee",
					teamId: TEAM_1,
				},
			}),
		);

		expect(ability.can("read", asAppSubject("Employee", selfEmployee))).toBe(true);
		expect(ability.can("update", asAppSubject("Employee", selfEmployee))).toBe(true);
		expect(ability.can("read", asAppSubject("Employee", managedEmployee))).toBe(false);
		expect(ability.can("read", asAppSubject("Employee", otherOrgEmployee))).toBe(false);
	});

	it("allows managers to read managed employees in their organization", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(ability.can("read", asAppSubject("Employee", selfEmployee))).toBe(true);
		expect(ability.can("read", asAppSubject("Employee", managedEmployee))).toBe(true);
		expect(ability.can("read", asAppSubject("Employee", otherOrgEmployee))).toBe(false);
	});

	it("allows workforce admins to manage workforce records in their organization only", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "admin",
					teamId: TEAM_1,
				},
			}),
		);

		expect(ability.can("manage", asAppSubject("Employee", selfEmployee))).toBe(true);
		expect(ability.can("manage", asAppSubject("Employee", managedEmployee))).toBe(true);
		expect(ability.can("manage", asAppSubject("Employee", otherOrgEmployee))).toBe(false);
	});

	it("allows employees to manage their own time entries in their organization only", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "employee",
					teamId: TEAM_1,
				},
			}),
		);

		expect(ability.can("manage", "TimeEntry")).toBe(true);
		expect(ability.can("read", asAppSubject("TimeEntry", selfTimeEntry))).toBe(true);
		expect(ability.can("update", asAppSubject("TimeEntry", selfTimeEntry))).toBe(true);
		expect(ability.can("read", asAppSubject("TimeEntry", managedTimeEntry))).toBe(false);
		expect(ability.can("update", asAppSubject("TimeEntry", otherOrgTimeEntry))).toBe(false);
	});

	it("allows managers to read time entries for themselves and direct reports in their organization only", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(ability.can("manage", "TimeEntry")).toBe(true);
		expect(ability.can("read", asAppSubject("TimeEntry", selfTimeEntry))).toBe(true);
		expect(ability.can("read", asAppSubject("TimeEntry", managedTimeEntry))).toBe(true);
		expect(ability.can("read", asAppSubject("TimeEntry", otherOrgTimeEntry))).toBe(false);
	});

	it("allows managers to manage direct-report time entries", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(ability.can("manage", asAppSubject("TimeEntry", managedTimeEntry))).toBe(true);
	});

	it("prevents managers from managing unassigned employee time entries", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(ability.can("manage", asAppSubject("TimeEntry", unmanagedTimeEntry))).toBe(false);
	});

	it("allows managers to approve direct-report absences in their organization only", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(ability.can("manage", "Absence")).toBe(true);
		expect(ability.can("read", asAppSubject("Absence", selfAbsence))).toBe(true);
		expect(ability.can("approve", asAppSubject("Absence", managedAbsence))).toBe(true);
		expect(ability.can("approve", asAppSubject("Absence", selfAbsence))).toBe(false);
		expect(ability.can("approve", asAppSubject("Absence", otherOrgAbsence))).toBe(false);
	});

	it("allows managers to approve direct-report approvals in their organization only", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("approve", asAppSubject("Approval", managedApproval))).toBe(true);
		expect(ability.can("approve", asAppSubject("Approval", unmanagedApproval))).toBe(false);
		expect(ability.can("approve", asAppSubject("Approval", otherOrgApproval))).toBe(false);
	});

	it("keeps permission-flag approval grants scoped for approval object subjects", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
				permissions: {
					orgWide: { canApproveTeamRequests: true },
					byTeamId: new Map(),
				},
			}),
		);

		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("approve", asAppSubject("Approval", managedApproval))).toBe(true);
		expect(ability.can("approve", asAppSubject("Approval", unmanagedApproval))).toBe(false);
		expect(ability.can("approve", asAppSubject("Approval", otherOrgApproval))).toBe(false);
	});

	it("keeps custom-role approval grants scoped for approval object subjects", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "employee",
					teamId: TEAM_1,
				},
				customRoles: [
					{
						roleId: "role-approval-reader",
						roleName: "Approval Reader",
						baseTier: "employee",
						permissions: [
							{ action: "read", subject: "Approval" },
							{ action: "approve", subject: "Approval" },
						],
					},
				],
			}),
		);

		expect(ability.can("read", "Approval")).toBe(true);
		expect(ability.can("approve", "Approval")).toBe(true);
		expect(ability.can("read", asAppSubject("Approval", unmanagedApproval))).toBe(false);
		expect(ability.can("approve", asAppSubject("Approval", unmanagedApproval))).toBe(false);
		expect(ability.can("read", asAppSubject("Approval", otherOrgApproval))).toBe(false);
		expect(ability.can("approve", asAppSubject("Approval", otherOrgApproval))).toBe(false);
	});

	it("keeps custom-role employee grants scoped for employee object subjects", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "employee",
					teamId: TEAM_1,
				},
				customRoles: [
					{
						roleId: "role-employee-reader",
						roleName: "Employee Reader",
						baseTier: "employee",
						permissions: [{ action: "read", subject: "Employee" }],
					},
				],
			}),
		);

		expect(ability.can("read", "Employee")).toBe(true);
		expect(ability.can("read", asAppSubject("Employee", selfEmployee))).toBe(true);
		expect(ability.can("read", asAppSubject("Employee", unmanagedEmployee))).toBe(false);
		expect(ability.can("read", asAppSubject("Employee", otherOrgEmployee))).toBe(false);
	});

	it("denies direct manage checks for unmanaged or cross-org employee time entries", () => {
		const employeeAbility = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "employee",
					teamId: TEAM_1,
				},
			}),
		);
		const managerAbility = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(employeeAbility.can("manage", "TimeEntry")).toBe(true);
		expect(employeeAbility.can("manage", asAppSubject("TimeEntry", selfTimeEntry))).toBe(true);
		expect(employeeAbility.can("manage", asAppSubject("TimeEntry", unmanagedTimeEntry))).toBe(
			false,
		);
		expect(employeeAbility.can("manage", asAppSubject("TimeEntry", otherOrgTimeEntry))).toBe(false);
		expect(managerAbility.can("manage", "TimeEntry")).toBe(true);
		expect(managerAbility.can("manage", asAppSubject("TimeEntry", managedTimeEntry))).toBe(true);
		expect(managerAbility.can("manage", asAppSubject("TimeEntry", unmanagedTimeEntry))).toBe(false);
		expect(managerAbility.can("manage", asAppSubject("TimeEntry", otherOrgTimeEntry))).toBe(false);
	});

	it("denies direct manage checks for unmanaged or cross-org employee absences", () => {
		const employeeAbility = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "employee",
					teamId: TEAM_1,
				},
			}),
		);
		const managerAbility = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "manager",
					teamId: TEAM_1,
				},
				managedEmployeeIds: [EMPLOYEE_2],
			}),
		);

		expect(employeeAbility.can("manage", "Absence")).toBe(false);
		expect(employeeAbility.can("read", asAppSubject("Absence", selfAbsence))).toBe(true);
		expect(employeeAbility.can("manage", asAppSubject("Absence", selfAbsence))).toBe(false);
		expect(employeeAbility.can("manage", asAppSubject("Absence", unmanagedAbsence))).toBe(false);
		expect(employeeAbility.can("manage", asAppSubject("Absence", otherOrgAbsence))).toBe(false);
		expect(managerAbility.can("manage", "Absence")).toBe(true);
		expect(managerAbility.can("manage", asAppSubject("Absence", managedAbsence))).toBe(false);
		expect(managerAbility.can("manage", asAppSubject("Absence", unmanagedAbsence))).toBe(false);
		expect(managerAbility.can("manage", asAppSubject("Absence", otherOrgAbsence))).toBe(false);
	});

	it("allows workforce admins to manage time entries, absences, and approvals in their organization only", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				employee: {
					id: EMPLOYEE_1,
					organizationId: ORG_1,
					role: "admin",
					teamId: TEAM_1,
				},
			}),
		);

		expect(ability.can("manage", "TimeEntry")).toBe(true);
		expect(ability.can("manage", "Absence")).toBe(true);
		expect(ability.can("manage", "Approval")).toBe(true);
		expect(ability.can("manage", asAppSubject("TimeEntry", managedTimeEntry))).toBe(true);
		expect(ability.can("manage", asAppSubject("Absence", managedAbsence))).toBe(true);
		expect(ability.can("manage", asAppSubject("Approval", managedApproval))).toBe(true);
		expect(ability.can("manage", asAppSubject("TimeEntry", otherOrgTimeEntry))).toBe(false);
		expect(ability.can("manage", asAppSubject("Absence", otherOrgAbsence))).toBe(false);
		expect(ability.can("manage", asAppSubject("Approval", otherOrgApproval))).toBe(false);
	});
});

describe("On-behalf time entry creation", () => {
	const colleagueEntry = { employeeId: EMPLOYEE_2, organizationId: ORG_1, teamId: TEAM_1 };
	const foreignEntry = { employeeId: "emp-foreign", organizationId: ORG_2, teamId: TEAM_1 };

	function principalWith(
		employeeRole: "admin" | "manager" | "employee",
		orgRole: "owner" | "admin" | "member",
		managedEmployeeIds: string[] = [],
	) {
		return createPrincipal({
			orgMembership: { organizationId: ORG_1, role: orgRole, status: "active" },
			employee: { id: EMPLOYEE_1, organizationId: ORG_1, role: employeeRole, teamId: TEAM_1 },
			managedEmployeeIds,
		});
	}

	it.each(["owner", "admin"] as const)(
		"lets an organization %s with an ordinary employee role create for colleagues in the organization only",
		(orgRole) => {
			const ability = defineAbilityFor(principalWith("employee", orgRole));

			expect(ability.can("create", asAppSubject("TimeEntry", colleagueEntry))).toBe(true);
			expect(ability.can("create", asAppSubject("TimeEntry", foreignEntry))).toBe(false);
			// Creation only: reading or changing colleagues' entries stays role-governed.
			expect(ability.can("read", asAppSubject("TimeEntry", colleagueEntry))).toBe(false);
			expect(ability.can("update", asAppSubject("TimeEntry", colleagueEntry))).toBe(false);
		},
	);

	it("lets an organization owner who is also a manager create beyond direct reports in the organization", () => {
		const ability = defineAbilityFor(principalWith("manager", "owner"));

		expect(ability.can("create", asAppSubject("TimeEntry", colleagueEntry))).toBe(true);
		expect(ability.can("create", asAppSubject("TimeEntry", foreignEntry))).toBe(false);
	});

	it("limits managers to authorized direct reports", () => {
		const withReport = defineAbilityFor(principalWith("manager", "member", [EMPLOYEE_2]));
		const withoutReport = defineAbilityFor(principalWith("manager", "member"));

		expect(withReport.can("create", asAppSubject("TimeEntry", colleagueEntry))).toBe(true);
		expect(withoutReport.can("create", asAppSubject("TimeEntry", colleagueEntry))).toBe(false);
	});

	it("does not let ordinary members create for colleagues, even with read-only custom grants", () => {
		const ability = defineAbilityFor({
			...principalWith("employee", "member"),
			customRoles: [
				{
					roleId: "role-1",
					roleName: "Viewer",
					baseTier: "employee",
					permissions: [
						{ action: "read", subject: "Employee" },
						{ action: "read", subject: "TimeEntry" },
					],
				},
			],
		});

		expect(ability.can("create", asAppSubject("TimeEntry", colleagueEntry))).toBe(false);
	});
});

// ============================================
// SEVERE DISABILITY STATUS (#2138)
// ============================================

describe("Severe disability status (#2138)", () => {
	const membership = (role: "owner" | "admin" | "member") => ({
		organizationId: ORG_1,
		role,
		status: "approved",
	});
	const employeeWith = (role: "admin" | "manager" | "employee") => ({
		id: EMPLOYEE_1,
		organizationId: ORG_1,
		role,
		teamId: null,
	});

	it("is granted to organization owners and admins", () => {
		for (const role of ["owner", "admin"] as const) {
			const ability = defineAbilityFor(createPrincipal({ orgMembership: membership(role) }));
			expect(ability.can("manage", "SevereDisabilityStatus"), role).toBe(true);
		}
	});

	it("is not granted to managers, workforce admins or employees by their role", () => {
		for (const role of ["admin", "manager", "employee"] as const) {
			const ability = defineAbilityFor(
				createPrincipal({
					orgMembership: membership("member"),
					employee: employeeWith(role),
					managedEmployeeIds: [EMPLOYEE_2],
				}),
			);
			expect(ability.can("manage", "SevereDisabilityStatus"), role).toBe(false);
			expect(ability.can("read", "SevereDisabilityStatus"), role).toBe(false);
		}
	});

	it("is granted through a custom role", () => {
		const ability = defineAbilityFor(
			createPrincipal({
				orgMembership: membership("member"),
				employee: employeeWith("manager"),
				customRoles: [
					{
						roleId: "role-hr",
						roleName: "HR",
						baseTier: "manager",
						permissions: [{ action: "manage", subject: "SevereDisabilityStatus" }],
					},
				],
			}),
		);
		expect(ability.can("manage", "SevereDisabilityStatus")).toBe(true);
	});
});
