import {
	meetsSettingsAccess,
	type SettingsAccess,
} from "@/lib/organization-action/settings-access-level";
import {
	DEFAULT_SETTINGS_CAPABILITIES,
	resolveSettingsCapabilitiesInput,
	type SettingsCapabilities,
	type SettingsCapabilityKey,
} from "@/lib/settings/capabilities";

export type { SettingsCapabilities, SettingsCapabilityKey };
export { DEFAULT_SETTINGS_CAPABILITIES };

export type SettingsGroup =
	| "account"
	| "organization"
	| "time-tracking"
	| "scheduling"
	| "policies"
	| "projects"
	| "payroll"
	| "integrations-channels"
	| "compliance"
	| "data";

export type FeatureFlag =
	| "shiftsEnabled"
	| "projectsEnabled"
	| "surchargesEnabled"
	| "demoDataEnabled"
	| "worksCouncilEnabled"
	| "billableTimeEnabled"
	| "personnelFilesEnabled"
	| "equipmentEnabled";

export type FeatureFlagState = Partial<Record<FeatureFlag, boolean>>;

/**
 * Where each organization feature is switched on: its switch in the Features
 * card of the Organization settings page (the switch ids are the anchors).
 */
export const FEATURE_SWITCH_HREFS: Record<FeatureFlag, string> = {
	shiftsEnabled: "/settings/organization#shifts-toggle",
	projectsEnabled: "/settings/organization#projects-toggle",
	surchargesEnabled: "/settings/organization#surcharges-toggle",
	demoDataEnabled: "/settings/organization#demo-data-toggle",
	worksCouncilEnabled: "/settings/organization#works-council-toggle",
	billableTimeEnabled: "/settings/organization#billable-time-toggle",
	personnelFilesEnabled: "/settings/organization#personnel-files-toggle",
	equipmentEnabled: "/settings/organization#equipment-toggle",
};

/**
 * Whether the viewer reaches the Organization settings page, where features are
 * switched (an org-admin route). That page still decides which switches the
 * viewer may change; this only chooses between a link and "ask an admin".
 */
export function canReachFeatureSwitches(settingsAccess: SettingsAccess | null): boolean {
	return meetsSettingsAccess(settingsAccess, "orgAdmin");
}

export interface ResolveSettingsVisibilityInput {
	settingsAccess: SettingsAccess | null;
	billingEnabled?: boolean;
	featureFlags?: FeatureFlagState;
	/** Server-computed non-tier visibility capabilities (ADR 0003). */
	settingsCapabilities?: Partial<SettingsCapabilities>;
}

export type SettingsIconName =
	| "lock"
	| "user-circle"
	| "shield"
	| "shield-check"
	| "bell"
	| "droplet"
	| "building"
	| "users"
	| "users-group"
	| "map-pin"
	| "calendar-event"
	| "calendar-clock"
	| "beach"
	| "clock"
	| "clock-edit"
	| "git-branch"
	| "gavel"
	| "percentage"
	| "address-book"
	| "briefcase"
	| "world"
	| "history"
	| "chart-bar"
	| "database-export"
	| "test-pipe"
	| "user-dollar"
	| "mail"
	| "tag"
	| "server"
	| "key"
	| "webhook"
	| "calendar-sync"
	| "target"
	| "certificate"
	| "credit-card"
	| "file-text"
	| "brand-discord"
	| "brand-slack"
	| "brand-teams"
	| "brand-telegram"
	| "database-import"
	| "receipt"
	| "device-tablet"
	| "forms"
	| "share"
	| "car"
	| "messages";

export interface SettingsEntry {
	id: string;
	titleKey: string;
	titleDefault: string;
	descriptionKey: string;
	descriptionDefault: string;
	href: string;
	icon: SettingsIconName;
	/**
	 * Minimum Settings access required (ADR 0003).
	 * `null` marks account-only entries accessible to any signed-in user regardless
	 * of organization membership or former-employee status.
	 */
	minimumAccess: SettingsAccess | null;
	group: SettingsGroup;
	/** Feature flag that must be enabled for this setting to be accessible */
	requiredFeature?: FeatureFlag;
	/** If true, only show when BILLING_ENABLED=true (checked at runtime) */
	requiresBilling?: boolean;
	/**
	 * If set, also show below `minimumAccess` (when `settingsAccess !== null`)
	 * if this server-computed capability is true (ADR 0003).
	 */
	grantedByCapability?: SettingsCapabilityKey;
	/**
	 * If set, require this server-computed capability to be true in addition to
	 * `minimumAccess` (for example, Driving licence control).
	 */
	requiresCapability?: SettingsCapabilityKey;
	/**
	 * If set, keep the entry visible and enabled when `requiredFeature` is off
	 * as long as this server-computed capability is true (for example, Report Share Links).
	 */
	visibleWhenFeatureDisabledByCapability?: SettingsCapabilityKey;
}

export interface SettingsGroupConfig {
	id: SettingsGroup;
	labelKey: string;
	labelDefault: string;
}

export const SETTINGS_GROUPS: SettingsGroupConfig[] = [
	{
		id: "account",
		labelKey: "settings.group.account",
		labelDefault: "Account",
	},
	{
		id: "organization",
		labelKey: "settings.group.organization",
		labelDefault: "Organization",
	},
	{
		id: "policies",
		labelKey: "settings.changePolicies.tab.policies",
		labelDefault: "Policies",
	},
	{
		id: "time-tracking",
		labelKey: "nav.time-tracking",
		labelDefault: "Time Tracking",
	},
	{
		id: "scheduling",
		labelKey: "nav.scheduling",
		labelDefault: "Scheduling",
	},
	{
		id: "projects",
		labelKey: "settings.projects.title",
		labelDefault: "Projects",
	},
	{
		id: "payroll",
		labelKey: "nav.payroll",
		labelDefault: "Payroll",
	},
	{
		id: "integrations-channels",
		labelKey: "settings.group.integrationsChannels",
		labelDefault: "Integrations & Channels",
	},
	{
		id: "compliance",
		labelKey: "nav.compliance",
		labelDefault: "Compliance",
	},
	{
		id: "data",
		labelKey: "settings.group.data",
		labelDefault: "Data",
	},
];

export const SETTINGS_ENTRIES: SettingsEntry[] = [
	{
		id: "profile",
		titleKey: "settings.profile.title",
		titleDefault: "Profile",
		descriptionKey: "settings.profile.description",
		descriptionDefault: "Manage your personal information and profile picture",
		href: "/settings/profile",
		icon: "user-circle",
		minimumAccess: null,
		group: "account",
	},
	{
		id: "security",
		titleKey: "settings.security.title",
		titleDefault: "Security",
		descriptionKey: "settings.security.description",
		descriptionDefault: "Manage your password and active sessions",
		href: "/settings/security",
		icon: "shield",
		minimumAccess: null,
		group: "account",
	},
	{
		id: "notifications",
		titleKey: "settings.notifications.title",
		titleDefault: "Notifications",
		descriptionKey: "settings.notifications.description",
		descriptionDefault: "Configure how you receive notifications",
		href: "/settings/notifications",
		icon: "bell",
		minimumAccess: null,
		group: "account",
	},
	{
		id: "wellness",
		titleKey: "settings.wellness.title",
		titleDefault: "Wellness",
		descriptionKey: "settings.wellness.description",
		descriptionDefault: "Configure water reminders and hydration tracking",
		href: "/settings/wellness",
		icon: "droplet",
		minimumAccess: null,
		group: "account",
	},
	{
		id: "position-stamps",
		titleKey: "settings.positionStamps.title",
		titleDefault: "Position stamps",
		descriptionKey: "settings.positionStamps.description",
		descriptionDefault:
			"Whether your position is recorded with your clock events, and your consent",
		href: "/settings/position-stamps",
		icon: "map-pin",
		minimumAccess: "member",
		group: "account",
	},
	{
		id: "calendar-connections",
		titleKey: "settings.calendarConnections.title",
		titleDefault: "Calendar connections",
		descriptionKey: "settings.calendarConnections.description",
		descriptionDefault: "Show your absences in your own calendar",
		href: "/settings/calendar-connections",
		icon: "calendar-sync",
		minimumAccess: "member",
		group: "account",
	},
	{
		id: "my-data",
		titleKey: "settings.myData.title",
		titleDefault: "My data",
		descriptionKey: "settings.myData.description",
		descriptionDefault: "Download a copy of the personal data this organization keeps about you",
		href: "/settings/my-data",
		icon: "database-export",
		minimumAccess: "member",
		group: "account",
	},
	{
		id: "organizations",
		titleKey: "settings.organizations.title",
		titleDefault: "Organization",
		descriptionKey: "settings.organizations.description",
		descriptionDefault: "Manage organization details and configuration",
		href: "/settings/organization",
		icon: "building",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "employees",
		titleKey: "settings.employees.title",
		titleDefault: "Employees",
		descriptionKey: "settings.employees.description",
		descriptionDefault: "Manage employees, members, and invites",
		href: "/settings/employees",
		icon: "users",
		minimumAccess: "scopedManager",
		group: "organization",
	},
	{
		id: "teams",
		titleKey: "settings.teams.title",
		titleDefault: "Teams",
		descriptionKey: "settings.teams.description",
		descriptionDefault: "Organize employees into teams and manage team assignments",
		href: "/settings/teams",
		icon: "users-group",
		minimumAccess: "scopedManager",
		group: "organization",
	},
	{
		id: "roles",
		titleKey: "settings.roles.title",
		titleDefault: "Custom Roles",
		descriptionKey: "settings.roles.description",
		descriptionDefault: "Create custom permission roles for your organization",
		href: "/settings/roles",
		icon: "shield-check",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "identity-access",
		titleKey: "settings.navigation.identityAccess.title",
		titleDefault: "Identity & Access",
		descriptionKey: "settings.navigation.identityAccess.description",
		descriptionDefault: "Configure SSO, social login, provisioning and organization access",
		href: "/settings/enterprise/identity-setup",
		icon: "key",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "custom-domains",
		titleKey: "settings.customDomains.title",
		titleDefault: "Domain & Branding",
		descriptionKey: "settings.navigation.domainBranding.description",
		descriptionDefault: "Configure your organization’s custom domain and branding",
		href: "/settings/enterprise/domains",
		icon: "world",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "locations",
		titleKey: "settings.locations.title",
		titleDefault: "Locations",
		descriptionKey: "settings.locations.description",
		descriptionDefault: "Manage organization locations and subareas",
		href: "/settings/locations",
		icon: "map-pin",
		minimumAccess: "scopedManager",
		group: "organization",
	},
	{
		id: "driving-licence",
		titleKey: "drivingLicence.title",
		titleDefault: "Driving licence control",
		descriptionKey: "drivingLicence.settingsSummary",
		descriptionDefault: "Set the check policy, intended drivers, verifiers and evidence retention",
		href: "/settings/driving-licence",
		icon: "shield-check",
		minimumAccess: "orgAdmin",
		group: "compliance",
		requiresCapability: "canManageDrivingLicence",
	},
	{
		id: "vehicles",
		titleKey: "settings.vehicles.title",
		titleDefault: "Vehicles",
		descriptionKey: "settings.vehicles.description",
		descriptionDefault: "Vehicles your employees drive for work, and their assigned drivers",
		href: "/settings/vehicles",
		icon: "car",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "equipment",
		titleKey: "settings.equipment.title",
		titleDefault: "Equipment",
		descriptionKey: "settings.equipment.description",
		descriptionDefault: "Configure equipment types, item identities and record retention.",
		href: "/settings/equipment",
		icon: "briefcase",
		minimumAccess: "orgAdmin",
		group: "organization",
		requiredFeature: "equipmentEnabled",
	},
	{
		id: "personnel-files",
		titleKey: "settings.personnelFiles.settings.title",
		titleDefault: "Personnel Files",
		descriptionKey: "settings.navigation.personnel-files.description",
		descriptionDefault: "Manage personnel file access, expiry reminders and document retention",
		href: "/settings/personnel-files",
		icon: "file-text",
		minimumAccess: "orgAdmin",
		group: "organization",
		requiredFeature: "personnelFilesEnabled",
	},
	{
		id: "custom-fields",
		titleKey: "settings.customFields.title",
		titleDefault: "Custom fields",
		descriptionKey: "settings.customFields.description",
		descriptionDefault: "Your own fields on employees, projects and customers",
		href: "/settings/custom-fields",
		icon: "forms",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "implementation-checklist",
		titleKey: "settings.implementationChecklist.title",
		titleDefault: "Implementation Checklist",
		descriptionKey: "settings.implementationChecklist.entryDescription",
		descriptionDefault:
			"Check go-live readiness and track setup across policies, payroll, integrations, and employee import",
		href: "/settings/implementation-checklist",
		icon: "target",
		minimumAccess: "orgAdmin",
		group: "organization",
	},
	{
		id: "billing",
		titleKey: "settings.billing.title",
		titleDefault: "Billing & Subscription",
		descriptionKey: "settings.billing.description",
		descriptionDefault: "Manage your subscription, payment methods, and invoices",
		href: "/settings/billing",
		icon: "credit-card",
		minimumAccess: "orgAdmin",
		group: "organization",
		requiresBilling: true,
	},
	{
		id: "contracts",
		titleKey: "settings.contracts.title",
		titleDefault: "Contracts",
		descriptionKey: "settings.contracts.description",
		descriptionDefault:
			"Manage default contracts, templates, work policy versions, bulk updates, and review queues",
		href: "/settings/contracts",
		icon: "file-text",
		minimumAccess: "orgAdmin",
		group: "policies",
	},
	{
		id: "work-policies",
		titleKey: "settings.workPolicies.title",
		titleDefault: "Work Policies",
		descriptionKey: "settings.workPolicies.description",
		descriptionDefault: "Configure work schedules, time limits, and break requirements",
		href: "/settings/work-policies",
		icon: "gavel",
		minimumAccess: "scopedManager",
		group: "policies",
	},
	{
		id: "absences",
		titleKey: "nav.absences",
		titleDefault: "Absences",
		descriptionKey: "settings.holidays.description",
		descriptionDefault: "Configure organization holidays and time off",
		href: "/settings/vacation",
		icon: "calendar-event",
		minimumAccess: "scopedManager",
		group: "policies",
	},
	{
		id: "employee-allowances",
		titleKey: "settings.vacation.employees.title",
		titleDefault: "Employee Allowances",
		descriptionKey: "settings.vacation.employees.description",
		descriptionDefault: "Configure custom vacation allowances for individual employees",
		href: "/settings/vacation/employees",
		icon: "beach",
		minimumAccess: "orgAdmin",
		group: "policies",
	},
	{
		// For a holder of the severe disability permission who is no org admin (#2160); org admins
		// reach the card through Employee Allowances, so the capability is never true for them.
		id: "severe-disability",
		titleKey: "settings.vacation.severeDisability.pageTitle",
		titleDefault: "Severe disability status",
		descriptionKey: "settings.vacation.severeDisability.navDescription",
		descriptionDefault: "Record employees' recognised severe disability for additional leave",
		href: "/settings/vacation/severe-disability",
		icon: "shield",
		minimumAccess: "member",
		group: "policies",
		requiresCapability: "canPickSevereDisabilityEmployees",
	},
	{
		id: "travel-expenses",
		titleKey: "settings.travelExpenses.title",
		titleDefault: "Travel Expense Policies",
		descriptionKey: "settings.travelExpenses.navDescription",
		descriptionDefault:
			"Expense report review, receipts, currencies, mileage and per diem rates, and exceptions.",
		href: "/settings/travel-expenses",
		icon: "map-pin",
		minimumAccess: "orgAdmin",
		group: "policies",
	},
	{
		id: "approval",
		titleKey: "settings.navigation.approval.title",
		titleDefault: "Approval",
		descriptionKey: "settings.approvalPolicies.description",
		descriptionDefault: "Configure sequential approval chains for operational workflows",
		href: "/settings/approval-policies",
		icon: "git-branch",
		minimumAccess: "orgAdmin",
		group: "policies",
		grantedByCapability: "canManageApprovalEscalation",
	},
	{
		id: "clocking",
		titleKey: "settings.navigation.clocking.title",
		titleDefault: "Clocking",
		descriptionKey: "settings.navigation.clocking.description",
		descriptionDefault: "Configure tracking, automatic clock-out, reminders and period submissions",
		href: "/settings/clocking",
		icon: "clock",
		minimumAccess: "orgAdmin",
		group: "time-tracking",
	},
	{
		id: "work-categories",
		titleKey: "settings.workCategories.title",
		titleDefault: "Work Categories",
		descriptionKey: "settings.workCategories.description",
		descriptionDefault: "Define work categories with time factors for effective time calculation",
		href: "/settings/work-categories",
		icon: "tag",
		minimumAccess: "scopedManager",
		group: "time-tracking",
	},
	{
		id: "position-capture",
		titleKey: "settings.positionCapture.title",
		titleDefault: "Position capture",
		descriptionKey: "settings.positionCapture.description",
		descriptionDefault: "Record positions with employees' own clock events, with their consent",
		href: "/settings/position-capture",
		icon: "map-pin",
		minimumAccess: "orgAdmin",
		group: "time-tracking",
	},
	{
		id: "kiosks",
		titleKey: "settings.kiosks.title",
		titleDefault: "Kiosks",
		descriptionKey: "settings.kiosks.description",
		descriptionDefault: "Shared devices at a location where employees clock with their kiosk PIN",
		href: "/settings/kiosks",
		icon: "device-tablet",
		minimumAccess: "orgAdmin",
		group: "time-tracking",
	},
	{
		id: "work-diagnostics",
		titleKey: "settings.workDiagnostics.title",
		titleDefault: "Work Diagnostics",
		descriptionKey: "settings.workDiagnostics.description",
		descriptionDefault: "Find missing or conflicting time records and time entry chain issues",
		href: "/settings/work-diagnostics",
		icon: "shield-check",
		minimumAccess: "orgAdmin",
		group: "time-tracking",
	},
	{
		id: "skills",
		titleKey: "settings.skills.title",
		titleDefault: "Skills & Qualifications",
		descriptionKey: "settings.skills.pageDescription",
		descriptionDefault: "Manage skills and certifications that can be assigned to employees",
		href: "/settings/skills",
		icon: "certificate",
		minimumAccess: "scopedManager",
		group: "scheduling",
	},
	{
		id: "shift-planning",
		titleKey: "settings.navigation.shiftPlanning.title",
		titleDefault: "Shift Planning",
		descriptionKey: "settings.navigation.shiftPlanning.description",
		descriptionDefault: "Configure shift templates and coverage targets",
		href: "/settings/shifts",
		icon: "calendar-clock",
		minimumAccess: "scopedManager",
		group: "scheduling",
		requiredFeature: "shiftsEnabled",
	},
	{
		id: "customers",
		titleKey: "settings.customers.title",
		titleDefault: "Customers",
		descriptionKey: "settings.customers.description",
		descriptionDefault: "Manage customer contacts for project assignments",
		href: "/settings/customers",
		icon: "address-book",
		minimumAccess: "scopedManager",
		group: "projects",
		requiredFeature: "projectsEnabled",
	},
	{
		id: "projects",
		titleKey: "settings.projects.title",
		titleDefault: "Projects",
		descriptionKey: "settings.projects.description",
		descriptionDefault: "Manage projects, budgets, deadlines, and time assignments",
		href: "/settings/projects",
		icon: "briefcase",
		minimumAccess: "scopedManager",
		group: "projects",
		requiredFeature: "projectsEnabled",
		// Project managers below scopedManager get a tasks-only view (#872).
		grantedByCapability: "canManageProjects",
	},
	{
		id: "billable-time",
		titleKey: "settings.billableTime.title",
		titleDefault: "Billable Time",
		descriptionKey: "settings.billableTime.description",
		descriptionDefault: "Billable currency and what your organization charges customers for work",
		href: "/settings/billable-time",
		icon: "receipt",
		minimumAccess: "orgAdmin",
		group: "projects",
		requiredFeature: "billableTimeEnabled",
	},
	{
		id: "report-share-links",
		titleKey: "settings.reportShareLinks.title",
		titleDefault: "Report Share Links",
		descriptionKey: "settings.reportShareLinks.description",
		descriptionDefault: "See and revoke every link that shares a project or customer report",
		href: "/settings/report-share-links",
		icon: "share",
		minimumAccess: "orgAdmin",
		group: "projects",
		requiredFeature: "projectsEnabled",
		visibleWhenFeatureDisabledByCapability: "hasActiveReportShareLinks",
	},
	{
		id: "payroll-access",
		titleKey: "settings.payrollAccess.title",
		titleDefault: "Payroll Officers",
		descriptionKey: "settings.payrollAccess.description",
		descriptionDefault:
			"Activate payroll officers and assign the teams or employees they can include in payroll workflows.",
		href: "/settings/payroll-access",
		icon: "user-dollar",
		minimumAccess: "orgAdmin",
		group: "payroll",
	},
	{
		id: "surcharges",
		titleKey: "settings.surcharges.title",
		titleDefault: "Surcharges",
		descriptionKey: "settings.surcharges.description",
		descriptionDefault: "Configure time surcharges for overtime, night work, and holidays",
		href: "/settings/surcharges",
		icon: "percentage",
		minimumAccess: "scopedManager",
		group: "payroll",
		requiredFeature: "surchargesEnabled",
	},
	{
		id: "payroll-export",
		titleKey: "settings.payrollExport.connectorsTitle",
		titleDefault: "Payroll Connectors & Wage Types",
		descriptionKey: "settings.payrollExport.connectorsDescription",
		descriptionDefault: "Configure payroll export connectors and wage type mappings",
		href: "/settings/payroll-export",
		icon: "database-export",
		minimumAccess: "orgAdmin",
		group: "payroll",
	},
	{
		id: "email",
		titleKey: "settings.navigation.email.title",
		titleDefault: "Email",
		descriptionKey: "settings.navigation.email.description",
		descriptionDefault: "Configure email delivery and customize message templates",
		href: "/settings/enterprise/email",
		icon: "mail",
		minimumAccess: "orgAdmin",
		group: "integrations-channels",
	},
	{
		id: "chat-integrations",
		titleKey: "settings.navigation.chat-integrations.title",
		titleDefault: "Chat Integrations",
		descriptionKey: "settings.navigation.chat-integrations.description",
		descriptionDefault: "Configure Slack, Microsoft Teams, Telegram and Discord",
		href: "/settings/notification-channels",
		icon: "messages",
		minimumAccess: "orgAdmin",
		group: "integrations-channels",
	},
	{
		id: "calendar",
		titleKey: "settings.calendar.title",
		titleDefault: "Calendar Sync",
		descriptionKey: "settings.calendar.description",
		descriptionDefault: "Configure calendar providers, ICS feeds, and sync settings",
		href: "/settings/calendar",
		icon: "calendar-sync",
		minimumAccess: "scopedManager",
		group: "integrations-channels",
	},
	{
		id: "developer-access",
		titleKey: "settings.navigation.developerAccess.title",
		titleDefault: "Developer Access",
		descriptionKey: "settings.navigation.developerAccess.description",
		descriptionDefault: "Manage API keys and webhook endpoints",
		href: "/settings/enterprise/api-keys",
		icon: "key",
		minimumAccess: "orgAdmin",
		group: "integrations-channels",
	},
	{
		id: "works-council",
		titleKey: "settings.worksCouncil.title",
		titleDefault: "Works Council Mode",
		descriptionKey: "settings.worksCouncil.description",
		descriptionDefault: "Configure privacy-safe Betriebsrat access and review exports",
		href: "/settings/compliance/works-council",
		icon: "gavel",
		minimumAccess: "orgAdmin",
		group: "compliance",
		requiredFeature: "worksCouncilEnabled",
	},
	{
		id: "audit",
		titleKey: "settings.navigation.audit.title",
		titleDefault: "Audit",
		descriptionKey: "settings.navigation.audit.description",
		descriptionDefault: "Review activity and configure signed audit exports",
		href: "/settings/audit-export",
		icon: "history",
		minimumAccess: "orgAdmin",
		group: "compliance",
	},
	{
		id: "avv",
		titleKey: "settings.avv.title",
		titleDefault: "Data Processing Agreement",
		descriptionKey: "settings.avv.description",
		descriptionDefault: "Download your Data Processing Agreement (Auftragsverarbeitungsvertrag)",
		href: "/settings/avv",
		icon: "file-text",
		minimumAccess: "orgAdmin",
		group: "compliance",
		requiresBilling: true,
	},
	{
		id: "data-import",
		titleKey: "settings.import.title",
		titleDefault: "Import Data",
		descriptionKey: "settings.import.description",
		descriptionDefault: "Import data from supported providers like Clockodo and Clockin",
		href: "/settings/import",
		icon: "database-import",
		minimumAccess: "orgAdmin",
		group: "data",
	},
	{
		id: "export",
		titleKey: "settings.export.title",
		titleDefault: "Data Export",
		descriptionKey: "settings.export.description",
		descriptionDefault: "Export organization data for backup or migration",
		href: "/settings/export",
		icon: "database-export",
		minimumAccess: "orgAdmin",
		group: "data",
	},
	{
		id: "scheduled-exports",
		titleKey: "settings.scheduledExports.title",
		titleDefault: "Scheduled Exports",
		descriptionKey: "settings.navigation.scheduled-exports.description",
		descriptionDefault: "Schedule recurring payroll, data and audit exports",
		href: "/settings/scheduled-exports",
		icon: "calendar-clock",
		minimumAccess: "orgAdmin",
		group: "data",
	},
	{
		id: "export-operations",
		titleKey: "settings.exportOperations.title",
		titleDefault: "Export Operations",
		descriptionKey: "settings.exportOperations.description",
		descriptionDefault: "Monitor payroll, audit, and scheduled export activity",
		href: "/settings/export-operations",
		icon: "history",
		minimumAccess: "orgAdmin",
		group: "data",
	},
	{
		id: "demo-data",
		titleKey: "settings.demoData.title",
		titleDefault: "Demo Data",
		descriptionKey: "settings.demoData.description",
		descriptionDefault: "Generate sample data for testing or clear all time-related data",
		href: "/settings/demo",
		icon: "test-pipe",
		minimumAccess: "orgAdmin",
		group: "data",
		requiredFeature: "demoDataEnabled",
	},
];

export function isSettingFeatureBypassed(
	entry: SettingsEntry,
	settingsCapabilities?: Partial<SettingsCapabilities>,
): boolean {
	if (!entry.visibleWhenFeatureDisabledByCapability) return false;
	return settingsCapabilities?.[entry.visibleWhenFeatureDisabledByCapability] === true;
}

export function getVisibleSettings(
	settingsAccess: SettingsAccess | null,
	billingEnabled = false,
	settingsCapabilities?: Partial<SettingsCapabilities>,
): SettingsEntry[] {
	const capabilities = resolveSettingsCapabilitiesInput(settingsCapabilities);

	return SETTINGS_ENTRIES.filter((entry) => {
		if (entry.minimumAccess !== null) {
			if (settingsAccess === null) return false;
			const hasTierAccess = meetsSettingsAccess(settingsAccess, entry.minimumAccess);
			const hasCapabilityGrant =
				entry.grantedByCapability !== undefined && capabilities[entry.grantedByCapability];
			if (!hasTierAccess && !hasCapabilityGrant) {
				return false;
			}
		}
		if (entry.requiresBilling && !billingEnabled) return false;
		if (entry.requiresCapability && !capabilities[entry.requiresCapability]) return false;
		return true;
	});
}

export function getVisibleGroups(entries: SettingsEntry[]): SettingsGroupConfig[] {
	const visibleGroupIds = new Set(entries.map((entry) => entry.group));

	return SETTINGS_GROUPS.filter((group) => visibleGroupIds.has(group.id));
}

export function filterSettingsByFeatureFlags(
	entries: SettingsEntry[],
	featureFlags: FeatureFlagState,
	settingsCapabilities?: Partial<SettingsCapabilities>,
): SettingsEntry[] {
	return entries.filter((entry) => {
		if (!entry.requiredFeature) return true;
		if (isSettingFeatureBypassed(entry, settingsCapabilities)) return true;
		if (entry.requiredFeature === "demoDataEnabled") {
			return featureFlags.demoDataEnabled ?? true;
		}
		if (entry.requiredFeature === "billableTimeEnabled") {
			// Billable Time needs projects; never show it on a stale flag without them.
			return (featureFlags.billableTimeEnabled ?? false) && (featureFlags.projectsEnabled ?? false);
		}

		return featureFlags[entry.requiredFeature] ?? false;
	});
}

export function getVisibleGroupsForFeatureFlags(
	entries: SettingsEntry[],
	featureFlags: FeatureFlagState,
	settingsCapabilities?: Partial<SettingsCapabilities>,
): SettingsGroupConfig[] {
	return getVisibleGroups(
		filterSettingsByFeatureFlags(entries, featureFlags, settingsCapabilities),
	);
}

export function getResolvedSettingsVisibility({
	settingsAccess,
	billingEnabled = false,
	featureFlags,
	settingsCapabilities,
}: ResolveSettingsVisibilityInput): {
	visibleSettings: SettingsEntry[];
	visibleGroups: SettingsGroupConfig[];
} {
	const capabilities = resolveSettingsCapabilitiesInput(settingsCapabilities);
	const accessVisibleSettings = getVisibleSettings(settingsAccess, billingEnabled, capabilities);
	const visibleSettings = featureFlags
		? filterSettingsByFeatureFlags(accessVisibleSettings, featureFlags, capabilities)
		: accessVisibleSettings;
	const visibleGroups = getVisibleGroups(visibleSettings);

	return {
		visibleSettings,
		visibleGroups,
	};
}

export function getEntriesByGroup(entries: SettingsEntry[], group: SettingsGroup): SettingsEntry[] {
	return entries.filter((entry) => entry.group === group);
}
