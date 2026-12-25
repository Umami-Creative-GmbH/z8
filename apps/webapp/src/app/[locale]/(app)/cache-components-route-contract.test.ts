import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TolgeeProvider } from "@tolgee/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsPageSkeleton } from "@/components/settings/settings-skeletons";
import { createTestTolgee } from "@/test/render-with-translations";

const APP_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const REVIEWED_RETAINED_CONNECTION_FILES = [
	"src/app/[locale]/(admin)/platform-admin/page.tsx",
	"src/app/[locale]/(admin)/platform-admin/analytics/page.tsx",
	"src/app/[locale]/(admin)/platform-admin/billing/page.tsx",
	"src/app/[locale]/(admin)/platform-admin/diagnostics/page.tsx",
	"src/app/[locale]/(admin)/platform-admin/worker-queue/page.tsx",
	"src/app/[locale]/(app)/absences/page.tsx",
	"src/app/[locale]/(app)/organization/page.tsx",
	"src/app/[locale]/(app)/page.tsx",
	"src/app/[locale]/(app)/payroll/page.tsx",
	"src/app/[locale]/(app)/settings/avv/page.tsx",
	"src/app/[locale]/(app)/settings/billing/page.tsx",
	"src/app/[locale]/(app)/settings/payroll-access/page.tsx",
	"src/app/[locale]/(app)/settings/vacation/employees/page.tsx",
	"src/app/[locale]/(app)/settings/wellness/page.tsx",
	"src/app/[locale]/(app)/settings/work-diagnostics/page.tsx",
	"src/app/[locale]/(app)/works-council/page.tsx",
	"src/app/[locale]/(auth)/layout.tsx",
	"src/app/[locale]/(setup)/setup/page.tsx",
	"src/app/[locale]/(share)/share/[token]/page.tsx",
	"src/app/[locale]/onboarding/layout.tsx",
	"src/app/[locale]/onboarding/organization/page.tsx",
] as const;

const PENDING_CONNECTION_FILES = [] as const;

const REVIEWED_RETAINED_CONNECTION_BOUNDARIES = [
	{
		file: "src/app/[locale]/(app)/settings/avv/page.tsx",
		contentComponent: "AvvPageContent",
		fallbackComponent: "AvvPageLoading",
		reasonCategory: "deployment-config",
		reason: "Deployment flags must be evaluated per request, as on the billing page.",
		operation: 'if (env.BILLING_ENABLED !== "true") {',
	},
	{
		file: "src/app/[locale]/(app)/page.tsx",
		contentComponent: "DashboardPageContent",
		fallbackComponent: "DashboardPageLoading",
		reasonCategory: "trusted-request-auth",
		reason: "Dashboard auth and domain database lookups must execute per request.",
		operation: "const [onboardingStatus, organizations, pendingInvitationId] =",
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/page.tsx",
		contentComponent: "DashboardAnalyticsPreview",
		fallbackComponent: "DashboardAnalyticsPreviewLoading",
		coordinatorComponent: "AdminDashboardContent",
		coordinatorFallbackComponent: "AdminDashboardLoading",
		reasonCategory: "current-period",
		reason:
			"The current analytics preview range and live platform analytics must be resolved per request.",
		operation: 'const params = parsePlatformAnalyticsParams({ range: "30d", bucket: "week" });',
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/analytics/page.tsx",
		contentComponent: "PlatformAnalyticsPageContent",
		fallbackComponent: "PlatformAnalyticsPageLoading",
		reasonCategory: "effect-current-time",
		reason:
			"Live platform analytics Effect data must resolve per request outside the prerendered shell.",
		operation: "const t = await getTranslate();",
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/billing/page.tsx",
		contentComponent: "BillingStats",
		fallbackComponent: "BillingStatsLoading",
		coordinatorComponent: "AdminBillingPageContent",
		coordinatorFallbackComponent: "AdminBillingPageLoading",
		reasonCategory: "current-period",
		reason: "Resolve current request time before evaluating ended trials.",
		operation: "const now = new Date();",
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/diagnostics/page.tsx",
		contentComponent: "PlatformDiagnosticsPageContent",
		fallbackComponent: "PlatformDiagnosticsPageLoading",
		reasonCategory: "effect-current-time",
		reason:
			"Diagnostics Effect runtime performs synchronous current-time work and must execute per request outside prerendered shell.",
		operation: "const [t, snapshot] = await Promise.all([",
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/worker-queue/page.tsx",
		contentComponent: "WorkerQueueContent",
		fallbackComponent: "WorkerQueueLoading",
		reasonCategory: "effect-current-time",
		reason:
			"Worker diagnostics and queue Effect operations perform synchronous current-time work and must execute per request outside the prerendered shell.",
		authorizationOperation: "await requirePlatformAdmin();",
		operation: "const statsResult = await getWorkerQueueStats();",
	},
	{
		file: "src/app/[locale]/(auth)/layout.tsx",
		contentComponent: "AuthLayoutContent",
		fallbackComponent: "AuthLayoutLoading",
		reasonCategory: "trusted-request-auth",
		reason: "Host, domain, consent, and Turnstile data must remain request-specific.",
		operation: "const headersList = await headers();",
	},
	{
		file: "src/app/[locale]/onboarding/layout.tsx",
		contentComponent: "OnboardingLayoutContent",
		fallbackComponent: "OnboardingLayoutLoading",
		reasonCategory: "random-selection",
		reason: "Random onboarding backgrounds must be selected per request.",
		operation: "const backgroundImage = selectRandomAuthBackgroundImage();",
	},
	{
		file: "src/app/[locale]/(app)/organization/page.tsx",
		contentComponent: "OrganizationPageContent",
		fallbackComponent: "OrganizationPageLoading",
		reasonCategory: "effect-current-time",
		reason:
			"Effect runtime performs synchronous current-time work and must execute per request outside prerendered shell.",
		operation: "const [t, result, settingsAccessCaller] = await Promise.all([",
	},
	{
		file: "src/app/[locale]/(app)/payroll/page.tsx",
		contentComponent: "PayrollPageContent",
		fallbackComponent: "PayrollPageLoading",
		reasonCategory: "current-period",
		reason: "The current payroll period must be resolved per request.",
		operation: 'const today = Temporal.Now.plainDateISO("UTC");',
	},
	{
		file: "src/app/[locale]/(app)/absences/page.tsx",
		contentComponent: "AbsencesPageContent",
		fallbackComponent: "AbsencesPageLoading",
		reasonCategory: "current-calendar",
		reason: "The employee's current local calendar year must be resolved per request.",
		operation: "const now = systemClock.nowInstant();",
	},
	{
		file: "src/app/[locale]/(app)/works-council/page.tsx",
		contentComponent: "WorksCouncilPageContent",
		fallbackComponent: "WorksCouncilPageLoading",
		reasonCategory: "authorization-audit",
		reason:
			"This protected view must execute per request so authorization and audit are not reused.",
		operation: "const authContext = await requireUser();",
	},
	{
		file: "src/app/[locale]/(app)/settings/wellness/page.tsx",
		contentComponent: "WellnessPageContent",
		fallbackComponent: "WellnessPageLoading",
		reasonCategory: "effect-current-time",
		reason: "The wellness Effect program requires synchronous current-time execution per request.",
		operation: "const [, settingsResult, t] = await Promise.all([",
	},
	{
		file: "src/app/[locale]/(app)/settings/payroll-access/page.tsx",
		contentComponent: "PayrollAccessSettingsPageContent",
		fallbackComponent: "PayrollAccessSettingsPageLoading",
		reasonCategory: "effect-current-time",
		reason: "Current payroll access grant evaluation must execute per request.",
		authorizationOperation: "requireOrgAdminSettingsAccess(),",
		operation: "const result = await getPayrollAccessAdminDataAction();",
	},
	{
		file: "src/app/[locale]/(app)/settings/billing/page.tsx",
		contentComponent: "BillingSettingsContent",
		fallbackComponent: "BillingSettingsLoading",
		reasonCategory: "deployment-config",
		reason: "The billing deployment setting must be read per request, not while prerendering.",
		operation: 'if (env.BILLING_ENABLED !== "true") {',
	},
	{
		file: "src/app/[locale]/(app)/settings/work-diagnostics/page.tsx",
		contentComponent: "WorkDiagnosticsContent",
		fallbackComponent: "WorkDiagnosticsBodyLoading",
		reasonCategory: "current-period",
		reason: "The default work-diagnostics period must be resolved per request.",
		authorizationOperation: "requireOrgAdminSettingsAccess(),",
		operation: "const period = resolvePeriod(params);",
	},
	{
		file: "src/app/[locale]/(app)/settings/vacation/employees/page.tsx",
		contentComponent: "EmployeeAllowancesContent",
		fallbackComponent: "EmployeeAllowancesLoading",
		reasonCategory: "current-calendar",
		reason: "The current vacation allowance year must be resolved per request.",
		operation: "const currentYear = calendarYearAt(",
	},
	{
		file: "src/app/[locale]/(setup)/setup/page.tsx",
		contentComponent: "SetupPageContent",
		fallbackComponent: "SetupPageLoading",
		reasonCategory: "instrumentation-randomness",
		reason:
			"OpenTelemetry database instrumentation creates synchronous random trace IDs per request.",
		operation: "const configured = await isPlatformConfigured();",
	},
	{
		file: "src/app/[locale]/(share)/share/[token]/page.tsx",
		contentComponent: "SharePageContent",
		fallbackComponent: "SharePageLoading",
		reasonCategory: "authorization-audit",
		reason:
			"A report share link token is checked and every recipient view is logged per request (#806).",
		operation: "const opened = await openShareLink(db, {",
	},
] as const;

const APPROVED_CONNECTION_REASON_CATEGORIES = new Set([
	"authorization-audit",
	"current-calendar",
	"current-period",
	"deployment-config",
	"effect-current-time",
	"instrumentation-randomness",
	"random-selection",
	"trusted-request-auth",
]);

const SHELL_WORK_QUEUE = [
	{
		file: "src/app/[locale]/(app)/organization/page.tsx",
		fallbackComponent: "OrganizationPageLoading",
		contentComponent: "OrganizationPageContent",
	},
	{
		file: "src/app/[locale]/(app)/calendar/page.tsx",
		fallbackComponent: "CalendarPageLoading",
		contentComponent: "CalendarPageContent",
	},
	{
		file: "src/app/[locale]/(app)/time-tracking/page.tsx",
		fallbackComponent: "TimeTrackingPageLoading",
		contentComponent: "TimeTrackingPageContent",
	},
	{
		file: "src/app/[locale]/(app)/team/absences/page.tsx",
		fallbackComponent: "TeamAbsencesPageLoading",
		contentComponent: "TeamAbsencesPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/locations/[locationId]/page.tsx",
		fallbackComponent: "LocationDetailSkeleton",
		contentComponent: "LocationDetailPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/approval-policies/page.tsx",
		fallbackComponent: "ApprovalPoliciesSettingsLoading",
		contentComponent: "ApprovalPoliciesSettingsContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/work-categories/page.tsx",
		fallbackComponent: "WorkCategoriesSettingsLoading",
		contentComponent: "WorkCategoriesSettingsContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/avv/page.tsx",
		fallbackComponent: "AvvPageLoading",
		contentComponent: "AvvPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/shifts/page.tsx",
		fallbackComponent: "ShiftTemplatesPageLoading",
		contentComponent: "ShiftTemplatesPageContent",
		fallbackFrameClass: "page-standard flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading shift template settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/statistics/page.tsx",
		fallbackComponent: "StatisticsLoading",
		contentComponent: "StatisticsContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/implementation-checklist/page.tsx",
		fallbackComponent: "ImplementationChecklistPageLoading",
		contentComponent: "ImplementationChecklistPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/surcharges/page.tsx",
		fallbackComponent: "SurchargeSettingsPageLoading",
		contentComponent: "SurchargeSettingsPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-4",
		fallbackAriaLabel: "Loading surcharge settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/payroll-access/page.tsx",
		fallbackComponent: "PayrollAccessSettingsPageLoading",
		contentComponent: "PayrollAccessSettingsPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/vacation/page.tsx",
		fallbackComponent: "VacationSettingsLoading",
		contentComponent: "VacationSettingsContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/calendar/page.tsx",
		fallbackComponent: "CalendarSettingsPageLoading",
		contentComponent: "CalendarSettingsPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/work-policies/page.tsx",
		fallbackComponent: "WorkPoliciesPageLoading",
		contentComponent: "WorkPoliciesPageContent",
		fallbackFrameClass: "page-standard flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading work policy settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/roles/page.tsx",
		fallbackComponent: "CustomRolesSettingsPageLoading",
		contentComponent: "CustomRolesSettingsPageContent",
		fallbackFrameClass: "page-standard flex-1 space-y-6",
		fallbackAriaLabel: "Loading custom role settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/projects/page.tsx",
		fallbackComponent: "ProjectSettingsPageLoading",
		contentComponent: "ProjectSettingsPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-4",
		fallbackAriaLabel: "Loading project settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/compliance/works-council/page.tsx",
		fallbackComponent: "WorksCouncilSettingsPageLoading",
		contentComponent: "WorksCouncilSettingsPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/locations/page.tsx",
		fallbackComponent: "LocationSettingsPageLoading",
		contentComponent: "LocationSettingsPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-4",
		fallbackAriaLabel: "Loading location settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/enterprise/email/page.tsx",
		fallbackComponent: "EmailConfigLoading",
		contentComponent: "EmailConfigContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/skills/page.tsx",
		fallbackComponent: "SkillsSettingsPageLoading",
		contentComponent: "SkillsSettingsPageContent",
		fallbackFrameClass: "page-standard flex-1 space-y-6",
		fallbackAriaLabel: "Loading skill settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/billing/page.tsx",
		fallbackComponent: "BillingSettingsLoading",
		contentComponent: "BillingSettingsContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/organization/page.tsx",
		fallbackComponent: "OrganizationsPageLoading",
		contentComponent: "OrganizationsPageContent",
	},
	{
		file: "src/app/[locale]/(app)/settings/travel-expenses/page.tsx",
		fallbackComponent: "TravelExpenseSettingsPageLoading",
		contentComponent: "TravelExpenseSettingsPageContent",
		fallbackFrameClass: "page-standard flex-1 space-y-6",
		fallbackAriaLabel: "Loading travel expense settings",
	},
	{
		file: "src/app/[locale]/(app)/settings/customers/page.tsx",
		fallbackComponent: "CustomerSettingsPageLoading",
		contentComponent: "CustomerSettingsPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-4",
		fallbackAriaLabel: "Loading customer settings",
	},
	{
		file: "src/app/[locale]/(app)/page.tsx",
		fallbackComponent: "DashboardPageLoading",
		contentComponent: "DashboardPageContent",
		fallbackFrameClass: "page-wide flex flex-1 flex-col gap-4 md:gap-6",
		fallbackAriaLabel: "Loading dashboard",
		fallbackNestedSkeletonComponent: "SectionCardsSkeleton",
		fallbackNestedSkeletonFile: "src/components/section-cards.tsx",
		fallbackNestedSkeletonItems: 8,
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/today/page.tsx",
		fallbackComponent: "TodayPageLoading",
		fallbackComponentFile: "src/app/[locale]/(app)/today/today-loading.tsx",
		contentComponent: "TodayPageContent",
		fallbackAriaLabel: "Loading today's manager briefing",
		resolvedComponentFile: "src/app/[locale]/(app)/today/today-briefing.tsx",
		resolvedComponent: "TodayBriefing",
		resolvedOuterFrameClass: "page-wide flex flex-1 flex-col gap-6",
		fallbackGeometryGroups: [
			{
				keyArray: "TODAY_ACTION_LOADING_KEYS",
				itemCount: 2,
				frameClass: "grid items-start gap-4 @4xl/main:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]",
			},
			{
				keyArray: "TODAY_SUMMARY_LOADING_KEYS",
				itemCount: 6,
				frameClass:
					"grid overflow-hidden rounded-xl border bg-card @xl/main:grid-cols-2 @4xl/main:grid-cols-6",
			},
			{
				keyArray: "TODAY_SUPPORTING_LOADING_KEYS",
				itemCount: 5,
				frameClass: "grid gap-4 @2xl/main:grid-cols-2 @4xl/main:grid-cols-3",
			},
		],
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/scheduling/page.tsx",
		fallbackComponent: "SchedulingPageLoading",
		// The route's loading.tsx is also the page's Suspense fallback.
		fallbackComponentFile: "src/app/[locale]/(app)/scheduling/loading.tsx",
		contentComponent: "SchedulingPageContent",
		fallbackFrameClass: "page-canvas flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading shift schedule",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/travel-expenses/page.tsx",
		fallbackComponent: "TravelExpensesPageLoading",
		contentComponent: "TravelExpensesPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading travel expenses",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/my-requests/page.tsx",
		fallbackComponent: "MyRequestsPageLoading",
		contentComponent: "MyRequestsPageContent",
		fallbackAriaLabel: "Loading your requests",
		resolvedComponentFile: "src/app/[locale]/(app)/my-requests/my-requests-client.tsx",
		resolvedComponent: "MyRequestsClient",
		resolvedOuterFrameClass: "page-standard flex flex-1 flex-col gap-6",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/reports/page.tsx",
		fallbackComponent: "ReportsPageLoading",
		contentComponent: "ReportsPageContent",
		fallbackFrameClass: "flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading employee reports",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/reports/projects/page.tsx",
		fallbackComponent: "ProjectReportsPageLoading",
		contentComponent: "ProjectReportsPageContent",
		fallbackFrameClass: "flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading project reports",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/reports/vehicles/page.tsx",
		fallbackComponent: "VehicleDistanceReportPageLoading",
		contentComponent: "VehicleDistanceReportPageContent",
		fallbackFrameClass: "flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading the distance per vehicle report",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/page.tsx",
		fallbackComponent: "AdminDashboardLoading",
		contentComponent: "AdminDashboardContent",
		// The overview heading stays visible above the labelled loading region.
		fallbackFrameClass: "space-y-8",
		fallbackStatusRegionClass: "space-y-8",
		fallbackAriaLabel: "Loading platform admin overview",
		fallbackGeometryGroups: [
			{
				component: "DashboardStatsLoading",
				keyArray: "DASHBOARD_STATS_LOADING_KEYS",
				itemCount: 4,
				frameClass:
					"grid grid-cols-1 gap-px rounded-lg border bg-card p-1 sm:grid-cols-2 lg:grid-cols-4",
			},
		],
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/analytics/page.tsx",
		fallbackComponent: "PlatformAnalyticsPageLoading",
		contentComponent: "PlatformAnalyticsPageContent",
		fallbackFrameClass: "space-y-8",
		fallbackAriaLabel: "Loading platform analytics",
		fallbackGeometryGroups: [
			{
				component: "PlatformAnalyticsLoading",
				keyArray: "PLATFORM_ANALYTICS_KPI_LOADING_KEYS",
				itemCount: 4,
				frameClass: "grid gap-4 sm:grid-cols-2 xl:grid-cols-4",
			},
			{
				component: "PlatformAnalyticsLoading",
				keyArray: "PLATFORM_ANALYTICS_CHART_LOADING_KEYS",
				itemCount: 2,
				frameClass: "grid gap-4 xl:grid-cols-2",
			},
		],
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/billing/page.tsx",
		fallbackComponent: "AdminBillingPageLoading",
		contentComponent: "AdminBillingPageContent",
		fallbackFrameClass: "space-y-10",
		fallbackAriaLabel: "Loading platform billing",
		fallbackGeometryGroups: [
			{
				component: "BillingStatsLoading",
				keyArray: "BILLING_STATS_LOADING_KEYS",
				itemCount: 6,
				frameClass: "grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6",
			},
			{
				component: "SubscriptionsTableLoading",
				keyArray: "SUBSCRIPTIONS_LOADING_KEYS",
				itemCount: 5,
				frameClass: "p-6 space-y-3",
			},
		],
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/diagnostics/page.tsx",
		fallbackComponent: "PlatformDiagnosticsPageLoading",
		contentComponent: "PlatformDiagnosticsPageContent",
		fallbackFrameClass: "space-y-10",
		fallbackAriaLabel: "Loading deployment diagnostics",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(admin)/platform-admin/worker-queue/page.tsx",
		fallbackComponent: "WorkerQueueLoading",
		contentComponent: "WorkerQueueContent",
		fallbackFrameClass: "flex flex-1 flex-col gap-6 p-4 md:p-6",
		fallbackAriaLabel: "Loading worker queue",
		fallbackGeometryGroups: [
			{
				keyArray: "QUEUE_LOADING_KEYS",
				itemCount: 6,
				frameClass: "grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6",
			},
			{
				keyArray: "RELIABILITY_LOADING_KEYS",
				itemCount: 4,
				frameClass: "grid gap-4 md:grid-cols-2 lg:grid-cols-4",
			},
		],
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(auth)/verify-2fa/page.tsx",
		fallbackComponent: "Verify2FAPageLoading",
		contentComponent: "Verify2FAPageContent",
		fallbackFrameClass: "mx-auto w-full max-w-md",
		fallbackAriaLabel: "Loading two-factor verification",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/audit-export/page.tsx",
		fallbackComponent: "AuditExportSettingsLoading",
		contentComponent: "AuditExportSettingsContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading audit export settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/demo/page.tsx",
		fallbackComponent: "DemoSettingsLoading",
		contentComponent: "DemoSettingsContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading demo data settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/export-operations/page.tsx",
		fallbackComponent: "ExportOperationsPageLoading",
		contentComponent: "ExportOperationsPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading export operations",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/export/page.tsx",
		fallbackComponent: "ExportSettingsLoading",
		contentComponent: "ExportSettingsContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading data export settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/export/history/[organizationId]/page.tsx",
		fallbackComponent: "OrganizationExportHistoryLoading",
		contentComponent: "OrganizationExportHistoryContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading data export settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/import/[batchId]/page.tsx",
		fallbackComponent: "ImportReviewRouteLoading",
		contentComponent: "ImportReviewRouteContent",
		fallbackFrameClass: "page-standard space-y-6",
		fallbackAriaLabel: "Loading import review",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/import/page.tsx",
		fallbackComponent: "ImportPageLoading",
		contentComponent: "ImportPageContent",
		fallbackFrameClass: "page-standard space-y-6",
		fallbackAriaLabel: "Loading import settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/payroll-export/page.tsx",
		fallbackComponent: "PayrollExportLoading",
		contentComponent: "PayrollExportContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading payroll export settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/scheduled-exports/page.tsx",
		fallbackComponent: "ScheduledExportsLoading",
		contentComponent: "ScheduledExportsContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading scheduled exports",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/analytics/layout.tsx",
		fallbackComponent: "AnalyticsLayoutLoading",
		contentComponent: "AnalyticsLayoutContent",
		fallbackFrameClass: "page-wide flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading analytics navigation",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(auth)/layout.tsx",
		fallbackComponent: "AuthLayoutLoading",
		contentComponent: "AuthLayoutContent",
		fallbackFrameClass: "relative z-10 min-h-svh overflow-x-hidden",
		fallbackAriaLabel: "Loading authentication",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/onboarding/layout.tsx",
		fallbackComponent: "OnboardingLayoutLoading",
		contentComponent: "OnboardingLayoutContent",
		fallbackFrameClass: "relative min-h-svh overflow-x-hidden bg-background",
		fallbackAriaLabel: "Loading onboarding",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/payroll/page.tsx",
		fallbackComponent: "PayrollPageLoading",
		contentComponent: "PayrollPageContent",
		fallbackFrameClass: "page-wide flex min-w-0 flex-1 flex-col gap-4",
		fallbackAriaLabel: "Loading payroll workspace",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/absences/page.tsx",
		fallbackComponent: "AbsencesPageLoading",
		contentComponent: "AbsencesPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading absences",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/works-council/page.tsx",
		fallbackComponent: "WorksCouncilPageLoading",
		contentComponent: "WorksCouncilPageContent",
		fallbackFrameClass: "page-standard flex flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading Works Council portal",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/wellness/page.tsx",
		fallbackComponent: "WellnessPageLoading",
		contentComponent: "WellnessPageContent",
		fallbackFrameClass: "page-standard flex-1 space-y-6",
		fallbackAriaLabel: "Loading wellness settings",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(app)/settings/vacation/employees/page.tsx",
		fallbackComponent: "EmployeeAllowancesLoading",
		contentComponent: "EmployeeAllowancesContent",
		fallbackFrameClass: "page-standard flex min-w-0 flex-1 flex-col gap-6",
		fallbackAriaLabel: "Loading employee vacation allowances",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(setup)/setup/page.tsx",
		fallbackComponent: "SetupPageLoading",
		contentComponent: "SetupPageContent",
		fallbackFrameClass: "w-full max-w-md",
		fallbackAriaLabel: "Loading platform setup",
		requiresSynchronousDefaultExport: true,
	},
	{
		file: "src/app/[locale]/(share)/share/[token]/page.tsx",
		fallbackComponent: "SharePageLoading",
		contentComponent: "SharePageContent",
		fallbackFrameClass: "mx-auto w-full max-w-5xl space-y-6 px-4 py-10",
		fallbackAriaLabel: "Loading shared report",
		requiresSynchronousDefaultExport: true,
	},
] as const;

interface PageWidthSource {
	file: string;
	component: string;
}

interface PageWidthContract {
	width: "page-standard" | "page-wide" | "page-canvas";
	fallback: PageWidthSource;
	/**
	 * The components that render the loaded page's frame. A fallback that covers
	 * several routes lists one for each of them.
	 */
	loaded: readonly [PageWidthSource, ...PageWidthSource[]];
}

/** Routes on a new page width (#2395). Add a route here when it moves. */
const SETTINGS_ROOT = "src/app/[locale]/(app)/settings";

const EMPLOYEE_DETAIL_STATES: readonly [PageWidthSource, ...PageWidthSource[]] = [
	...[
		"EmployeeDetailPageClient",
		"EmployeeDetailMissing",
		"EmployeeDetailLoadError",
		"EmployeeDetailLoading",
	].map((component) => ({
		file: `${SETTINGS_ROOT}/employees/[employeeId]/employee-detail-page-client.tsx`,
		component,
	})),
	{
		file: `${SETTINGS_ROOT}/employees/[employeeId]/employee-personal-details-page.tsx`,
		component: "EmployeePersonalDetailsPage",
	},
] as [PageWidthSource, ...PageWidthSource[]];

const EMPLOYEE_LIST_STATES: readonly PageWidthSource[] = [
	"EmployeesPageClient",
	"EmployeeAdministration",
].map((component) => ({
	file: `${SETTINGS_ROOT}/employees/employees-page-client.tsx`,
	component,
}));

const TEAM_DETAIL_STATES: readonly [PageWidthSource, ...PageWidthSource[]] = [
	{
		file: `${SETTINGS_ROOT}/teams/[teamId]/team-detail-page-client.tsx`,
		component: "TeamDetailPageClient",
	},
	{
		file: `${SETTINGS_ROOT}/teams/[teamId]/team-detail-page-client.tsx`,
		component: "TeamDetailLoading",
	},
];

const TEAMS_PAGE: PageWidthSource = {
	file: `${SETTINGS_ROOT}/teams/page.tsx`,
	component: "TeamsPage",
};
const ALLOWANCES_VIEW: PageWidthSource = {
	file: `${SETTINGS_ROOT}/vacation/employees/employee-allowances-view.tsx`,
	component: "EmployeeAllowancesView",
};
const IDENTITY_SETUP: PageWidthSource = {
	file: `${SETTINGS_ROOT}/enterprise/identity-setup/page.tsx`,
	component: "IdentitySettingsContent",
};

/** Enterprise, export, billing and payroll settings: each route with its own fallback (#2399). */
const settingsRoute = (
	[page, fallback]: readonly [page: string, fallback: string],
	...loaded: readonly [
		readonly [file: string, component: string],
		...(readonly [file: string, component: string])[],
	]
) => {
	const source = ([file, component]: readonly [string, string]): PageWidthSource => ({
		file: file.startsWith("src/") ? file : `${SETTINGS_ROOT}/${file}`,
		component,
	});
	return {
		width: "page-standard",
		fallback: source([page, fallback]),
		loaded: loaded.map(source) as [PageWidthSource, ...PageWidthSource[]],
	} satisfies PageWidthContract;
};

const BILLABLE_TIME_LOADING = [
	"src/components/billable-time/billable-time-settings-loading.tsx",
	"BillableTimeSettingsLoading",
] as const;
const EXPORT_VIEW = ["export/export-settings-view.tsx", "renderExportSettingsView"] as const;

const ENTERPRISE_AND_EXPORT_CONTRACTS: readonly PageWidthContract[] = [
	settingsRoute(
		["enterprise/api-keys/loading-content.tsx", "DeveloperAccessLoading"],
		["enterprise/api-keys/page-client.tsx", "DeveloperAccessClient"],
	),
	settingsRoute(
		["enterprise/api-keys/[keyId]/page.tsx", "ApiKeyDetailPageLoading"],
		["src/components/enterprise/api-key-detail-view.tsx", "ApiKeyDetailView"],
	),
	settingsRoute(
		["enterprise/domains/page.tsx", "CustomDomainsPage"],
		["src/components/settings/enterprise/domains-branding-tabs.tsx", "DomainsAndBrandingTabs"],
	),
	settingsRoute(
		["enterprise/email/page.tsx", "EmailConfigLoading"],
		["enterprise/email/page.tsx", "EmailConfigContent"],
	),
	settingsRoute(
		["audit-export/page.tsx", "AuditExportSettingsLoading"],
		["audit-export/page.tsx", "AuditExportSettingsContent"],
	),
	settingsRoute(["avv/page.tsx", "AvvPageLoading"], ["avv/page.tsx", "AvvPageContent"]),
	settingsRoute(
		["billing/page.tsx", "BillingSettingsLoading"],
		["src/components/billing/billing-page-client.tsx", "BillingPageClient"],
		["src/components/billing/billing-page-client.tsx", "BillingPageClientContent"],
	),
	settingsRoute(BILLABLE_TIME_LOADING, [
		"billable-time/billable-time-settings-shell.tsx",
		"BillableTimeSettingsShell",
	]),
	settingsRoute(["export/page.tsx", "ExportSettingsLoading"], EXPORT_VIEW),
	settingsRoute(
		["export/history/[organizationId]/page.tsx", "OrganizationExportHistoryLoading"],
		EXPORT_VIEW,
		[
			"export/history/[organizationId]/switch-organization-card.tsx",
			"ExportHistorySwitchOrganizationCard",
		],
	),
	settingsRoute(
		["export-operations/page.tsx", "ExportOperationsPageLoading"],
		["export-operations/page.tsx", "ExportOperationsPageContent"],
	),
	settingsRoute(["import/page.tsx", "ImportPageLoading"], ["import/page.tsx", "ImportPageContent"]),
	settingsRoute(
		["import/[batchId]/page.tsx", "ImportReviewRouteLoading"],
		["import/[batchId]/page.tsx", "ImportReviewRouteContent"],
	),
	settingsRoute(
		["payroll-access/page.tsx", "PayrollAccessSettingsPageLoading"],
		["payroll-access/page.tsx", "PayrollAccessSettingsPageContent"],
	),
	settingsRoute(
		["payroll-export/page.tsx", "PayrollExportLoading"],
		["payroll-export/page.tsx", "PayrollExportContent"],
	),
	settingsRoute(
		["scheduled-exports/page.tsx", "ScheduledExportsLoading"],
		["scheduled-exports/page.tsx", "ScheduledExportsContent"],
	),
	settingsRoute(
		["notification-channels/page.tsx", "ChatSettingsPage"],
		["notification-channels/page.tsx", "ChatSettingsContent"],
	),
];

/** Operational settings: clocking, shifts, vehicles, equipment and the rest (#2400). */
const OPERATIONAL_SETTINGS_CONTRACTS: readonly PageWidthContract[] = [
	settingsRoute(
		["calendar/page.tsx", "CalendarSettingsPageLoading"],
		["calendar/page.tsx", "CalendarSettingsPageContent"],
	),
	settingsRoute(
		["clocking/page.tsx", "ClockingSettingsPage"],
		["clocking/page.tsx", "ClockingSettingsContent"],
	),
	settingsRoute(
		["customers/page.tsx", "CustomerSettingsPageLoading"],
		["src/components/settings/customer-management.tsx", "CustomerManagement"],
	),
	settingsRoute(["demo/page.tsx", "DemoSettingsLoading"], ["demo/page.tsx", "DemoSettingsContent"]),
	settingsRoute(
		["driving-licence/page.tsx", "DrivingLicenceSettingsLoading"],
		["src/components/driving-licence/settings-tabs.tsx", "DrivingLicenceSettingsTabs"],
	),
	settingsRoute(
		["equipment/page.tsx", "EquipmentSettingsLoading"],
		["equipment/page.tsx", "EquipmentSettingsContent"],
	),
	settingsRoute(
		["kiosks/page.tsx", "KioskSettingsPageLoading"],
		["kiosks/page.tsx", "KioskSettingsPageContent"],
	),
	settingsRoute(
		["personnel-files/page.tsx", "PersonnelFileSettingsPageLoading"],
		["personnel-files/page.tsx", "PersonnelFileSettingsPageContent"],
	),
	settingsRoute(
		["position-capture/page.tsx", "PositionCaptureSettingsPageLoading"],
		["position-capture/page.tsx", "PositionCaptureSettingsPageContent"],
	),
	settingsRoute(
		["position-stamps/page.tsx", "PositionStampsPageLoading"],
		["position-stamps/page.tsx", "PositionStampsPageContent"],
	),
	settingsRoute(
		["projects/page.tsx", "ProjectSettingsPageLoading"],
		["projects/page.tsx", "ProjectSettingsPageContent"],
		// Project managers without project settings access see only their projects' tasks.
		["src/components/settings/project-task-management.tsx", "ProjectTaskManagement"],
	),
	settingsRoute(
		["shifts/page.tsx", "ShiftTemplatesPageLoading"],
		["shifts/page.tsx", "ShiftTemplatesPageContent"],
	),
	settingsRoute(
		["surcharges/page.tsx", "SurchargeSettingsPageLoading"],
		["src/components/settings/surcharge-management.tsx", "SurchargeManagement"],
	),
	settingsRoute(
		["travel-expenses/page.tsx", "TravelExpenseSettingsPageLoading"],
		[
			"src/components/settings/travel-expense/travel-expense-settings-tabs.tsx",
			"TravelExpenseSettingsTabs",
		],
	),
	settingsRoute(
		["vehicles/page.tsx", "VehicleSettingsPageLoading"],
		["vehicles/page.tsx", "VehicleSettingsPageContent"],
	),
	settingsRoute(
		["work-categories/page.tsx", "WorkCategoriesSettingsLoading"],
		[
			"src/components/settings/work-category/work-category-management.tsx",
			"WorkCategoryManagement",
		],
	),
	settingsRoute(
		["work-policies/page.tsx", "WorkPoliciesPageLoading"],
		["src/components/settings/work-policy/work-policy-settings-tabs.tsx", "WorkPolicySettingsTabs"],
	),
];

/** People and organization settings: each route's fallback and the components that replace it (#2398). */
const PEOPLE_SETTINGS_ROUTES: readonly PageWidthContract[] = [
	{
		fallback: ["page.tsx", "SettingsPage"],
		loaded: [["page.tsx", "SettingsPageContent"]],
	},
	{
		fallback: ["organization/page.tsx", "OrganizationsPageLoading"],
		loaded: [
			["organization/page.tsx", "OrganizationsPageContent"],
			["@/organization/organizations-page-client.tsx", "OrganizationsPageClient"],
		],
	},
	{
		fallback: ["roles/page.tsx", "CustomRolesSettingsPageLoading"],
		loaded: [["roles/page.tsx", "CustomRolesSettingsPageContent"]],
	},
	{
		fallback: ["vacation/page.tsx", "VacationSettingsLoading"],
		loaded: [["@/settings/vacation/absence-settings-tabs.tsx", "AbsenceSettingsTabs"]],
	},
	{
		fallback: ["vacation/employees/[employeeId]/page.tsx", "EmployeeAllowanceEditPage"],
		loaded: [
			[
				"vacation/employees/[employeeId]/employee-allowance-edit-page-client.tsx",
				"EmployeeAllowanceEditor",
			],
			[
				"vacation/employees/[employeeId]/severe-disability-page-client.tsx",
				"SevereDisabilityPageClient",
			],
		],
	},
	{
		fallback: ["vacation/severe-disability/page.tsx", "SevereDisabilityPickerPage"],
		loaded: [["vacation/severe-disability/page.tsx", "SevereDisabilityPickerContent"]],
	},
	{
		fallback: ["contracts/page.tsx", "ContractsPageLoading"],
		loaded: [["@/settings/contracts/contracts-hub-client.tsx", "ContractsHubClient"]],
	},
	{
		fallback: ["custom-fields/page.tsx", "CustomFieldsSettingsPageLoading"],
		loaded: [["custom-fields/page.tsx", "CustomFieldsSettingsPageContent"]],
	},
	{
		fallback: ["locations/page.tsx", "LocationSettingsPageLoading"],
		loaded: [["@/settings/location-management.tsx", "LocationManagement"]],
	},
	{
		// The loaded page also shows this skeleton while its own data loads.
		fallback: ["@/settings/location-detail-skeleton.tsx", "LocationDetailSkeleton"],
		loaded: [["@/settings/location-detail.tsx", "LocationDetail"]],
	},
	{
		fallback: ["approval-policies/approval-settings-loading.tsx", "ApprovalSettingsLoading"],
		loaded: [["approval-policies/page.tsx", "ApprovalPoliciesSettingsContent"]],
	},
	{
		fallback: ["compliance/works-council/page.tsx", "WorksCouncilSettingsPageLoading"],
		loaded: [["compliance/works-council/page.tsx", "WorksCouncilSettingsPageContent"]],
	},
	{
		fallback: ["implementation-checklist/page.tsx", "ImplementationChecklistPageLoading"],
		loaded: [["implementation-checklist/page.tsx", "ImplementationChecklistPageContent"]],
	},
	{
		fallback: ["skills/page.tsx", "SkillsSettingsPageLoading"],
		loaded: [["@/settings/skill-catalog-management.tsx", "SkillCatalogManagement"]],
	},
	{
		// This page has no fallback of its own; the settings layout's covers it.
		fallback: ["layout.tsx", "SettingsLayout"],
		loaded: [["notifications/page.tsx", "NotificationsSettingsPage"]],
	},
	// These pages suspend into their translation boundary, which carries the fallback (#2424).
	{
		fallback: ["teams/layout.tsx", "FeatureLayout"],
		loaded: [["teams/page.tsx", "TeamsPage"]],
	},
	{
		fallback: ["profile/layout.tsx", "FeatureLayout"],
		loaded: [["profile/page.tsx", "ProfilePage"]],
	},
	{
		fallback: ["security/layout.tsx", "FeatureLayout"],
		loaded: [["security/page.tsx", "SecuritySettingsPage"]],
	},
	{
		fallback: ["report-share-links/layout.tsx", "FeatureLayout"],
		loaded: [["report-share-links/page.tsx", "ReportShareLinksPage"]],
	},
	{
		fallback: ["wellness/page.tsx", "WellnessPageLoading"],
		loaded: [["wellness/page.tsx", "WellnessPageContent"]],
	},
	{
		fallback: ["my-data/page.tsx", "MyDataPageLoading"],
		loaded: [["my-data/page.tsx", "MyDataPageContent"]],
	},
].map(({ fallback, loaded }) => {
	const source = ([file, component]: string[]): PageWidthSource => ({
		file: file.startsWith("@/") ? file.replace("@", "src/components") : `${SETTINGS_ROOT}/${file}`,
		component,
	});
	return {
		width: "page-standard",
		fallback: source(fallback),
		loaded: loaded.map(source) as [PageWidthSource, ...PageWidthSource[]],
	};
});

const APP_ROUTES = "src/app/[locale]/(app)";

type AppSource = readonly [file: string, component: string];

const appSource = ([file, component]: AppSource): PageWidthSource => ({
	file: file.startsWith("src/") ? file : `${APP_ROUTES}/${file}`,
	component,
});

/** An app route on the standard width: its fallback, then every loaded state with a frame. */
const appRoute = (
	fallback: AppSource,
	...loaded: readonly [AppSource, ...AppSource[]]
): PageWidthContract => ({
	width: "page-standard",
	fallback: appSource(fallback),
	loaded: loaded.map(appSource) as [PageWidthSource, ...PageWidthSource[]],
});

const EQUIPMENT_LOADING = [
	"src/components/equipment/equipment-loading.tsx",
	"EquipmentLoading",
] as const;
const DRIVING_LICENCE_LOADING = [
	"src/components/driving-licence/page-scope.tsx",
	"DrivingLicencePageLoading",
] as const;

const TEAM_CONTRACTS: readonly PageWidthContract[] = [
	appRoute(
		["team/team-directory-feedback.tsx", "TeamDirectoryLoading"],
		["team/team-directory.tsx", "TeamDirectory"],
		["team/team-directory-records.tsx", "TeamDirectoryRecords"],
	),
	appRoute(
		["team/absences/page.tsx", "TeamAbsencesPageLoading"],
		["team/absences/page.tsx", "TeamAbsencesPageContent"],
	),
	appRoute(
		["team/driving/page.tsx", "TeamDrivingLoading"],
		["team/driving/page.tsx", "TeamDrivingContent"],
	),
	appRoute(DRIVING_LICENCE_LOADING, [
		"src/components/driving-licence/role-tabs.tsx",
		"DrivingLicenceTeamTabs",
	]),
	appRoute(DRIVING_LICENCE_LOADING, [
		"team/driving-licence/[employee]/page.tsx",
		"DrivingLicenceCheckContent",
	]),
	appRoute(
		["team/period-submissions/period-submissions-client.tsx", "PeriodSubmissionsLoading"],
		["team/period-submissions/period-submissions-client.tsx", "PeriodSubmissionsClient"],
		["team/period-submissions/period-submissions-client.tsx", "Workspace"],
	),
	// The layout frames the loading state and every loaded state.
	appRoute(
		["team/presence/location-selection.tsx", "SelectionLayout"],
		["team/presence/location-selection.tsx", "SelectionLayout"],
	),
	appRoute(
		["team/presence/[locationId]/location-presence-loading.tsx", "LocationPresenceLoading"],
		["team/presence/[locationId]/page.tsx", "LocationPresencePageContent"],
		["team/presence/location-presence-view.tsx", "LocationPresenceView"],
	),
];

/** Lists and detail pages outside settings (#2401). */
const LIST_AND_DETAIL_CONTRACTS: readonly PageWidthContract[] = [
	...TEAM_CONTRACTS,
	{
		width: "page-standard",
		// Next shows it before any page below `/team`.
		fallback: appSource(["team/loading.tsx", "TeamLoading"]),
		loaded: TEAM_CONTRACTS.flatMap(({ loaded }) => loaded) as [
			PageWidthSource,
			...PageWidthSource[],
		],
	},
	appRoute(
		["absences/page.tsx", "AbsencesPageLoading"],
		["absences/page.tsx", "AbsencesPageContent"],
	),
	appRoute(
		["src/components/shells/neutral-page-loading.tsx", "NeutralPageLoading"],
		["approvals/inbox/approval-inbox-gate.tsx", "ApprovalInboxGate"],
		["approvals/inbox/approval-inbox-view.tsx", "ApprovalInboxPanels"],
		["approvals/inbox/components/approval-inbox-loading-state.tsx", "ApprovalInboxLoadingState"],
		["approvals/inbox/components/approval-inbox-error-state.tsx", "ApprovalInboxErrorState"],
	),
	appRoute(
		["approvals/deputy-decisions/[absenceId]/page.tsx", "DeputyDecisionsLoading"],
		["approvals/deputy-decisions/[absenceId]/deputy-decisions-view.tsx", "DeputyDecisionsView"],
	),
	appRoute(
		[
			"approvals/review/[organizationId]/[kind]/[id]/approval-review-view.tsx",
			"ApprovalReviewLoading",
		],
		[
			"approvals/review/[organizationId]/[kind]/[id]/approval-review-view.tsx",
			"ApprovalReviewOutcome",
		],
	),
	appRoute(
		["billable-time/hand-off/page.tsx", "BillableHandOffLoading"],
		["billable-time/hand-off/page.tsx", "BillableHandOffPageContent"],
	),
	appRoute(
		[
			"src/components/compliance-command-center/compliance-command-center-page.tsx",
			"CompliancePageLoading",
		],
		[
			"src/components/compliance-command-center/compliance-command-center-page.tsx",
			"ComplianceCommandCenterPage",
		],
	),
	appRoute(DRIVING_LICENCE_LOADING, ["driving-licence/page.tsx", "MyDrivingLicenceContent"]),
	appRoute(
		EQUIPMENT_LOADING,
		["equipment/page.tsx", "EquipmentContent"],
		["equipment/assignments/[assignmentId]/page.tsx", "AssignmentContent"],
		["equipment/items/[itemId]/page.tsx", "ItemContent"],
	),
	appRoute(
		["src/components/equipment/equipment-employee-loading.tsx", "EquipmentEmployeeLoading"],
		["equipment/employees/[employeeId]/page.tsx", "EquipmentEmployeeContent"],
	),
	appRoute(
		["src/components/equipment/equipment-personal-loading.tsx", "EquipmentPersonalLoading"],
		["my-equipment/page.tsx", "PersonalEquipmentContent"],
	),
	appRoute(
		["my-documents/page.tsx", "MyDocumentsLoading"],
		["my-documents/page.tsx", "MyDocumentsContent"],
	),
	appRoute(
		["my-requests/page.tsx", "MyRequestsPageLoading"],
		["my-requests/page.tsx", "MyRequestsPageContent"],
		["my-requests/my-requests-client.tsx", "MyRequestsClient"],
	),
	appRoute(
		["payroll/work-balances/page.tsx", "PayrollWorkBalancesLoading"],
		["payroll/work-balances/work-balances-view.tsx", "WorkBalancesView"],
	),
	appRoute(
		["payroll/work-balances/[employeeId]/page.tsx", "PayrollWorkBalanceLoading"],
		["src/components/payroll/employee-balance-workspace.tsx", "EmployeeBalanceWorkspace"],
		["src/components/payroll/employee-balance-workspace.tsx", "EmployeeBalanceArrival"],
	),
	appRoute(
		["personnel-files/page.tsx", "PersonnelFilesLoading"],
		["src/components/personnel-file/personnel-files-workspace.tsx", "PersonnelFilesWorkspace"],
	),
	appRoute(
		["personnel-files/[employeeId]/page.tsx", "PersonnelFileLoading"],
		["src/components/personnel-file/employee-file-workspace.tsx", "EmployeeFileWorkspace"],
	),
	appRoute(
		["personnel-files/document-requests/page.tsx", "DocumentRequestsLoading"],
		["src/components/personnel-file/document-requests-workspace.tsx", "DocumentRequestsWorkspace"],
	),
	appRoute(
		["personnel-files/due-for-deletion/page.tsx", "DueForDeletionLoading"],
		["personnel-files/due-for-deletion/page.tsx", "DueForDeletionContent"],
	),
	appRoute(
		["personnel-files/payslip-batches/page.tsx", "PayslipBatchesLoading"],
		["personnel-files/payslip-batches/page.tsx", "PayslipBatchesContent"],
		["src/components/personnel-file/payslip-batches-scope.tsx", "PayslipBatchesScope"],
	),
	appRoute(
		["personnel-files/payslip-batches/[batchId]/page.tsx", "PayslipBatchLoading"],
		["personnel-files/payslip-batches/[batchId]/page.tsx", "PayslipBatchContent"],
	),
	appRoute(
		["personnel-files/sick-leave/page.tsx", "SickLeaveLoading"],
		["personnel-files/sick-leave/page.tsx", "SickLeaveContent"],
	),
	appRoute(
		["travel-expenses/page.tsx", "TravelExpensesPageLoading"],
		["travel-expenses/page.tsx", "TravelExpensesPageContent"],
		["src/components/travel-expenses/travel-expense-management.tsx", "TravelExpenseManagement"],
		["src/components/travel-expenses/travel-expense-management.tsx", "TravelExpenseWorkspace"],
	),
	// These two pages frame their fallback and content together.
	appRoute(
		["travel-expenses/[claimId]/page.tsx", "TravelExpenseClaimPage"],
		["travel-expenses/[claimId]/page.tsx", "TravelExpenseClaimPage"],
	),
	appRoute(
		["travel-expenses/finance/page.tsx", "TravelExpenseFinancePage"],
		["travel-expenses/finance/page.tsx", "TravelExpenseFinancePage"],
	),
	appRoute(
		["travel-expenses/reports/[reportId]/page.tsx", "TravelExpenseReportPage"],
		["travel-expenses/reports/[reportId]/page.tsx", "ReportContent"],
	),
	appRoute(
		["works-council/page.tsx", "WorksCouncilPageLoading"],
		["src/components/works-council/works-council-dashboard.tsx", "WorksCouncilDashboard"],
	),
];

const PAGE_WIDTH_CONTRACTS: readonly PageWidthContract[] = [
	...ENTERPRISE_AND_EXPORT_CONTRACTS,
	...OPERATIONAL_SETTINGS_CONTRACTS,
	...PEOPLE_SETTINGS_ROUTES,
	...LIST_AND_DETAIL_CONTRACTS,
	{
		// The fallback of the notifications layout's translation boundary (#2424).
		width: "page-standard",
		fallback: {
			file: "src/components/shells/neutral-page-loading.tsx",
			component: "NeutralPageLoading",
		},
		loaded: [{ file: `${APP_ROUTES}/notifications/page.tsx`, component: "NotificationsPage" }],
	},
	{
		width: "page-wide",
		fallback: { file: `${APP_ROUTES}/page.tsx`, component: "DashboardPageLoading" },
		loaded: [{ file: `${APP_ROUTES}/page.tsx`, component: "DashboardPageContent" }],
	},
	{
		width: "page-wide",
		fallback: { file: `${APP_ROUTES}/today/today-loading.tsx`, component: "TodayPageLoading" },
		loaded: [
			{ file: `${APP_ROUTES}/today/page.tsx`, component: "TodayPageContent" },
			{ file: `${APP_ROUTES}/today/today-briefing.tsx`, component: "TodayBriefing" },
		],
	},
	{
		width: "page-wide",
		fallback: {
			file: `${APP_ROUTES}/time-tracking/page.tsx`,
			component: "TimeTrackingPageLoading",
		},
		loaded: [
			{ file: `${APP_ROUTES}/time-tracking/regions.tsx`, component: "TimeTrackingPageContent" },
		],
	},
	{
		width: "page-wide",
		fallback: { file: `${APP_ROUTES}/analytics/layout.tsx`, component: "AnalyticsLayoutLoading" },
		loaded: [{ file: `${APP_ROUTES}/analytics/layout.tsx`, component: "AnalyticsLayoutContent" }],
	},
	{
		width: "page-wide",
		fallback: { file: `${APP_ROUTES}/payroll/page.tsx`, component: "PayrollPageLoading" },
		loaded: [
			{ file: `${APP_ROUTES}/payroll/page.tsx`, component: "PayrollPageContent" },
			{ file: `${APP_ROUTES}/payroll/payroll-failure-state.tsx`, component: "PayrollFailureState" },
			{
				file: "src/components/payroll/payroll-workspace.tsx",
				component: "PayrollWorkspaceContent",
			},
			{
				file: "src/components/payroll/payroll-closed-months-workspace.tsx",
				component: "PayrollClosedMonthsWorkspace",
			},
		],
	},
	{
		width: "page-canvas",
		fallback: { file: `${APP_ROUTES}/scheduling/loading.tsx`, component: "SchedulingPageLoading" },
		loaded: [{ file: `${APP_ROUTES}/scheduling/page.tsx`, component: "SchedulingPageContent" }],
	},
	{
		width: "page-standard",
		fallback: { file: `${SETTINGS_ROOT}/layout.tsx`, component: "SettingsLayout" },
		loaded: [
			...EMPLOYEE_DETAIL_STATES,
			...EMPLOYEE_LIST_STATES,
			TEAMS_PAGE,
			...TEAM_DETAIL_STATES,
			IDENTITY_SETUP,
			ALLOWANCES_VIEW,
			...ENTERPRISE_AND_EXPORT_CONTRACTS.flatMap(({ loaded }) => loaded),
			...OPERATIONAL_SETTINGS_CONTRACTS.flatMap(({ loaded }) => loaded),
			// Its header and body stream separately inside one frame.
			{ file: `${SETTINGS_ROOT}/work-diagnostics/page.tsx`, component: "WorkDiagnosticsPage" },
			// It has no fallback of its own.
			{ file: `${SETTINGS_ROOT}/report-share-links/page.tsx`, component: "ReportShareLinksPage" },
		],
	},
	{
		width: "page-standard",
		// Next also shows it before an employee opened from the list.
		fallback: { file: `${SETTINGS_ROOT}/employees/loading.tsx`, component: "EmployeesLoading" },
		loaded: [...EMPLOYEE_DETAIL_STATES, ...EMPLOYEE_LIST_STATES],
	},
	{
		width: "page-standard",
		fallback: {
			file: `${SETTINGS_ROOT}/employees/[employeeId]/page.tsx`,
			component: "EmployeeDetailPage",
		},
		loaded: EMPLOYEE_DETAIL_STATES,
	},
	{
		width: "page-standard",
		fallback: { file: `${SETTINGS_ROOT}/teams/[teamId]/page.tsx`, component: "TeamDetailPage" },
		loaded: TEAM_DETAIL_STATES,
	},
	{
		width: "page-standard",
		fallback: {
			file: `${SETTINGS_ROOT}/enterprise/identity-setup/page.tsx`,
			component: "EnterpriseIdentitySetupPage",
		},
		loaded: [IDENTITY_SETUP],
	},
	{
		width: "page-standard",
		fallback: {
			file: `${SETTINGS_ROOT}/vacation/employees/page.tsx`,
			component: "EmployeeAllowancesLoading",
		},
		loaded: [ALLOWANCES_VIEW],
	},
];

type QualityReviewedShellRoute = Extract<
	(typeof SHELL_WORK_QUEUE)[number],
	{ fallbackAriaLabel: string }
>;

type CrossFileResolvedShellRoute = Extract<
	(typeof SHELL_WORK_QUEUE)[number],
	{ resolvedComponentFile: string }
>;

const QUALITY_REVIEWED_SHELL_ROUTES = SHELL_WORK_QUEUE.filter(
	(route): route is QualityReviewedShellRoute => "fallbackAriaLabel" in route,
);

const CROSS_FILE_RESOLVED_SHELL_ROUTES = SHELL_WORK_QUEUE.filter(
	(route): route is CrossFileResolvedShellRoute => "resolvedComponentFile" in route,
);

function appPath(file: string): string {
	return join(APP_ROOT, file.replace(/^src\/app\//, ""));
}

function getFallbackSource(route: QualityReviewedShellRoute, routeSource: string): string {
	return "fallbackComponentFile" in route
		? readFileSync(appPath(route.fallbackComponentFile), "utf8")
		: routeSource;
}

function normalizeGlobPath(file: string): string {
	return file.replaceAll("\\", "/");
}

function maskComments(source: string): string {
	let result = "";
	let index = 0;
	let quote: '"' | "'" | "`" | undefined;

	while (index < source.length) {
		const character = source[index];
		const nextCharacter = source[index + 1];

		if (quote) {
			result += character;
			if (character === "\\") {
				index += 1;
				result += source[index] ?? "";
			} else if (character === quote) {
				quote = undefined;
			}
			index += 1;
			continue;
		}

		if (character === '"' || character === "'" || character === "`") {
			quote = character;
			result += character;
			index += 1;
			continue;
		}

		if (character === "/" && nextCharacter === "/") {
			result += "  ";
			index += 2;
			while (index < source.length && source[index] !== "\n") {
				result += " ";
				index += 1;
			}
			continue;
		}

		if (character === "/" && nextCharacter === "*") {
			result += "  ";
			index += 2;
			while (index < source.length) {
				if (source[index] === "*" && source[index + 1] === "/") {
					result += "  ";
					index += 2;
					break;
				}
				result += source[index] === "\n" ? "\n" : " ";
				index += 1;
			}
			continue;
		}

		result += character;
		index += 1;
	}

	return result;
}

function maskStrings(source: string): string {
	let result = "";
	let index = 0;

	while (index < source.length) {
		const quote = source[index];
		if (quote !== '"' && quote !== "'" && quote !== "`") {
			result += quote;
			index += 1;
			continue;
		}

		result += " ";
		index += 1;
		while (index < source.length) {
			const character = source[index];
			result += character === "\n" ? "\n" : " ";
			index += 1;
			if (character === "\\") {
				result += source[index] === "\n" ? "\n" : " ";
				index += 1;
			} else if (character === quote) {
				break;
			}
		}
	}

	return result;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasImportedConnectionCall(source: string): boolean {
	const sourceWithoutComments = maskComments(source);
	const localIdentifiers: string[] = [];
	const namedNextServerImport = /\bimport\s*\{([^}]*)\}\s*from\s*(["'])next\/server\2/g;

	for (const match of sourceWithoutComments.matchAll(namedNextServerImport)) {
		for (const specifier of match[1].split(",")) {
			const connectionImport = specifier.match(/^\s*connection(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/);
			if (connectionImport) {
				localIdentifiers.push(connectionImport[1] ?? "connection");
			}
		}
	}

	const callableSource = maskStrings(sourceWithoutComments);
	return localIdentifiers.some((identifier) =>
		new RegExp(`(?<![\\w$.])${escapeRegExp(identifier)}\\s*\\(`).test(callableSource),
	);
}

function findJsxOpeningTagEnd(source: string, start: number): number | undefined {
	// Type arguments, as in `<Page<Tab> title="…">`, do not end the tag.
	const typedOpening = /<[A-Za-z][\w.]*<[^<>]*(?:<[^<>]*>[^<>]*)*>/y;
	typedOpening.lastIndex = start;
	const attributesStart = start + (typedOpening.exec(source)?.[0].length ?? 0);
	let braceDepth = 0;

	for (let index = attributesStart; index < source.length; index += 1) {
		if (source[index] === "{") {
			braceDepth += 1;
		} else if (source[index] === "}") {
			braceDepth -= 1;
		} else if (source[index] === ">" && braceDepth === 0) {
			return index + 1;
		}
	}

	return undefined;
}

function findMatchingSuspenseClose(source: string, openingTagEnd: number): number | undefined {
	const suspenseTag = /<\/?Suspense\b/g;
	suspenseTag.lastIndex = openingTagEnd;
	let depth = 1;

	for (const match of source.matchAll(suspenseTag)) {
		if (match[0].startsWith("</")) {
			depth -= 1;
			if (depth === 0) {
				return match.index;
			}
		} else {
			depth += 1;
		}
	}

	return undefined;
}

function findNamedFunctionBody(source: string, functionName: string): string | undefined {
	const searchableSource = maskStrings(maskComments(source));
	const declarationPattern = new RegExp(
		`\\bfunction\\s+${escapeRegExp(functionName)}\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*(?::[^{};]*)?\\{`,
	);
	const declaration = declarationPattern.exec(searchableSource);

	if (!declaration) return undefined;

	const openingBrace = declaration.index + declaration[0].lastIndexOf("{");
	let depth = 1;

	for (let index = openingBrace + 1; index < searchableSource.length; index += 1) {
		if (searchableSource[index] === "{") {
			depth += 1;
		} else if (searchableSource[index] === "}") {
			depth -= 1;
			if (depth === 0) {
				return source.slice(openingBrace + 1, index);
			}
		}
	}

	return undefined;
}

function hasFocusedSuspenseBoundary(
	source: string,
	{ fallbackComponent, contentComponent }: { fallbackComponent: string; contentComponent: string },
): boolean {
	const searchableSource = maskStrings(maskComments(source));
	const suspenseOpening = /<Suspense\b/g;
	const fallbackPattern = new RegExp(
		`\\bfallback\\s*=\\s*\\{\\s*<${escapeRegExp(fallbackComponent)}\\s*\\/>\\s*\\}`,
	);
	const contentPattern = new RegExp(`<${escapeRegExp(contentComponent)}\\b`);

	for (const match of searchableSource.matchAll(suspenseOpening)) {
		const openingTagEnd = findJsxOpeningTagEnd(searchableSource, match.index);
		if (!openingTagEnd) continue;

		const openingTag = searchableSource.slice(match.index, openingTagEnd);
		if (!fallbackPattern.test(openingTag)) continue;

		const closingTagStart = findMatchingSuspenseClose(searchableSource, openingTagEnd);
		if (!closingTagStart) continue;

		if (contentPattern.test(searchableSource.slice(openingTagEnd, closingTagStart))) {
			return true;
		}
	}

	return false;
}

function hasDefaultExportFocusedSuspenseBoundary(
	source: string,
	boundary: { fallbackComponent: string; contentComponent: string },
): boolean {
	const searchableSource = maskStrings(maskComments(source));
	const defaultExport = searchableSource.match(
		/\bexport\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
	);
	const defaultExportBody = defaultExport
		? findNamedFunctionBody(source, defaultExport[1])
		: undefined;

	return defaultExportBody ? hasFocusedSuspenseBoundary(defaultExportBody, boundary) : false;
}

function hasSynchronousDefaultExport(source: string): boolean {
	const searchableSource = maskStrings(maskComments(source));

	return /\bexport\s+default\s+function\s+[A-Za-z_$][\w$]*\s*\(/.test(searchableSource);
}

function hasExpectedLoadingFrame(
	source: string,
	{
		fallbackComponent,
		fallbackAriaLabel,
		expectedOuterFrameClass,
		fallbackNestedSkeletonComponent,
		fallbackStatusRegionClass,
	}: {
		fallbackComponent: string;
		fallbackAriaLabel: string;
		expectedOuterFrameClass: string;
		fallbackNestedSkeletonComponent?: string;
		/**
		 * The labelled status region when it sits inside the outer frame, below a
		 * page heading that stays visible while the content loads.
		 */
		fallbackStatusRegionClass?: string;
	},
): boolean {
	// The client region renders the same native frame and translates its label;
	// as a div it is a status region unless it says otherwise.
	source = source.replace(
		/<LoadingRegion\b([^>]*)>/gs,
		(_match, attributes: string) =>
			`<div${/\b(?:role|as)=/.test(attributes) ? "" : ' role="status"'}${attributes.replace(/label=\{\{\s*labelKey:\s*"[^"]+",\s*labelDefault:\s*("[^"]+")[,\s]*\}\}/g, "aria-label=$1")}>`,
	);
	source = source.replace(
		/label=\{\{\s*labelKey:\s*"[^"]+",\s*labelDefault:\s*("[^"]+")[,\s]*\}\}/g,
		"label=$1",
	);
	const fallbackBody = findNamedFunctionBody(source, fallbackComponent);
	const sharedSkeleton = fallbackBody?.match(
		/<SettingsPageSkeleton\s+(?:(measure)\s+|(width="standard")\s+)?label="([^"]+)"\s*\/>/,
	);
	if (sharedSkeleton) {
		const markup = renderToStaticMarkup(
			createElement(
				TolgeeProvider,
				{ tolgee: createTestTolgee() },
				createElement(SettingsPageSkeleton, {
					label: sharedSkeleton[3],
					measure: Boolean(sharedSkeleton[1]),
					width: sharedSkeleton[2] ? "standard" : undefined,
				}),
			),
		);
		const outerFrame = markup.match(/^<div\b[^>]*>/)?.[0] ?? "";
		// A measured skeleton puts the status region inside the page frame.
		const statusRegion = markup.match(/<div\b[^>]*role="status"[^>]*>/)?.[0] ?? "";
		const placeholders = [...markup.matchAll(/<div\b[^>]*data-slot="skeleton"[^>]*>/g)];
		return (
			outerFrame.includes(`class="${expectedOuterFrameClass}"`) &&
			(sharedSkeleton[1] ? statusRegion.includes("page-measure") : outerFrame === statusRegion) &&
			statusRegion.includes(`aria-label="${fallbackAriaLabel}"`) &&
			placeholders.length > 0 &&
			placeholders.every(([placeholder]) => placeholder.includes('aria-hidden="true"'))
		);
	}
	const outerElement = fallbackBody?.match(/<div\b[^>]*>/)?.[0];

	if (!fallbackBody || !outerElement) return false;

	const statusElement = fallbackStatusRegionClass
		? fallbackBody.match(/<div\b[^>]*role="status"[^>]*>/)?.[0]
		: outerElement;
	if (
		!statusElement ||
		(fallbackStatusRegionClass &&
			!statusElement.includes(`className="${fallbackStatusRegionClass}"`))
	) {
		return false;
	}

	const skeletons = [...fallbackBody.matchAll(/<Skeleton\b[^>]*>/g)];
	const hasHiddenSkeletonContent = fallbackNestedSkeletonComponent
		? new RegExp(
				`<${escapeRegExp(fallbackNestedSkeletonComponent)}\\b[^>]*aria-hidden="true"[^>]*/>`,
			).test(fallbackBody)
		: skeletons.length > 0 &&
			skeletons.every(([skeleton]) => skeleton.includes('aria-hidden="true"'));

	return (
		outerElement.includes(`className="${expectedOuterFrameClass}"`) &&
		statusElement.includes('role="status"') &&
		statusElement.includes(`aria-label="${fallbackAriaLabel}"`) &&
		hasHiddenSkeletonContent
	);
}

function hasExpectedNestedSkeletonGeometry(
	routeSource: string,
	nestedSource: string,
	{
		fallbackComponent,
		fallbackNestedSkeletonComponent,
		fallbackNestedSkeletonItems,
	}: {
		fallbackComponent: string;
		fallbackNestedSkeletonComponent: string;
		fallbackNestedSkeletonItems: number;
	},
): boolean {
	const fallbackBody = findNamedFunctionBody(routeSource, fallbackComponent);
	const nestedItemCount = nestedSource.match(
		/const\s+WIDGET_SKELETON_KEYS\s*=\s*Array\.from\(\s*\{\s*length:\s*(\d+)\s*\}/,
	)?.[1];

	return (
		fallbackBody?.includes(`<${fallbackNestedSkeletonComponent}`) === true &&
		Number(nestedItemCount) === fallbackNestedSkeletonItems
	);
}

function hasExpectedMappedLoadingGeometry(
	source: string,
	fallbackComponent: string,
	groups: readonly {
		component?: string;
		keyArray: string;
		itemCount: number;
		frameClass: string;
	}[],
): boolean {
	const fallbackBody = findNamedFunctionBody(source, fallbackComponent);
	if (!fallbackBody) return false;

	return groups.every(({ component, keyArray, itemCount, frameClass }) => {
		if (
			component &&
			!new RegExp(`<${escapeRegExp(component)}\\b`).test(maskStrings(maskComments(fallbackBody)))
		) {
			return false;
		}

		const geometryBody = findNamedFunctionBody(source, component ?? fallbackComponent);
		if (!geometryBody) return false;
		const keyArrayPattern = new RegExp(
			`const\\s+${escapeRegExp(keyArray)}\\s*=\\s*\\[([^\\]]*)\\]`,
		);
		const arrayBody = source.match(keyArrayPattern)?.[1];
		const keys = arrayBody?.match(/["'][^"']+["']/g) ?? [];

		return (
			keys.length === itemCount &&
			geometryBody.includes(`className="${frameClass}"`) &&
			geometryBody.includes(`${keyArray}.map`)
		);
	});
}

function hasExpectedResolvedOuterFrame(
	source: string,
	{
		resolvedComponent,
		resolvedOuterFrameClass,
	}: {
		resolvedComponent: string;
		resolvedOuterFrameClass: string;
	},
): boolean {
	const resolvedBody = findNamedFunctionBody(source, resolvedComponent);
	const outerElement = resolvedBody?.match(/<div\b[^>]*>/)?.[0];

	return outerElement?.includes(`className="${resolvedOuterFrameClass}"`) ?? false;
}

/** An opening tag without its `{...}` values, so nested elements do not count. */
function withoutExpressions(openingTag: string): string {
	let depth = 0;
	return [...openingTag]
		.filter((character) => {
			if (character === "{") depth += 1;
			if (character === "}") {
				depth -= 1;
				return false;
			}
			return depth === 0;
		})
		.join("");
}

/**
 * Every page width a component's states use: its own frames and those of the shared
 * settings page and skeleton. A component that renders no frame itself has none.
 */
function pageWidthsOf(source: string, component: string): string[] {
	const body = maskComments(findNamedFunctionBody(source, component) ?? "");
	const ownFrames = [
		...body.matchAll(
			/(?<![\w/.-])page-(?:standard|wide|canvas|frame-full|frame|measure)(?![\w-])/g,
		),
	].map(([frame]) => frame);
	const sharedFrames = [
		...body.matchAll(/<(?:SettingsTabbedPage|SettingsPageSkeleton|SettingsContentLoading)\b/g),
	]
		.map(({ index }) => body.slice(index, findJsxOpeningTagEnd(body, index)))
		.filter((openingTag) => !/^<SettingsPageSkeleton\b[\s\S]*\sframed=\{false\}/.test(openingTag))
		.map((openingTag) =>
			/\swidth="standard"/.test(withoutExpressions(openingTag)) ? "page-standard" : "page-frame",
		);
	// Without a `frame`, whose class counts as an own frame, it uses the standard width.
	const neutralFrames = [...body.matchAll(/<NeutralPageLoading\s*\/>/g)].map(() => "page-standard");
	return [...new Set([...ownFrames, ...sharedFrames, ...neutralFrames])].sort();
}

/** The app route layouts with a translation boundary, each with the pages it is nearest to. */
function translationBoundaryLayouts() {
	const files = (pattern: string) =>
		globSync(pattern, { cwd: join(APP_ROOT, "[locale]/(app)") }).map(normalizeGlobPath);
	const read = (file: string) => readFileSync(join(APP_ROOT, "[locale]/(app)", file), "utf8");
	const layouts = files("**/layout.tsx")
		.map((file) => ({ file, directory: file.replace(/layout\.tsx$/, ""), source: read(file) }))
		.filter(({ source }) => source.includes("<RouteTranslationBoundary"));
	const pages = files("**/page.tsx").map((file) => ({ file, source: read(file) }));
	return layouts.map((layout) => ({
		...layout,
		fallback:
			layout.source.match(/<RouteTranslationBoundary\b[^>]*?fallback=\{(<[\s\S]*?\/>)\}/)?.[1] ??
			"",
		pages: pages.filter(
			({ file }) =>
				file.startsWith(layout.directory) &&
				!layouts.some(
					({ directory }) =>
						directory.length > layout.directory.length && file.startsWith(directory),
				),
		),
	}));
}

function expectedOuterFrameClass(route: QualityReviewedShellRoute): string {
	return "resolvedOuterFrameClass" in route
		? route.resolvedOuterFrameClass
		: route.fallbackFrameClass;
}

describe("connection call source detection", () => {
	it.each([
		['import { connection } from "next/server"; await connection();', true],
		['import { connection as waitForRequest } from "next/server"; await waitForRequest();', true],
		['import { connection } from "next/server"; // connection()\nreturn null;', false],
		['import { connection } from "next/server"; database.connection();', false],
		['import { connection } from "next/server"; const text = "connection()";', false],
		['import { connection } from "next/server"; return null;', false],
		["await connection();", false],
	])("detects only an imported direct call in %#", (source, expected) => {
		expect(hasImportedConnectionCall(source)).toBe(expected);
	});

	it("normalizes platform-specific glob separators", () => {
		expect(normalizeGlobPath("[locale]\\(app)\\page.tsx")).toBe("[locale]/(app)/page.tsx");
	});
});

describe("focused Suspense boundary detection", () => {
	const boundary = {
		fallbackComponent: "RouteLoading",
		contentComponent: "RouteContent",
	};

	it("accepts a named fallback wrapping the expected content", () => {
		expect(
			hasFocusedSuspenseBoundary(
				"<Suspense fallback={<RouteLoading />}><RouteContent /></Suspense>",
				boundary,
			),
		).toBe(true);
	});

	it("requires the focused boundary to be returned by the default export", () => {
		expect(
			hasDefaultExportFocusedSuspenseBoundary(
				"export default function Page() { return <Suspense fallback={<RouteLoading />}><RouteContent /></Suspense>; }",
				boundary,
			),
		).toBe(true);
	});

	it("rejects a focused boundary disconnected from the default export", () => {
		const source = `
			function Disconnected() {
				return <Suspense fallback={<RouteLoading />}><RouteContent /></Suspense>;
			}
			export default function Page() { return <Other />; }
		`;

		expect(hasFocusedSuspenseBoundary(source, boundary)).toBe(true);
		expect(hasDefaultExportFocusedSuspenseBoundary(source, boundary)).toBe(false);
	});

	it.each([
		"<Suspense fallback={<><RouteLoading /></>}><RouteContent /></Suspense>",
		"<Suspense><Other /></Suspense><div fallback={<RouteLoading />}><RouteContent /></div>",
		"<Suspense fallback={null}><RouteContent /></Suspense>",
		"<Suspense fallback={<RouteLoading />}><Other /></Suspense><RouteContent />",
	])("rejects an invalid boundary in %#", (source) => {
		expect(hasFocusedSuspenseBoundary(source, boundary)).toBe(false);
	});
});

describe("loading frame alignment", () => {
	it("rejects a fallback frame that differs from the resolved component frame", () => {
		const fallbackSource = `
			function RouteLoading() {
				return <div className="declared-frame" role="status" aria-label="Loading route"><Skeleton aria-hidden="true" /></div>;
			}
		`;
		const resolvedSource = `
			function RouteContent() {
				return <div className="resolved-frame">Content</div>;
			}
		`;

		expect(
			hasExpectedResolvedOuterFrame(resolvedSource, {
				resolvedComponent: "RouteContent",
				resolvedOuterFrameClass: "resolved-frame",
			}),
		).toBe(true);
		expect(
			hasExpectedLoadingFrame(fallbackSource, {
				fallbackComponent: "RouteLoading",
				fallbackAriaLabel: "Loading route",
				expectedOuterFrameClass: "resolved-frame",
			}),
		).toBe(false);
	});

	it("rejects mapped loading geometry with the wrong item count", () => {
		const source = `
			const SUMMARY_KEYS = ["one", "two"] as const;
			function RouteLoading() {
				return <div className="summary-grid">{SUMMARY_KEYS.map((key) => <Skeleton key={key} />)}</div>;
			}
		`;

		expect(
			hasExpectedMappedLoadingGeometry(source, "RouteLoading", [
				{
					keyArray: "SUMMARY_KEYS",
					itemCount: 3,
					frameClass: "summary-grid",
				},
			]),
		).toBe(false);
	});

	it("rejects dead nested geometry that is not rendered by the reachable fallback", () => {
		const source = `
			const SUMMARY_KEYS = ["one", "two"] as const;
			function DeadSummaryLoading() {
				return <div className="summary-grid">{SUMMARY_KEYS.map((key) => <Skeleton key={key} />)}</div>;
			}
			function RouteLoading() {
				return <DifferentLoading />;
			}
			export default function Page() {
				return <Suspense fallback={<RouteLoading />}><RouteContent /></Suspense>;
			}
		`;

		expect(
			hasDefaultExportFocusedSuspenseBoundary(source, {
				fallbackComponent: "RouteLoading",
				contentComponent: "RouteContent",
			}),
		).toBe(true);
		expect(
			hasExpectedMappedLoadingGeometry(source, "RouteLoading", [
				{
					component: "DeadSummaryLoading",
					keyArray: "SUMMARY_KEYS",
					itemCount: 2,
					frameClass: "summary-grid",
				},
			]),
		).toBe(false);
	});
});

describe("page width alignment", () => {
	const loading = (className: string) =>
		`function RouteLoading() { return <div className="${className} flex-1" role="status" aria-label="Loading route"><Skeleton aria-hidden="true" /></div>; }`;

	it("reads the same width from a fallback and its loaded page", () => {
		const loaded = `function RouteContent() { return <div className="page-standard flex-1">Content</div>; }`;

		expect(pageWidthsOf(loading("page-standard"), "RouteLoading")).toEqual(["page-standard"]);
		expect(pageWidthsOf(loaded, "RouteContent")).toEqual(["page-standard"]);
		expect(pageWidthsOf(loading("page-wide"), "RouteLoading")).toEqual(["page-wide"]);
	});

	it("reports every width when one state of a page differs", () => {
		const loaded = `function RouteContent() {
			if (missing) return <div className="page-frame"><div className="page-measure">Missing</div></div>;
			return <SettingsTabbedPage title={t("a", "b")} width="standard" tabs={tabs} />;
		}`;

		expect(pageWidthsOf(loaded, "RouteContent")).toEqual([
			"page-frame",
			"page-measure",
			"page-standard",
		]);
	});

	it("reads the width option of the shared settings page and skeleton", () => {
		const page = (props: string) =>
			`function Route() { return <SettingsTabbedPage ${props} tabs={[{ panel: <A width="standard" /> }]} />; }`;

		expect(pageWidthsOf(page('width="standard"'), "Route")).toEqual(["page-standard"]);
		expect(pageWidthsOf(page("measure"), "Route")).toEqual(["page-frame"]);
		expect(
			pageWidthsOf(
				page('width="standard"').replace("SettingsTabbedPage", "SettingsTabbedPage<HubTab>"),
				"Route",
			),
		).toEqual(["page-standard"]);
	});

	it("ignores a skeleton that renders inside the caller's frame", () => {
		const source = `function RouteLoading() { return <div className="page-standard"><SettingsPageSkeleton label="Loading" framed={false} /></div>; }`;

		expect(pageWidthsOf(source, "RouteLoading")).toEqual(["page-standard"]);
	});

	it("still counts a tabbed page whose panel holds an unframed skeleton", () => {
		const source = `function Route() { return <SettingsTabbedPage tabs={[{ panel: <SettingsPageSkeleton framed={false} /> }]} />; }`;

		expect(pageWidthsOf(source, "Route")).toEqual(["page-frame"]);
	});

	it("finds no width in a missing component or one that renders no frame", () => {
		expect(pageWidthsOf(loading("page-standard"), "Other")).toEqual([]);
		expect(pageWidthsOf("function Route() { return <Client />; }", "Route")).toEqual([]);
	});

	it("renders the shared skeleton at the standard width", () => {
		const source = `function RouteLoading() { return <SettingsPageSkeleton width="standard" label="Loading route" />; }`;
		const frame = {
			fallbackComponent: "RouteLoading",
			fallbackAriaLabel: "Loading route",
			expectedOuterFrameClass: "page-standard flex flex-1 flex-col gap-6",
		};

		expect(hasExpectedLoadingFrame(source, frame)).toBe(true);
		expect(hasExpectedLoadingFrame(source.replace('width="standard" ', ""), frame)).toBe(false);
	});

	it("keeps every fallback at the width of the pages that replace it", () => {
		for (const { width, fallback, loaded } of PAGE_WIDTH_CONTRACTS) {
			for (const { file, component } of [fallback, ...loaded]) {
				const source = readFileSync(join(APP_ROOT, "../..", file), "utf8");
				expect(pageWidthsOf(source, component), `${component} in ${file}`).toEqual([width]);
			}
		}
	});
});

describe("translation boundary fallbacks", () => {
	it("gives each boundary a fallback at the width of its pages (#2424)", () => {
		const layouts = translationBoundaryLayouts();
		expect(layouts.length).toBeGreaterThan(50);
		for (const { file, fallback, pages } of layouts) {
			expect(fallback, file).not.toBe("");
			// Everything under settings is standard, also while a page still has an old width.
			if (file.startsWith("settings/")) {
				if (file !== "settings/layout.tsx")
					expect(fallback, file).toBe('<SettingsContentLoading width="standard" />');
				continue;
			}
			// It covers two widths, so payroll-loading.test.tsx checks it.
			if (file === "payroll/layout.tsx") continue;
			const [width] = pageWidthsOf(`function Fallback() { return ${fallback}; }`, "Fallback");
			for (const page of pages) {
				const widths = page.source.match(
					/(?<![\w/.-])page-(?:standard|wide|canvas|frame)(?![\w-])/g,
				);
				for (const loaded of widths ?? []) expect(loaded, `${page.file} below ${file}`).toBe(width);
			}
		}
	});
});

describe("API key loading states", () => {
	it("does not show the list's loading state before a key's details", () => {
		// A `loading.tsx` beside the list would also cover the `[keyId]` route below it.
		expect(existsSync(appPath(`${SETTINGS_ROOT}/enterprise/api-keys/loading.tsx`))).toBe(false);
	});
});

describe("App Router connection escape hatches", () => {
	it("keeps the pending inventory empty and the retained inventory exact", () => {
		expect(PENDING_CONNECTION_FILES).toHaveLength(0);
		expect(REVIEWED_RETAINED_CONNECTION_FILES).toHaveLength(21);
	});

	it("matches the reviewed and pending page/layout inventory exactly", () => {
		const actualFiles = globSync("**/{page,layout}.tsx", { cwd: APP_ROOT })
			.filter((file) => hasImportedConnectionCall(readFileSync(join(APP_ROOT, file), "utf8")))
			.map((file) => `src/app/${normalizeGlobPath(file)}`)
			.sort();
		const retainedFiles = [...REVIEWED_RETAINED_CONNECTION_FILES].sort();
		const pendingFiles = [...PENDING_CONNECTION_FILES].sort();
		const overlap = retainedFiles.filter((file) => pendingFiles.includes(file));

		expect(overlap).toEqual([]);
		expect([...retainedFiles, ...pendingFiles].sort()).toEqual(actualFiles);
	});

	it("keeps the onboarding clock behind a request boundary and parent Suspense", () => {
		const source = readFileSync(
			appPath("src/app/[locale]/onboarding/organization/page.tsx"),
			"utf8",
		).replace(/\r\n/g, "\n");
		const layoutSource = readFileSync(appPath("src/app/[locale]/onboarding/layout.tsx"), "utf8");

		expect(hasImportedConnectionCall(source)).toBe(true);
		expect(findNamedFunctionBody(source, "OrganizationPage")).toContain(
			"await connection();\n\tconst trackingSuggestedAt = systemClock.nowInstant().toString();",
		);
		expect(
			hasDefaultExportFocusedSuspenseBoundary(layoutSource, {
				fallbackComponent: "OnboardingLayoutLoading",
				contentComponent: "OnboardingLayoutContent",
			}),
		).toBe(true);
	});

	it("lists only files that exist", () => {
		for (const file of [...REVIEWED_RETAINED_CONNECTION_FILES, ...PENDING_CONNECTION_FILES]) {
			expect(existsSync(appPath(file)), file).toBe(true);
		}
	});

	it.each(REVIEWED_RETAINED_CONNECTION_BOUNDARIES)(
		"keeps an approved reachable request boundary in $file",
		(boundary) => {
			const source = readFileSync(appPath(boundary.file), "utf8").replace(/\r\n/g, "\n");
			const contentBody = findNamedFunctionBody(source, boundary.contentComponent);
			const reasonAndOperation = `// ${boundary.reason}\n\tawait connection();\n\t${boundary.operation}`;

			expect(APPROVED_CONNECTION_REASON_CATEGORIES.has(boundary.reasonCategory)).toBe(true);
			expect(hasImportedConnectionCall(source), boundary.file).toBe(true);
			expect(contentBody, boundary.file).toContain(reasonAndOperation);
			if ("authorizationOperation" in boundary) {
				expect(contentBody, boundary.file).toContain(boundary.authorizationOperation);
				expect(contentBody?.indexOf(boundary.authorizationOperation)).toBeLessThan(
					contentBody?.indexOf(reasonAndOperation) ?? -1,
				);
			}
			if ("coordinatorComponent" in boundary) {
				const coordinatorBody = findNamedFunctionBody(source, boundary.coordinatorComponent);
				expect(
					hasDefaultExportFocusedSuspenseBoundary(source, {
						fallbackComponent: boundary.coordinatorFallbackComponent,
						contentComponent: boundary.coordinatorComponent,
					}),
					boundary.file,
				).toBe(true);
				expect(
					coordinatorBody ? hasFocusedSuspenseBoundary(coordinatorBody, boundary) : false,
					boundary.file,
				).toBe(true);
			} else {
				expect(hasDefaultExportFocusedSuspenseBoundary(source, boundary), boundary.file).toBe(true);
			}
		},
	);
});

describe("low-risk route streaming boundaries", () => {
	it("registers every shell work queue route exactly once", () => {
		const workQueueFiles = SHELL_WORK_QUEUE.map(({ file }) => file);

		// 59 since `/settings/compliance` became a redirect to the Approval inbox (#1977).
		expect(workQueueFiles).toHaveLength(59);
		expect(new Set(workQueueFiles).size).toBe(workQueueFiles.length);
	});

	it.each(SHELL_WORK_QUEUE)("keeps a focused Suspense fallback in $file", (route) => {
		const { file } = route;
		const source = readFileSync(appPath(file), "utf8");

		expect(hasFocusedSuspenseBoundary(source, route), file).toBe(true);
	});

	it.each(QUALITY_REVIEWED_SHELL_ROUTES)(
		"keeps an aligned accessible loading frame in $file",
		(route) => {
			const source = readFileSync(appPath(route.file), "utf8");
			const fallbackSource = getFallbackSource(route, source);

			expect(hasDefaultExportFocusedSuspenseBoundary(source, route), route.file).toBe(true);
			expect(
				hasExpectedLoadingFrame(fallbackSource, {
					...route,
					expectedOuterFrameClass: expectedOuterFrameClass(route),
				}),
				route.file,
			).toBe(true);
		},
	);

	it.each(CROSS_FILE_RESOLVED_SHELL_ROUTES)(
		"derives the fallback frame from resolved content in $file",
		(route) => {
			const resolvedSource = readFileSync(appPath(route.resolvedComponentFile), "utf8");

			expect(
				hasExpectedResolvedOuterFrame(resolvedSource, route),
				route.resolvedComponentFile,
			).toBe(true);
		},
	);

	it.each(SHELL_WORK_QUEUE.filter((route) => "fallbackNestedSkeletonComponent" in route))(
		"reuses the reviewed feature skeleton geometry in $file",
		(route) => {
			const source = readFileSync(appPath(route.file), "utf8");
			const nestedSource = readFileSync(
				join(APP_ROOT, "../..", route.fallbackNestedSkeletonFile),
				"utf8",
			);

			expect(hasExpectedNestedSkeletonGeometry(source, nestedSource, route), route.file).toBe(true);
		},
	);

	it.each(SHELL_WORK_QUEUE.filter((route) => "fallbackGeometryGroups" in route))(
		"keeps meaningful loading geometry in $file",
		(route) => {
			const source = readFileSync(appPath(route.file), "utf8");
			const fallbackSource =
				"fallbackComponentFile" in route
					? readFileSync(appPath(route.fallbackComponentFile), "utf8")
					: source;

			expect(
				hasExpectedMappedLoadingGeometry(
					fallbackSource,
					route.fallbackComponent,
					route.fallbackGeometryGroups,
				),
				route.file,
			).toBe(true);
		},
	);

	it.each(CROSS_FILE_RESOLVED_SHELL_ROUTES.filter((route) => "fallbackGeometryGroups" in route))(
		"loads $file in the columns and section order of the loaded page",
		(route) => {
			const loaded = findNamedFunctionBody(
				readFileSync(appPath(route.resolvedComponentFile), "utf8"),
				route.resolvedComponent,
			);
			const fallback = findNamedFunctionBody(
				readFileSync(appPath(route.fallbackComponentFile), "utf8"),
				route.fallbackComponent,
			);

			for (const body of [fallback, loaded]) {
				const positions = route.fallbackGeometryGroups.map(
					({ frameClass }) => body?.indexOf(`className="${frameClass}"`) ?? -1,
				);
				expect(positions).not.toContain(-1);
				expect(positions).toEqual(positions.toSorted((first, second) => first - second));
			}
		},
	);

	it.each(
		SHELL_WORK_QUEUE.filter(
			(route) =>
				"requiresSynchronousDefaultExport" in route && route.requiresSynchronousDefaultExport,
		),
	)("keeps request reads behind the default export boundary in $file", (route) => {
		const source = readFileSync(appPath(route.file), "utf8");

		expect(hasSynchronousDefaultExport(source), route.file).toBe(true);
	});
});
