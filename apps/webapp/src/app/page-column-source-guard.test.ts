import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "@/test/route-page-frames";

/**
 * Page content lays out its columns by the width of a container, not of the screen, because the
 * navigation takes a varying share of it (docs/refs/ux-language.md, "Page widths"). Dialogs, panels
 * and pages without the app navigation have no `main` container and may use the screen.
 */
const PAGE_CONTENT = [
	"src/app/[locale]/(app)/approvals/inbox/components/approval-fast-lanes.tsx",
	"src/app/[locale]/(app)/approvals/inbox/components/approval-inbox-page-header.tsx",
	"src/app/[locale]/(app)/approvals/inbox/components/approval-inbox-table.tsx",
	"src/app/[locale]/(app)/approvals/inbox/components/approval-inbox-toolbar.tsx",
	"src/app/[locale]/(app)/my-requests/my-requests-client.tsx",
	"src/app/[locale]/(app)/settings/employees/employees-page-client.tsx",
	"src/app/[locale]/(app)/settings/statistics/statistics-groups.tsx",
	"src/app/[locale]/(app)/team/absences/team-absence-year-calendar.tsx",
	"src/app/[locale]/(app)/team/absences/team-absences-table.tsx",
	"src/app/[locale]/(app)/works-council/page.tsx",
	"src/components/billable-time/accounting/tax-treatment-fields.tsx",
	"src/components/contractor-statements/contractor-statement-export.tsx",
	"src/components/data-table-server/data-table-toolbar.tsx",
	"src/components/driving-licence/original-check-form.tsx",
	"src/components/equipment/equipment-loading.tsx",
	"src/components/organization/invite-code-management.tsx",
	"src/components/organization/organization-tracking-impact.tsx",
	"src/components/organization/pending-members-card.tsx",
	"src/components/settings/access-grants/grant-editor.tsx",
	"src/components/settings/assigned-locations/assignment-list-card.tsx",
	"src/components/settings/contracts/contractor-details-form.tsx",
	"src/components/settings/contracts/contractor-terms-form.tsx",
	"src/components/settings/custom-fields/custom-field-values-section.tsx",
	"src/components/settings/custom-fields/tracked-custom-field-input.tsx",
	"src/components/settings/emergency-contacts/emergency-contacts-card.tsx",
	"src/components/settings/emergency-contacts/emergency-contacts-form.tsx",
	"src/components/settings/employees/apprentice-release-card.tsx",
	"src/components/settings/enterprise/identity-setup-steps.tsx",
	"src/components/settings/enterprise/scim/scim-credential-list.tsx",
	"src/components/settings/enterprise/sso-provider-list-card.tsx",
	"src/components/settings/kiosk/employee-kiosk-badge-section.tsx",
	"src/components/settings/kiosk/employee-kiosk-card.tsx",
	"src/components/settings/kiosk/kiosk-fob-remove-controls.tsx",
	"src/components/settings/payroll-export/export-form.tsx",
	"src/components/settings/payroll-readiness/payroll-readiness-dashboard.tsx",
	"src/components/settings/work-balance-recalculation-card.tsx",
	"src/components/statutory/on-call/on-call-reference-breakdown.tsx",
	"src/components/travel-expenses/expense-history.tsx",
	"src/components/travel-expenses/report/allowance-override-notice.tsx",
	"src/components/travel-expenses/report/conversion-summary.tsx",
	"src/components/travel-expenses/report/expense-project-line.tsx",
	"src/components/travel-expenses/report/per-diem-day-location.tsx",
	"src/components/travel-expenses/report/per-diem-item-fields.tsx",
	"src/components/travel-expenses/report/receipt-attachments.tsx",
	"src/components/travel-expenses/report/trip-destinations-field.tsx",
	"src/components/work-balance/balance-adjustment-history.tsx",
	"src/components/works-council/works-council-dashboard.tsx",
];

const SCREEN_COLUMNS =
	/(?<![\w@/-])(?:sm|md|lg|xl|2xl):(?:grid-cols|col-span|col-start|row-span|flex-row)[^\s"'`]*/g;

describe("page content columns", () => {
	it.each(PAGE_CONTENT)("%s does not follow the screen width", (file) => {
		const source = stripComments(readFileSync(join(process.cwd(), file), "utf8"));
		expect(source.match(SCREEN_COLUMNS) ?? []).toEqual([]);
	});
});
