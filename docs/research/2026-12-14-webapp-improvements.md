# Ten product opportunities for Z8

Reviewed December 14, 2026 against checkout `813156ee8`, the [open issue titles](https://github.com/Umami-Creative-GmbH/z8/issues?q=is%3Aissue%20is%3Aopen), and the vendor documentation linked below. The priorities assume a team that schedules shifts and reviews recorded work. These are product hypotheses. Customer interviews and usage data would help establish demand.

**Start with leave coverage.** Test whether an approver can spot a staffing gap before accepting a request. For a first new feature, pilot the shift handover log at one location.

## Five extensions to existing features

### 1. Show who will actually be available when approving leave ([#2275](https://github.com/Umami-Creative-GmbH/z8/issues/2275))

The [absence preview](../../apps/webapp/src/lib/absences/coverage-evidence.ts) counts coworkers on published shifts and explicitly excludes their absences from the calculation. [Vacation Tracker](https://vacationtracker.io/knowledge-base/how-do-i-set-the-maximum-users-away-automation/) provides a useful comparison with its simultaneous leave limits.

Subtract approved absences over the exact intervals they cover. Show the approver “Friday, 14:00–16:00 · 2 available · 3 required” and link authorized planners to the affected shift. Keep other employees’ reasons private. If the rota or coverage rules are incomplete, show what is unknown. A later version could check whether anyone left holds a [required skill](../../apps/webapp/src/lib/scheduling/CONTEXT.md).

**Pilot question** — How often does the new calculation find a shortage the published roster alone missed?

### 2. Highlight shift discrepancies before timesheet submission ([#2276](https://github.com/Umami-Creative-GmbH/z8/issues/2276))

The [period review](../../apps/webapp/src/lib/approvals/presentation/period-submission-review.ts) compares recorded hours with targets. A person scheduled for 08:00–16:00 who worked 09:00–17:00 can still meet the daily target. [Deputy](https://help.deputy.com/hc/en-au/articles/10435746406543-Timesheet-details-report) compares scheduled and actual hours.

Show employees the planned and recorded start and end times before submission, with an editable explanation for significant differences. Let them confirm the work was correct or request a correction. Show unmatched work separately and carry the explanation into review. Never silently change [recorded time](../refs/timekeeping.md).

**Pilot question** — Do fewer submitted periods come back for clarification?

### 3. Warn about duplicate receipts while drafting an expense ([#2277](https://github.com/Umami-Creative-GmbH/z8/issues/2277))

Z8 [records a checksum on receipt upload](../../apps/webapp/src/lib/travel-expenses/report-receipt-upload.ts). [Expensify](https://help.expensify.com/articles/new-expensify/reports-and-expenses/Why-Expenses-Duplicate) describes how submitting the same receipt twice can create separate expenses.

Check for an identical file already attached to another expense for the same employee and organization. Link to the earlier item if accessible. Let the employee remove the new attachment or explain a legitimate split. Start with exact matches, which will miss new photos of the same receipt. Preserve [previous submissions](../../apps/webapp/src/lib/travel-expenses/docs/adr/0005-late-receipts-supplement-frozen-submissions.md).

**Pilot question** — How many warnings lead to removing a duplicate, and how many reflect legitimate splits?

### 4. Track follow-up on payroll differences ([#2278](https://github.com/Umami-Creative-GmbH/z8/issues/2278))

[Payroll comparison](../../apps/webapp/src/lib/payroll-export/GLOSSARY.md) detects changes even when total hours are unchanged. The [comparison screen](../../apps/webapp/src/components/payroll/payroll-comparison-card.tsx) shows reasons and offers a CSV.

Let a payroll officer assign a changed line to a colleague with appropriate access, record the next step and mark it resolved with a reference. If the values change again, reopen the item. Keep the original export intact and make no payment automatically.

**Pilot question** — At the next payroll cutoff, how many differences still have no owner or recorded outcome?

### 5. Show whether unfinished tasks fit the project budget ([#2279](https://github.com/Umami-Creative-GmbH/z8/issues/2279))

Z8 [forecasts when the budget will run out](../../apps/webapp/src/lib/reports/project-health.ts) from past usage and [tracks task estimates against booked time](../../apps/webapp/src/lib/reports/project-task-breakdown.ts). [Harvest Forecast](https://help.getharvest.com/forecast/projects/analyzing/future-scheduled-hours/) places future assignments next to the remaining budget.

Let the project manager update hours left on open tasks, including tasks with no bookings. Show “32 hours left in budget · 40 hours of work estimated · 8 hours over.” Flag missing estimates separately. List the tasks driving the gap so the manager can decide what to defer.

**Pilot question** — Does this reveal likely overruns before the current forecast does?

## Five new workflows

### 1. Shift handover log ([#2280](https://github.com/Umami-Creative-GmbH/z8/issues/2280))

[7shifts](https://kb.7shifts.com/hc/en-us/articles/52542851035667-Maintain-shift-continuity-with-the-Log-Book-Getting-Started-for-Managers) keeps a location journal for managers. Use Z8’s [shift and subarea](../../apps/webapp/src/lib/scheduling/CONTEXT.md) to route follow-up to the incoming lead.

An outgoing lead records “Delivery delayed until 17:00.” The next lead sees it in Today, takes ownership and closes it when the delivery arrives. Carry unresolved items forward across shifts. Start with one location and measure how often the next lead picks up flagged items during their shift.

### 2. Customer timesheet approval ([#2274](https://github.com/Umami-Creative-GmbH/z8/issues/2274))

**Not planned.** This proposal was closed without implementation. The decision concerns customer review before invoice draft hand-off. Internal approvals and read-only report sharing remain unchanged.

Z8 already has [frozen report snapshots](../../apps/webapp/src/lib/projects/CONTEXT.md) and [invoice draft hand-off](../../apps/webapp/src/lib/billable-time/CONTEXT.md). [Zoho Billing](https://www.zoho.com/us/billing/help/time-tracking/timesheet-approvals/customer-approval.html) lets customers approve or question submitted time.

The proposal was to invite one verified customer contact to review a project and period before hand-off. The reviewer could flag an entry and explain why. Internal notes, cost and margin would stay private. Changes to reviewed hours would require a fresh decision while keeping [time corrections available](../../apps/webapp/src/lib/billable-time/docs/adr/0002-hand-off-drafts-never-issue-invoices.md).

### 3. Demand-based staffing plans ([#2281](https://github.com/Umami-Creative-GmbH/z8/issues/2281))

Z8’s [coverage rules](../../apps/webapp/src/db/schema/coverage.ts) set staffing minimums by subarea, weekday and time. [Deputy](https://help.deputy.com/hc/en-au/articles/4764637691279-Labor-modeling) models staffing needs using sales, custom metrics and fixed tasks.

Let a planner import hourly demand from a CSV or enter an estimate for a special event. At 120 orders per hour and 30 orders per person, suggest four people. Preserve any higher staffing minimum. Preview gaps and let the planner decide which open shifts to create. Compare the plan with actual demand after the event.

### 4. Training sessions for expiring qualifications ([#2282](https://github.com/Umami-Creative-GmbH/z8/issues/2282))

Z8 connects [certificate expiry and renewal](../../apps/webapp/src/lib/personnel-file/CONTEXT.md) to [skill validity](../../apps/webapp/src/lib/scheduling/docs/adr/0001-skill-certificates-set-the-skill-expiry-date.md). [TalentLMS](https://help.talentlms.com/hc/en-us/articles/9651360955676-How-to-create-an-Instructor-Led-Training-ILT-unit) supports sessions with dates, seat limits and registration.

Let an organizer offer two refresher dates to everyone whose qualification expires soon. Employees pick a seat that fits their shifts. Attendance prompts a certificate request. Only reviewed evidence renews a certificate-backed skill. Measure renewals completed before expiry.

### 5. Shared vehicle reservations ([#2283](https://github.com/Umami-Creative-GmbH/z8/issues/2283))

Z8 records [assigned drivers and vehicle use](../../apps/webapp/src/lib/organization/CONTEXT.md#vehicles). [Fleetio](https://help.fleetio.com/en_US/vehicles/motor-pool-overview) lets employees request a vehicle for a pickup and return window.

Give teams a calendar of available vehicles. Prevent overlapping bookings and suggest the reserved vehicle at clock-in. Keep reservations separate from [driving authorization](../../apps/webapp/src/lib/organization/docs/adr/0004-driving-authorization-and-check-evidence-have-their-own-lifecycle.md) and let employees record the vehicle they actually used. Track booking conflicts caught before pickup.

## Scope checks

Z8 already lists [outstanding equipment during offboarding](../refs/employee-offboarding.md#equipment-returns). The [field job documentation proposal](https://github.com/Umami-Creative-GmbH/z8/issues/773) covers on-site signatures and job reports. The client review proposed here addresses a different decision, whether the customer agrees with the billable hours for a period.
