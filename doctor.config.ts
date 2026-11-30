import type { ReactDoctorConfig } from "react-doctor/api";

export default {
	supplyChain: {
		minScore: 0.46,
	},
	ignore: {
		files: [".tmp/**"],
		rules: [
			"react-doctor/nextjs-no-img-element",
			"react-doctor/server-auth-actions",
			"react-doctor/unused-dependency",
			"react-doctor/unused-dev-dependency",
		],
		overrides: [
			{
				// Four table headings belong to different domains (vacation vs invoice drafts).
				// Assignment target selects have different fields, translations and downstream policy controls.
				// Their structural resemblance is incidental, not one shared component contract.
				files: [
					"**/components/settings/vacation/proration-notice.tsx",
					"**/components/settings/vehicle-use/vehicle-use-settings.tsx",
					// API key and audit package tables share a 7-column header shape, not columns or domain.
					"**/components/enterprise/api-key-page-client.tsx",
					"**/components/settings/audit-export/audit-packages-table.tsx",
					// Kiosk devices and missing driving details share a 5-column header with a hidden
					// actions column, not columns or domain.
					"**/components/settings/kiosks/kiosk-settings.tsx",
					"**/team/driving/driving-details-list.tsx",
				],
				rules: ["react-doctor/duplicate-jsx-subtree"],
			},
			{
				// Export categories bound database work to one category at a time; file cleanup bounds
				// storage deletion and its retry bookkeeping to one object at a time.
				files: [
					"**/src/lib/personal-data-export/processor.ts",
					"**/src/lib/personal-data-export/store.ts",
				],
				rules: ["react-doctor/async-await-in-loop"],
			},

			{
				// Server-only mailer modules never participate in client Fast Refresh.
				// They deliberately expose the HTML renderer and subject beside their template.
				files: [
					"**/src/lib/email/templates/billing-email.tsx",
					"**/src/lib/email/templates/scheduled-export-delivery.tsx",
					"**/src/lib/email/templates/security-alert.tsx",
				],
				rules: ["react-doctor/only-export-components"],
			},
			{
				// Tests must round-trip the JSON stored in notification.metadata, including JSON's conversions.
				// structuredClone would not exercise the persisted representation.
				files: ["**/src/lib/notifications/notification-params.test.ts"],
				rules: ["react-doctor/no-json-parse-stringify-clone"],
			},

			{
				// TanStack Form performs client validation and owns submission. Native navigation would bypass it.
				files: [
					"**/components/billable-time/billable-currency-form.tsx",
					"**/components/calendar/work-period-mileage-action.tsx",
					"**/components/settings/vacation/vacation-assignment-dialog.tsx",
					"**/components/scheduling/shifts/shift-dialog.tsx",
					// The shared equipment form frame calls each form's `form.handleSubmit()`.
					"**/components/equipment/equipment-handovers.tsx",
					"**/components/settings/contracts/on-call-reviews-section.tsx",
				],
				rules: ["react-doctor/no-prevent-default"],
			},
			{
				// Redacted immutable server snapshots have no interactive row state, reordering or filtering.
				// Adding employee identifiers as keys would undermine the review model's privacy boundary.
				files: [
					"**/components/works-council/position-capture-review-section.tsx",
					"**/components/works-council/vehicle-use-review-section.tsx",
				],
				rules: ["react-doctor/no-array-index-as-key"],
			},
			{
				// Decompress one ZIP member at a time to bound transient memory for large payslip batches.
				files: ["**/components/personnel-file/payslip-batch-files.ts"],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// Rate steps shorten/delete a predecessor before inserting a successor; the overlap constraint requires this order.
				files: ["**/src/lib/billable-time/rate-periods.ts"],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// Bulk amendments share ranked organization/owner guards and run after-commit work in order.
				files: ["**/src/lib/billable-time/bulk-billability-work.ts"],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// Job delivery is intentionally bounded to one tenant/reminder at a time. Retention recipient lookups
				// populate a shared cache; a claim precedes each delivery and the result records who was notified.
				files: [
					"**/src/lib/jobs/clocking-reminders.ts",
					"**/src/lib/jobs/driving-details-reminders.ts",
					"**/src/lib/personnel-file/expiry-reminders.ts",
					"**/src/lib/personnel-file/retention-reminders.ts",
					"**/src/lib/scheduling/skill-expiry-reminders.ts",
					"**/src/lib/jobs/driving-licence-retention.ts",
				],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// Deadline materialization opens one FOR UPDATE transaction per window over an unbounded
				// set and must finish before due notices are selected; notices are delivered one at a time.
				// Offline kiosk vehicle-use context is read one employee after another so a large location
				// does not take every pooled connection at once.
				files: [
					"**/src/lib/organization-mfa/delivery.ts",
					"**/src/lib/time-tracking/kiosk/home.ts",
				],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// The MFA revision is read before the credential hash. A password change bumps the revision
				// atomically, so a hash read after the revision snapshot can never be recorded against a
				// newer revision; running them in parallel would reopen that race.
				// The departure-access installer checks out a pooled client only after the SQL file is read,
				// so a read failure cannot leak a connection.
				// The settings pages run their access guard before any organization action reads
				// settings data, so a refused viewer triggers no read (avv/page.test.tsx pins it).
				files: [
					"**/src/lib/organization-mfa/authentication-plugin.ts",
					"**/src/db/install-employee-departure-access.ts",
					"**/settings/avv/page.tsx",
					"**/settings/payroll-export/page.tsx",
				],
				rules: ["react-doctor/server-sequential-independent-await"],
			},
			{
				// Server-only PDF renderer, loaded on demand through `await import(...)` by its only consumer,
				// the Node-runtime evidence route handler; @react-pdf/renderer never ships to clients.
				files: ["**/src/lib/organization/driving-licence/evidence-pdf.tsx"],
				rules: ["react-doctor/prefer-dynamic-import"],
			},

			{
				// Legacy storage is guarded against nonempty rows, then dropped immediately after disabling RLS.
				files: ["**/drizzle/0062_better_auth_scim_storage.sql"],
				rules: ["react-doctor/supabase-rls-policy-risk"],
			},
			{
				// TanStack Form array fields are addressed by index (`changes[${index}]`), so the index
				// is the row identity; draft change rows have no other identity until submitted.
				files: [
					"**/components/settings/work-diagnostics/work-proposal-panel.tsx",
				],
				rules: ["react-doctor/no-array-index-as-key"],
			},
			{
				// These awaits run on one PostgreSQL transaction or snapshot connection (`tx`,
				// `transaction`, `reader`). The driver serializes statements on a connection, so
				// Promise.all gains nothing; the order carries lock acquisition (FOR UPDATE,
				// advisory guards), read-your-writes and append-chain predecessors, and a failed
				// statement aborts the transaction for every statement queued behind it.
				files: [
					"**/settings/import/clockodo-actions.ts",
					"**/src/lib/billable-time/settings.ts",
					"**/src/lib/absences/change-request-proposal.ts",
					"**/src/lib/absences/change-request-service.ts",
					"**/src/lib/employment-history/write-terms.ts",
					"**/src/lib/personnel-file/skill-certificate-expiry.ts",
					"**/src/lib/demo/demo-vehicle-use-generator.ts",
					"**/src/lib/personal-data-export/collectors/position-stamps.ts",
					"**/src/lib/time-tracking/period-submissions/submitted-content.ts",
					"**/src/lib/time-tracking/vehicle-use/form-context.ts",
					"**/src/lib/personnel-file/payslip-batch-store.ts",
					"**/src/lib/personnel-file/retention-store.ts",
					"**/src/lib/personnel-file/upload-ledger.ts",
					"**/src/lib/projects/project-from-template.ts",
					"**/src/lib/projects/project-templates.ts",
					"**/src/lib/time-record/migration/backfill.ts",
					"**/src/lib/time-tracking/position-capture/export-positions.ts",
					"**/src/lib/time-tracking/position-capture/resolver.ts",
					"**/absences/mutations.ts",
					"**/time-tracking/actions/clocking.ts",
					"**/src/lib/approvals/delivery/store.ts",
					"**/src/lib/approvals/domain-adapters/absence.adapter.ts",
					"**/src/lib/approvals/domain-adapters/legacy-write-coordinator.ts",
					"**/src/lib/approvals/escalation/legacy-transfer.ts",
					"**/src/lib/approvals/escalation/transfer.ts",
					"**/src/lib/approvals/evidence/store.ts",
					"**/src/lib/approvals/maintenance.ts",
					"**/src/lib/approvals/pilot/readiness.ts",
					"**/src/lib/approvals/server/absence-approvals.ts",
					"**/src/lib/approvals/server/time-correction-work-transaction.ts",
					"**/src/lib/approvals/server/work-period-decision-transaction.ts",
					"**/src/lib/audit-pack/application/audit-pack-orchestrator.ts",
					"**/src/lib/auth/sso-organization-provisioning.ts",
					"**/src/lib/demo/delete-non-admin.ts",
					"**/src/lib/demo/demo-data.service.ts",
					"**/src/lib/demo/demo-work.ts",
					"**/src/lib/demo/employee-generator.ts",
					"**/src/lib/effect/services/billing/billing-configuration.ts",
					"**/src/lib/employee-lifecycle/commands.ts",
					"**/src/lib/employee-lifecycle/locks.ts",
					"**/src/lib/payroll-collection/payroll-work-collection-reader.ts",
					"**/src/lib/rollout/rollback/readiness-reader.ts",
					"**/src/lib/time-tracking/amend-completed-work.ts",
					"**/src/lib/time-tracking/append-assurance-reader.ts",
					"**/src/lib/time-tracking/automatic-break-adjustment.ts",
					"**/src/lib/time-tracking/clocking-core.ts",
					"**/src/lib/time-tracking/clocking/break.ts",
					"**/src/lib/time-tracking/close-active-work.ts",
					"**/src/lib/time-tracking/historical-gap-repair-executor.ts",
					"**/src/lib/time-tracking/historical-work-diagnostics-reader.ts",
					"**/src/lib/time-tracking/historical-work-proposals.ts",
					"**/src/lib/time-tracking/manual-work-transaction.ts",
					"**/src/lib/time-tracking/pilot/readiness-reader.ts",
					"**/src/lib/time-tracking/record-imported-work.ts",
					"**/src/lib/time-tracking/record-manual-work.ts",
					"**/src/lib/time-tracking/split-completed-work.ts",
					"**/src/lib/time-tracking/start-live-work.ts",
					"**/src/lib/time-tracking/time-entry-append.ts",
					"**/src/lib/time-tracking/web-clock-out-transaction.ts",
					"**/src/lib/time-tracking/work-occupancy.ts",
					"**/src/lib/time-tracking/work-transaction/index.ts",
					"**/src/lib/timezone/organization-timezone-change.ts",
					"**/src/lib/timezone/user-timezone-change.ts",
					"**/src/lib/travel-expenses/receipt-upload.ts",
					"**/src/lib/work-balance/rebuild-intents.ts",
					// Driving-licence services run on the caller's `tx` (helpers typed as a select-only
					// database receive it too) under org, advisory, FOR UPDATE and FOR SHARE locks; loops
					// write each row update before its evidence event.
					"**/src/lib/organization/driving-licence/access.ts",
					"**/src/lib/organization/driving-licence/checks.ts",
					"**/src/lib/organization/driving-licence/history.ts",
					"**/src/lib/organization/driving-licence/impediments.ts",
					"**/src/lib/organization/driving-licence/operational.ts",
					"**/src/lib/organization/driving-licence/policy-intervals.ts",
					"**/src/lib/organization/driving-licence/reminders.ts",
					"**/src/lib/organization/driving-licence/retention-state.ts",
					"**/src/lib/organization/driving-licence/retention.ts",
					"**/src/lib/organization/driving-licence/tasks.ts",
					"**/src/lib/organization/driving-licence/verifiers.ts",
					// Organization MFA writes take the user FOR UPDATE and org advisory lock before FOR SHARE
					// session and membership reads; readiness checks short-circuit inside that transaction.
					"**/src/lib/organization-mfa/policy-service.ts",
					"**/src/lib/organization-mfa/store.ts",
					// Vehicle photo attachment locks vehicle then upload; cleanup holds each upload's
					// FOR UPDATE SKIP LOCKED row while deleting its object and recording retry state.
					"**/src/lib/organization/vehicles/vehicle-photos.ts",
					"**/src/lib/jobs/vehicle-photo-cleanup.ts",
					// Equipment photos (#2104) follow the same order: type or item row, then upload;
					// both photo ledgers share the cleanup loop, one locked row at a time.
					"**/src/lib/organization/equipment/photo-subject.ts",
					"**/src/lib/organization/equipment/photo-uploads.ts",
					"**/src/lib/organization/equipment/photo-commands.ts",
					"**/src/lib/organization/equipment/photo-reads.ts",
					"**/src/lib/storage/private-photo-cleanup.ts",
					// Work-records pair writer: every statement runs on the sealed work transaction under the
					// coordinator's locks (FOR UPDATE canonical rows, append chain, read-your-writes).
					"**/src/lib/time-tracking/work-records/amend.ts",
					"**/src/lib/time-tracking/work-records/divide.ts",
					"**/src/lib/time-tracking/work-records/pair-writer.ts",
					"**/src/lib/time-tracking/work-records/repair.ts",
					// Kiosk-only employee creation inserts and audits on one tx under the identity lock;
					// clock-out reads break state on the coordinator's tx before closing on it.
					"**/src/lib/time-tracking/kiosk/kiosk-only-employee.ts",
					"**/src/lib/time-tracking/clocking/clocking.ts",
					// The approval route preview reads its snapshot, the per-kind start policies and each
					// departed approver's stand-in through the caller's one `reader`; the go-live rehearsal
					// reads a member's route and payroll prerequisites inside one read-only transaction.
					"**/src/lib/approvals/route-preview/preview.ts",
					"**/src/lib/approvals/route-preview/snapshot.ts",
					"**/src/lib/implementation-checklist/go-live/rehearsal.ts",
				],
				rules: [
					"react-doctor/async-await-in-loop",
					"react-doctor/async-parallel",
					"react-doctor/server-sequential-independent-await",
				],
			},
			{
				// Ordered side effects outside one transaction: sweep before claim, cancel before
				// claim, count after cleanup, after-commit work in registration order, and one
				// organization, outbox task or split segment at a time so a failure stays isolated.
				files: [
					"**/time-tracking/actions/work-period-split.ts",
					"**/src/lib/approvals/delivery/owner.ts",
					"**/src/lib/jobs/personal-data-export-sweep.ts",
					"**/src/lib/jobs/clocking-reminders.ts",
					"**/src/lib/approvals/delivery/scheduled-job.ts",
					"**/src/lib/approvals/escalation/replacement-delivery.ts",
					"**/src/lib/auth/auth-transaction.ts",
					"**/src/lib/employee-lifecycle/delivery.ts",
					"**/src/lib/jobs/travel-expense-receipt-cleanup.ts",
					"**/src/lib/time-tracking/clocking/follow-ups.ts",
					// The attention recheck raises and resolves the open items the alert dispatch then
					// reads; demo vehicles are generated only after the locations step has succeeded.
					"**/settings/approval-policies/escalation-actions.ts",
					"**/settings/demo/actions.ts",
				],
				rules: [
					"react-doctor/async-await-in-loop",
					"react-doctor/server-sequential-independent-await",
				],
			},
			{
				// One transaction or snapshot connection again: the employment-date correction (plan and
				// apply on `database.transaction`, years carrying accrual sums and carryover overrides),
				// the CSV import's scan/commit work transaction (chunked staged inserts, per-row issue
				// re-resolution that needs the previous rows' overlap state), the payroll comparison
				// snapshot reader, the purge's minimisation of audit rows locked FOR UPDATE in id order,
				// the departure's badge audits on its work transaction, and period readiness checks
				// inside `readOnly(...)` sharing their `once()` checks.
				files: [
					"**/src/lib/absences/vacation-employment-refresh.ts",
					"**/src/lib/import-review/csv-work-import.ts",
					"**/src/lib/payroll-export/comparison-service.ts",
					"**/src/lib/personnel-file/audit.ts",
					"**/src/lib/time-tracking/kiosk/badge-store.ts",
					"**/src/lib/time-tracking/period-submissions/submission-readiness.ts",
				],
				rules: [
					"react-doctor/async-await-in-loop",
					"react-doctor/async-parallel",
					"react-doctor/server-sequential-independent-await",
				],
			},
			{
				// Vacation history reviews and corrections run on one transaction under the org
				// configuration guard: previously-taken vacation (admin check, totals, tracking context,
				// before/after balances), reconciliation (actor FOR SHARE, operation FOR UPDATE, blockers
				// collected in fingerprinted order, stale-revision checks before each total update), and
				// employment-date correction impacts (after the tracking-date administrator check, years
				// in order).
				files: [
					"**/src/lib/absences/historical-vacation.ts",
					"**/src/lib/absences/vacation-reconciliation.ts",
					"**/src/lib/employee-lifecycle/employment-date-correction.ts",
				],
				rules: [
					"react-doctor/async-await-in-loop",
					"react-doctor/async-parallel",
					"react-doctor/server-sequential-independent-await",
				],
			},
			{
				// More single-transaction flows: historical reconciliation claims and commits each reviewed
				// row in order and aborts on the first changed or refused row; submitting a period locks,
				// checks, inserts, then reads content and routing on the same tx; the tracking-date impact
				// plan reads one repeatable-read snapshot. The kiosk clock reply's state snapshot must read
				// the action's committed result.
				files: [
					"**/src/lib/import-review/committers.ts",
					"**/src/lib/time-tracking/period-submissions/submission-service.ts",
					"**/src/lib/time-tracking/tracking-date-review.ts",
					"**/src/lib/time-tracking/kiosk/clock-service.ts",
				],
				rules: [
					"react-doctor/async-await-in-loop",
					"react-doctor/async-parallel",
					"react-doctor/server-sequential-independent-await",
				],
			},
			{
				// The reconciliation receipt is normalised to its jsonb shape (Dates to strings, undefined
				// dropped) before it is stored and audited; structuredClone would keep Dates.
				files: ["**/src/lib/absences/vacation-reconciliation.ts"],
				rules: ["react-doctor/no-json-parse-stringify-clone"],
			},
			{
				// Accrual rows go in sequential 500-row chunks to stay under the bind-parameter limit, each
				// chunk's conflict count adding to the totals. Monthly carryover processes one organization
				// at a time, each in its own try/catch, and the first org sets the reported month.
				files: [
					"**/src/lib/absences/vacation-accrual.ts",
					"**/src/lib/jobs/carryover-automation.ts",
				],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// Payroll baseline rows share a scope reader memoized per start date: one departed-coverage
				// query per period, reused by every later row; parallel rows would miss that cache.
				// SCIM personnel numbers are projected on the Better Auth adapter inside the coordinated
				// mutation and must read back the number just saved, one provisioning org at a time.
				files: [
					"**/src/lib/payroll-export/baseline-access.ts",
					"**/src/lib/scim/personnel-number-endpoints.ts",
				],
				rules: ["react-doctor/async-await-in-loop"],
			},
			{
				// aria-live switches from off to polite only after the first readiness result is in the
				// DOM, so that first result is not announced (#1302). Setting it during render would
				// announce it; "announces no row summary for the first result, only later changes" pins it.
				files: ["**/components/time-tracking/period-submissions-card.tsx"],
				rules: ["react-hooks-js/set-state-in-effect", "react-doctor/no-adjust-state-on-prop-change"],
			},
			{
				// Break mutations update the cache inside `mutationFn`: `sendBreakCommand` calls
				// `refreshAfterBreakCommand` on every outcome, refusals and lost answers included, which an
				// `onSuccess` would miss.
				files: ["**/src/lib/query/use-time-clock.ts"],
				rules: ["react-doctor/query-mutation-missing-invalidation"],
			},
			{
				// Preparing a payroll comparison is read-only (a repeatable-read snapshot that writes
				// nothing); its result lives only in `mutation.data`, so no cached query goes stale.
				files: ["**/components/payroll/payroll-comparison-card.tsx"],
				rules: ["react-doctor/query-mutation-missing-invalidation"],
			},
			{
				// Adding a kiosk-only employee's email refreshes the kiosk state in the form's `onSubmit`:
				// after a successful result it awaits `onAdded`, which invalidates the employee's kiosk
				// state. A refused result changes nothing, so an `onSuccess` refetch would be wasted.
				files: ["**/components/settings/kiosk/employee-kiosk-card.tsx"],
				rules: ["react-doctor/query-mutation-missing-invalidation"],
			},
			{
				// The selected year is the user's calendar navigation, seeded once from the server's
				// current year. It must not follow a new-year prop refresh: the year calendar keeps its
				// own year state, and resetting here would show that year's data under the old calendar.
				files: ["**/components/absences/absences-view-container.tsx"],
				rules: ["react-doctor/no-derived-useState"],
			},
			{
				// The guard after `decoder.read()` checks `over`, which `stop()` can set while the read is
				// pending, so it must run after the await.
				files: ["**/components/kiosk/kiosk-camera-scan.tsx"],
				rules: ["react-doctor/async-defer-await"],
			},
			{
				// The badge PDF's object URL is kept in state and revoked by the effect cleanup when it
				// changes or unmounts (employee-kiosk-badge.test.tsx); the rule cannot follow it through state.
				files: ["**/components/settings/kiosk/employee-kiosk-badge-section.tsx"],
				rules: ["react-doctor/no-create-object-url-without-revoke"],
			},
			{
				// Server-only badge PDF renderer (`import "server-only"`), used only by the "use server"
				// kiosk actions; @react-pdf/renderer never ships to clients.
				files: ["**/src/lib/time-tracking/kiosk/badge-pdf.tsx"],
				rules: ["react-doctor/prefer-dynamic-import"],
			},
			{
				// Server-only contractor statement PDF renderer (`import "server-only"`), loaded on demand
				// through `await import(...)` by the "use server" contractor-statements actions.
				files: ["**/src/lib/contractor-statements/statement-pdf.tsx"],
				rules: ["react-doctor/prefer-dynamic-import"],
			},
			{
				// Calculating an on-call reference period is read-only (the action checks view access, then
				// computes a breakdown); its result lives only in `mutation.data`, so no cached query goes stale.
				files: ["**/components/statutory/on-call/on-call-status-card.tsx"],
				rules: ["react-doctor/query-mutation-missing-invalidation"],
			},
			{
				// The statutory-foundation installer checks out a pooled client only after the SQL file is
				// read, so a read failure cannot leak a connection.
				// The other readers run on the caller's `database`/`executor`/`reader`, which may be one
				// transaction connection: vacation reconciliation and change-request proposals pass their tx
				// to the working-day and engagement-kind loaders, PrincipalLoaderExecutor is
				// `typeof db | DatabaseTransaction`, the statement loader's Reader is a transaction pick, and
				// the billable hand-off reads report work inside its transaction. Contractor terms are written
				// on `tx` and then read back on it (read-your-writes).
				files: [
					"**/src/db/install-statutory-foundation.ts",
					"**/src/lib/absences/absence-days-resolver.ts",
					"**/src/lib/absences/absence-engagement.ts",
					"**/src/lib/approvals/inbox/compliance-exception-inbox.ts",
					"**/src/lib/authorization/principal-loader.ts",
					"**/src/lib/contractor-compensation/store.ts",
					"**/src/lib/contractor-statements/loader.ts",
					"**/src/lib/reports/project-report-work.ts",
				],
				rules: ["react-doctor/server-sequential-independent-await"],
			},
			{
				// Statutory monitors read through the schedule seam's `db`, which the publish and shift-save
				// guards pass as their transaction (one connection, shift rows locked FOR UPDATE), so
				// `runContributors` runs them one after another; the release-conflict employee-time read
				// feeds loadYouthShifts. The published-shift edit judges, writes, then judges again on that
				// tx and compares exactly that order. Minijob and short-term monitors keep their large batched
				// reads serial because the review inbox already loads its domains concurrently on one pool;
				// each short-term round's linked-years groups come from the previous round.
				files: [
					"**/src/lib/statutory/apprenticeship/release-conflict-contributor.ts",
					"**/src/lib/statutory/minijob/evaluate-minijob.ts",
					"**/src/lib/statutory/minijob/minijob-terms.ts",
					"**/src/lib/statutory/scheduling/evaluate.ts",
					"**/src/lib/statutory/scheduling/published-shift-edit.ts",
					"**/src/lib/statutory/short-term/evaluate.ts",
					"**/src/lib/statutory/short-term/load-inputs.ts",
					"**/src/lib/statutory/youth/jarbschg-contributor.ts",
				],
				rules: [
					"react-doctor/async-await-in-loop",
					"react-doctor/async-parallel",
					"react-doctor/server-sequential-independent-await",
				],
			},
			{
				// Recording and voiding apprentice releases runs on one `tx` in order: each loop voids a
				// release before it links or restores what it replaced, and restoreReplaced reads its own
				// earlier restores to find still-free days while recursing through the replacement chain.
				files: ["**/src/lib/statutory/apprenticeship/release-credit-view.ts"],
				rules: ["react-doctor/async-await-in-loop"],
			},
		],
	},
	serverAuthFunctionNames: [
		"getAuthContext",
		"getCurrentEmployee",
		"getEmployeeSettingsActorContext",
		"requireAdmin",
		"requireAuth",
		"requirePlatformAdmin",
		"requireSystemAdmin",
		"requireUser",
	],
} satisfies ReactDoctorConfig;
