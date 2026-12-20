# Employee Offboarding and Rehire — Operator Guide

Spec #338, delivered in #340 (lifecycle and history), #339 (clock-out and billing)
and #341 (approval handover, UI and activation). Read
[Timekeeping](timekeeping.md) before changing anything that touches the cutoff or
clock-out.

## Model in one paragraph

A **departure** ends one **employment period** at its **cutoff**: the start of the
day after the last working day in the organization's timezone, frozen on the
departure when it is scheduled (or the command instant for *Offboard now*). At
the cutoff access ends, the running timer is closed at the cutoff, the paid seat
is released, the employee's expense officer, payroll access and personnel file
officer grants are revoked, all driving authorizations and held driving licence verifier
grants end, the employee's kiosk badge and kiosk fob stop working, the employee's report share links are revoked, and the employee's pending approval duties are handed over. The
departure is *effective* even while follow-up work (billing, session sign-out,
timer post-processing, approval handover, notifications) is still pending or has
failed; follow-up never decides whether someone has left. A **rehire** starts a
new employment period with freshly confirmed terms; nothing from the previous
stint is restored.

## Where to find it

- Employee detail page: **Settings → Employees → (employee) → Employment and
  departure**. Owners and admins see the actions the server offers
  (schedule, edit, cancel, offboard now, rehire, resolve, retry, assign
  replacement). The view is for org admins only: managers, including holders
  of a payroll access grant that covers the employee, don't see it, so it
  offers them no work balance or final payout.
- Directory: once released, *Deactivate* / *Reactivate* in the employee and
  member tables open the departure card instead of flipping the active flag.
- Notifications: *Employee offboarding needs review* links to the specific
  review (`?review=<id>` highlights it). Preference: **Notifications → Team →
  Offboarding needs review**.
- Diagnostics: **Platform admin → Worker queue** shows the
  `cron:employee-departures` job (every minute) and the delayed
  `execute-employee-departure` jobs.

## Scheduling, editing and cancelling

- **Schedule departure** asks for the last working day; the form shows the exact
  cutoff in the organization zone, eligible replacements for approval duties,
  and known exceptions (running timer, future shifts/absences, approvals that
  cannot be transferred automatically, owner rules). The preview is advisory;
  the server recomputes everything on submit.
- **Edit** creates a new revision; queued work for the old revision becomes
  obsolete. **Cancel** is possible until the cutoff (or while blocked); the
  canceled departure stays in the audit trail. An effective departure cannot be
  canceled — rehire instead.
- **Offboard now** takes effect immediately and supersedes a pending schedule.
- Every command carries a request ID: retrying an unchanged submission replays
  the first result instead of acting twice.

## Blocked departures and the final owner

A departure is re-authorized when it takes effect. It becomes **blocked** (and
nothing is closed, released or handed over) when:

- `initiator_authorization_lost` — the admin who scheduled it is no longer an
  accessible owner/admin;
- `owner_authorization_required` — the target is an owner and the initiator is not;
- `final_accessible_owner` — the target is the last accessible owner.

Resolve by assigning and activating another approved owner (or restoring the
initiator's authority), then reschedule or cancel the blocked departure.

## Reviews versus repairs

Reviews are durable work items on the departure; they never hide time.

| Review | Meaning | How to resolve |
| --- | --- | --- |
| *Needs review: offboarding clock-out* | The timer was closed at the cutoff. | Check the period (*Correct time* opens the calendar at the cutoff), then mark resolved with a note. |
| *Timer repair required* (`clock_repair`) | The clock-out failed, or a client captured a clock action before the cutoff that arrived after access ended. **Blocks payroll** for the affected range. | Correct the time through the canonical correction flow. The review cannot be resolved while the period is still open. |
| *Approval duties need a replacement* | A captured duty could not be transferred (no replacement, ineligible replacement, or a legacy-only approval), or a later stage names only the departed person. | Assign a replacement on the review: the handover retries, or the later stage uses it when it starts. Legacy-only approvals are reassigned in Approvals. |
| *Future employment terms need review* | Confirmed terms or policy assignments dated after the cutoff. | Review them in the employment history; they no longer apply to the ended period. |

There is intentionally no "clear error" action.

## Approval handover

When the departure takes effect, every pending duty the employee holds in the
current stage of a pending canonical workflow is captured as its own
`approval_handover` task naming the exact assignment. The worker transfers it
through the narrow `employee-offboarding` system principal, which can only
reassign that exact assignment to a replacement who can currently decide the
requester's approvals — never approve, reject, cancel or expire. The transfer
event is recorded under the system actor with departure, period, task and source
lineage; the initiating admin stays in the departure's own audit trail.

- A decision made before the handover runs wins; the handover records
  `source_resolved` and rewrites nothing.
- A retry after a crash replays the committed transfer through its receipt.
- A retry after a rehire does nothing (`employee_rehired`), and never touches
  duties created in the new employment.
- A later stage routed explicitly to the departed person activates for a
  replacement, resolved in this order: the replacement assigned on that stage's
  review, otherwise the departure's replacement. A replacement assigned on a
  handover task applies to that one duty only.
- When the stage starts, the replacement is checked again exactly like a
  transfer: accessible, approved member, and able to decide the requester's
  approvals. Otherwise the stage falls back as configured; with fallback *fail*
  it cannot activate (it never auto-approves), so approving the stage before it
  fails.
- Without a departure replacement, such *fail* stages are captured at the
  cutoff as *Approval duties need a replacement* reviews. Assigning a
  replacement on the review resolves it; this is possible until the stage
  starts, after which the stage is managed in Approvals.
- Submitted claims *of* the departed employee (absences, time corrections, work
  periods, expenses) stay decidable by their current approvers.

### Owner-routed approval kinds

Some approval kinds fix their own reviewers by a rule of their module
(`OWNER_ROUTED_APPROVAL_KINDS` in `lib/approvals/workflow/owner-routed-kinds.ts`;
today personal details change requests: org admins and covering payroll access
holders but the requester). Their duties are **never handed over**: the handover
capture, the deactivation plan, the departure preview counts and the
*replacement required* check all skip them (`handedOverWorkflowSql`), and the
kind's adapter refuses every `reassign`/`escalate` except its module's own
(`preflightReassignment`, principal `approval-owner-reroute`).

Instead, the transaction that makes a departure or deactivation effective
captures one `approval_release` task per such duty
(`captureApprovalReleases`). The worker asks the kind's module to release the
leaver (`releaseLeavingPersonalDetailsDecider`), under the request's part lock:

- the duty moves to one decider the rule names now who does not decide the
  request yet (the engine moves one assignment to one reviewer); that decider is
  notified as at submission;
- with no one new and others still assigned, the duty stays with the others
  (`kept_by_others`); a person who may decide again (rehired) keeps it;
- with no one left who may decide, an *Approval duties need a replacement*
  review opens with reason `no_reviewer` and the task fails. Once someone may
  decide (an org admin with an employee record, or a covering payroll access
  grant), retrying the failed task re-routes the request and resolves the review.

Outside departures, who may decide such a request follows the rule at read and
decide time, not its assignments: the inbox shows it to every current decider
but the requester, and a decider without a pending assignment takes one over
through the same re-route when deciding (`decidePersonalDetailsRequest`), so a
demoted admin or a revoked grant never strands it. Every such decider can act:
the approval inbox opens to anyone the rule makes a decider, whatever their
employee role or approval rights, showing them that kind alone
(`resolveApprovalInboxAccess`), so `kept_by_others` never rests on someone locked
out of the inbox. The release still matters for notifying a new decider and for
the `no_reviewer` review.

## Scoped manual retry

**Retry** on a failed follow-up item queues exactly that task of that
organization again with a fresh attempt budget. Only failed work can be retried,
so a retry never races a worker that owns the task. A notification whose
delivery outcome is unknown (the worker stopped mid-send) fails as
`delivery_ambiguous` instead of resending; retrying it is an explicit decision to
send again.

## Membership versus employment

### Contract resolution across employment periods and leaving dates

- Daily contract resolution (`src/lib/contracts/`) scopes confirmed employment terms and schedules strictly to the active `employment_period_id` (half-open `[started_at, ended_at)`) in the employee's calendar timezone. Days outside an employment period (after a departure cutoff or between stints) require zero work minutes.
- On a same-day departure and rehire, calendar-day consumers (Preview, Work Balance, Absences, Presence, Payroll) deduplicate the shared calendar date once using the rehire stint active at end-of-day, while instant clock-out break snapshots (Time Tracking ADR-0003, v2 evidence) capture the exact `employmentPeriodId` and `policyVersionId` active at the clock-out instant.
- Work policy assignments remain capped/deactivated at the departure cutoff (`closeEmploymentWindows`), while confirmed terms no longer write legacy `syncTermsPolicy` projections into `work_policy_assignment`.

- **Membership** (organization access) and **employment** (periods, terms, time)
  are separate, but losing membership ends employment: member removal (owner-only
  *Remove access*, leaving the organization, rejecting a pending member) and
  SCIM deprovisioning are deactivations (Organization ADR 0011). They switch the
  employee off and record a pending deactivation that the follow-up applies (see
  *Follow-up deactivation*). The removal dialog says so and suggests *Deactivate*
  for choosing replacement managers.
- Coming back through an invite code, pending-member approval, provisioning
  (invitation acceptance, `addMember`) or a SCIM re-enable switches a
  deactivated employee on and runs a reactivation (see *Reactivation*).
- None of these paths can reactivate an employee whose employment an effective
  departure ended; the database guard keeps them inactive and no reactivation is
  recorded. Access returns only through a rehire.

## Former employees and the current roster

A deactivation and an effective departure both make a **former employee**
(Organization glossary, Organization ADR 0006). One rule decides who is on the
**current roster** (#1438): `onCurrentRoster(organizationId, columns?, now?)` in
`apps/webapp/src/lib/employee-lifecycle/current-roster.ts`, organization-scoped,
active, and not past a due departure (the same live check as
`employeeHasOrganizationAccess`).

- **Roster views** filter with it: dashboard team widgets and counts, `/team`,
  pickers, team and project member lists, bot commands, digests and escalation
  targets, and manager notice recipients. Lists people manage hide former
  employees behind *Show former employees*. Settings → Employees opens on
  *Current*, which also lists pending invitation drafts.
- **Views of the past** keep former employees and mark them with
  `isFormerEmployee`: report selectors, the calendar selector, past team
  calendar days and the calendar feed up to today, `/team/driving` rows.
- **Role saves** refuse a former employee through
  `current-roster-guard.ts`; removals always work. Most saves refuse only
  employees they add, so a form that still lists a former holder can be saved.
  Vacation policy and approval group saves refuse every former employee.
  Expense-officer and personnel-file-officer *scopes* may still name former
  employees, because their last reports are still owed and their files stay
  managed; payroll access scope refuses newly named former employees.
- **Actionable manager notices** (the shift pickup request) go to the current
  admins when every manager the employee had is former; informational ones are
  dropped.
- **Guard**: `current-roster-surfaces.test.ts` lists every roster surface and
  view of the past, checks every other employee query in listed modules, and
  keeps hand-written `employee.isActive` checks from growing beyond
  `raw-employee-active-checks.json`.

## Employment ending

One module ends everything an employee holds when their employment ends
(#1624, spec #1590): `apps/webapp/src/lib/employee-lifecycle/employment-ending/`.
Its participants run in this fixed order (`participants.ts`):

1. equipment responsibility (`organization/equipment/employment-ending.ts`):
   captures the employee's teams and needs the open employment period, so it
   runs first; outstanding returns stay actionable (Organization ADR 0008)
2. driving licence employment, under its organization lock
   (`organization/driving-licence/employment-ending.ts`)
3. held expense officer, payroll access and personnel file officer grants
   (`employment-ending/officer-grants.ts`)
4. open and submitted document requests, cancelled silently
   (`personnel-file/document-request-employment-ending.ts`)
5. open personal details change requests of every part, cancelled silently
   (`organization/personal-details/employment-ending.ts`, #2075, #2111)
6. emergency contacts and private phone number, deleted silently
   (`organization/emergency-contacts/employment-ending.ts`, #2111)
7. kiosk badges (`time-tracking/kiosk/badge-employment-ending.ts`)
8. kiosk fobs (`time-tracking/kiosk/fob-employment-ending.ts`)
9. report share links (`projects/report-share/employment-ending.ts`)
10. deputy assignments (`employment-ending/deputy-assignments.ts`)

- **Interface.** `endEmployment(tx, ctx)` returns `{ applied, afterCommit }`:
  the participants' after-commit steps (a deactivation's deputy notices), in
  participant order, which the cause's caller runs after its commit on
  `ctx.database`, its own client;
  `previewEmploymentEnding(reader, ctx)` returns each participant's plan without
  writing; `reactivationItems(applied, { employeeId })` lists the reactivation
  checklist items. `ctx` carries `organizationId`, `employeeId`,
  `employmentPeriodId`, `at` (the cutoff), `now` (when it is recorded),
  `timeZone`, `actorUserId`, `audit` and the `cause`:
  `{ kind: "departure", departureId, mode }` or
  `{ kind: "deactivation", deactivationId, reason, auditMetadata? }`.
  Participants derive their audit reason and metadata (`{ reason, departureId |
  deactivationId, employmentPeriodId }`, plus a follow-up deactivation's
  `auditMetadata` such as `{ actorKind: "system", connectionId }`), badge and
  fob end reasons and equipment mode from it.
- **Participant.** `{ key, plan(reader, ctx), apply(tx, plan, ctx),
  reactivationItems(applied, subject) }`. A plan reads with the predicate its
  apply ends by; an apply ends what is still held (a second run ends nothing)
  and records what it ended. Adding one is its adapter plus a line in
  `participants.ts`. Every cause runs every participant.
- **Where it runs.** The cause calls it inside its transaction after the
  lifecycle locks and after write-locking the employee row (`FOR UPDATE`, so a
  concurrent kiosk fob registration either committed before or is refused),
  before it switches the employee off. The cause's own roster areas run after
  the switch-off.
- **Lock order.** The driving licence lock is taken after equipment's. That is
  safe: everyone else takes the organization row (driving licence `FOR SHARE`,
  equipment `FOR UPDATE`) before either advisory lock, and the cause already
  holds that row exclusively, and nobody takes the two locks in the other
  order outside a lifecycle transaction.
- **Checklist.** Officer, equipment officer and verifier grants, kiosk badges,
  driving authorizations, cancelled document requests (linked to the personnel
  file), cancelled personal details change requests and deleted emergency
  contacts and private phone number (linked to the employee's page) and share
  links have items; kiosk fobs, deputy assignments and equipment returns have
  none.
- **Causes.** Departure, deactivation and the non-interactive deactivation
  (which the backfill and the follow-up deactivation of member removal and SCIM
  deprovisioning run) all call it; none calls a participant directly.
  - *Departure* (#1626, `transition.ts`): once the departure is re-authorized,
    it write-locks the employee row and calls `endEmployment` with cause
    `{ kind: "departure", departureId, mode }`, `at` the cutoff, `now` the
    processing instant, its frozen timezone and its initiator as actor; then
    it marks the departure effective, closes the period and switches the
    employee off. It keeps everything that is its own: the authority check,
    the employment windows, clock-out, the approval handover capture, the
    follow-up reviews and tasks. Its audit rows commit with it and are not
    forwarded (the transaction may be retried). It has no after-commit hook,
    and its participants return no after-commit steps: the deputy participant
    queues durable `notify_deputy_release` departure tasks instead. A retried
    or obsolete transition is a no-op before it gets here, and every
    participant ends only what is still held.
  - *Deactivation*, the non-interactive deactivation, the backfill and the
    follow-up deactivation (#1629): see Deactivation.

  `departure-employment-ending.integration.test.ts` runs a departure and a
  deactivation against the same holdings and checks both end the same.

### Personal details change requests

The personal details module's participant cancels the employee's open
personal details change requests (bank account, health insurance and home
address, at most one each; any number of child requests) through their approval
workflows, so they leave the deciders' inboxes. It runs the approval engine in
the cause's transaction with the narrow capability
`personal-details-employment-ending` (only `cancel` on a pending
`personal_details_change` workflow, with its fixed reason), one part at a time
under the part's write lock, and re-reads every open request of the part under
that lock.
The requests settle as `cancelled`; each is audited value-free
(`personal_details.request_cancelled`, `bySystem`) under the ending's actor with
the cause's reason and ids. The personal details themselves stay unchanged.
Nobody is notified, as for document requests: the former employee no longer
reaches Z8 and none of their personal details changed. Reactivation reopens
nothing; the checklist counts the cancelled requests and the employee asks
again.

Lock order: every personal details write takes the organization row `FOR KEY
SHARE` before its part lock (`write-transaction.ts`), so it waits for a cause
holding that row instead of deadlocking against the ending. A request that
waited is then refused, since the employee has left. A decider's pending
`approval_release` task for a request that was cancelled meanwhile resolves as
`source_resolved`.

### Emergency contacts and private phone number

The emergency contacts module's participant (#2111, spec #2107) deletes the
employee's emergency contacts and private phone number, so the organization
keeps no third party's contact data it no longer needs. It takes the module's
write lock (`lockEmergencyContacts`: the organization row `FOR KEY SHARE`, then
the per-employee advisory lock, the order every save takes) inside the cause's
transaction and deletes whatever is stored then, not only what the plan
counted. A save that waited for the cause finds the employee gone and is
refused (`former_employee`). Each deletion is audited value-free under the
ending's actor with the cause's reason and ids: `emergency_contacts.changed`
with the removed count, `private_phone_number.changed` with `outcome:
"removed"`; nothing is audited when nothing was stored. Nobody is notified. The
plan and the ledger record only how many contacts and whether a phone number
were deleted. Reactivation brings nothing back; the checklist names the deleted
contacts and phone number, so the employee enters them again.

## Deactivation

*Deactivate* (Settings → Employees and the members table, while the release
gate is closed) has the consequences of a departure taking effect, at the
moment of deactivation (#1440, Organization ADR 0006). What the person holds
ends through Employment ending; the roster area modules live in
`apps/webapp/src/lib/employee-lifecycle/deactivation/`.

**Consequences**, each audited under the acting admin with
`{ reason: "employee_deactivated", deactivationId, … }`:

1. **Manager links** end in both directions. A report who keeps another current
   manager just loses this one; that manager becomes primary when the ending
   link was the primary one (`manager.removed`, `manager.primary_changed`). A
   report who would be left with no current manager gets the replacement the
   admin picked: a current admin or manager with an approved membership, never
   the report (`manager.assigned`). A report who is a former employee just loses
   the link (`formerReports` in the plan): no replacement is asked for, and a
   former employee never gets a new manager.
2. **Team memberships, the person's own project assignments and project
   manager links** end (`team.member_removed`, `project.assignment_removed`,
   `project.manager_removed`). A team's project assignment stays.
3. **Approval duties** in the current stage of a pending canonical workflow are
   captured as handover tasks under the deactivation and delivered by the worker
   through the departure's handover: to the replacement picked for that
   requester (only a pick the manager links validated: the requester is a report
   who needs one and the pick is eligible), else to the stage's reviewers
   re-resolved without the person, else they become *Approval duties need a
   replacement* reviews. Later stages naming only the person and legacy-only
   duties become reviews at once. Their own submitted requests stay decidable.
   Each task and review is audited (`approval_duty.handed_over`,
   `approval_duty.review_raised`, target `deactivation_follow_up`); transfers
   also carry `reassignment_metadata.offboarding.deactivationId`. The
   maintenance scan (`runEmployeeDepartureMaintenance`) delivers a
   deactivation's tasks while the release gate is closed; departures and their
   tasks stay behind the gate.
4. **Shifts** starting after the instant (by their wall-clock time in the
   organization's zone, drafts too) are unassigned and stay open
   (`shift.unassigned`). Past and running shifts stay. The person's current
   managers, else the organization's owners and admins, get one
   `employee_deactivation_shifts_opened` notice with the count.
5. **Absences** that start after the day they left (the instant as a date in
   the organization's zone), pending or approved, are cancelled through the
   normal cancellation path with the `employee-deactivation` system capability,
   which frees the allowance (`absence.cancelled`). Absences spanning that day
   are kept and listed in the preview, and so are later ones that touch a closed
   month (`absencesInClosedMonths`): the closed month refuses the cancellation
   until it is reopened. The after-commit work (sick note cleanup, deputy
   notices) runs on the caller's database client.
6. **What the person holds** ends through Employment ending, before the
   switch-off: equipment responsibility (with the equipment officer grant),
   driving authorizations (also suspended ones) and the verifier grant, held
   expense officer, payroll access and personnel file officer grants, open and
   submitted document requests (silently, as at a departure), kiosk badges,
   the kiosk fob, the person's report share links and their deputy duties
   (#1014). `applied.employmentEnding` records, per participant, what was
   actually ended. A badge stores the reason `revoked` and a fob `removed`;
   every audit row names the deactivation (`{ reason: "employee_deactivated",
   deactivationId, employmentPeriodId }`).
7. **Retention**: the instant counts as the end of employment (see Personnel
   file retention). The paid seat is released (see Billing reconciliation).
8. **Equipment**: outstanding required returns become due on the organization-local
   deactivation day unless an explicit date is earlier. Primary and secondary teams
   are captured before removal so currently authorized officers can follow up former
   employees. Reactivation restores no grant and preserves old equipment deadlines and
   deactivation lineage, including historical holdings entered after the employee left.
   Physical key/fob receipt never restores its revoked credential. See the
   [equipment reference](equipment-return-tracking.md).

**Preview.** *Deactivate* opens a dialog served by
`previewEmployeeDeactivationAction` (`deactivation/preview.ts`): the same
authorization and owner rules as the action, then
`planDeactivationConsequences` (`deactivation/plan.ts`), which lists every item
above with replacement-manager pickers. A new pick asks for the preview again.
The preview is advisory and takes no locks; the deactivation recomputes the
plan in its transaction with the same predicates, and the action refuses with
`refusal: "replacement_required"` while a report has no eligible replacement.
The acceptance suite (`deactivation/deactivation.integration.test.ts`) checks
that the preview lists exactly what the server applied. The browser gets the
plan without the planner notice's recipients (`DeactivationPreview`), which are
other users' ids and stay on the server.

**One module (#1638).** The deactivation module owns its locks, the apply
sequence and the after-commit work. It has one entry per caller:

- `deactivate(database, command, dependencies?)` (`deactivation/command.ts`)
  for an admin's Deactivate. In its own transaction it takes the locks, replays
  a request ID it has seen, checks the owner rules (`checkLifecycleTarget`),
  and plans or refuses. A fresh deactivation commits its ledger row,
  consequences and `employee.deactivated` audit entry together. After commit
  it forwards the audit, runs the consequences' after-commit steps, revokes the
  person's sessions, recounts seats and pauses their scheduled exports. It returns
  `deactivated`, `replayed`, `unchanged` (already a former employee), `refused`
  (a report needs a replacement) or `rejected` (a target rule, or no such
  employee). It throws for a request conflict and passes on the database's
  owner-invariant error. A failed after-commit step or session cleanup is a
  warning; a failed export pause is passed on, with the deactivation committed.
  The four effects outside the database are an optional `effects` dependency,
  which tests replace.
- `runNonInteractiveDeactivation` and `completePendingDeactivation`
  (`deactivation/non-interactive.ts`), see below.

All three run one internal sequence (`deactivation/sequence.ts`):
`inDeactivationLocks` takes the locks, `applyRecordedDeactivation` applies
everything once the ledger row exists, and `runAfterCommitSteps` runs the
after-commit steps. The sequence has two modes. In the interactive mode it
switches the employee off itself and stores the planner notice for a replay. In
the non-interactive mode the employee is already off, so it only stores the
instant, and it returns the reports left with no current manager.
`deactivateEmployeeAction` keeps the session and org-admin check, input
parsing, the wording of refusals and the cache revalidation.
`deactivate.integration.test.ts` checks the locks, replay, target rules and
after-commit order through `deactivate` against PostgreSQL.

**Request IDs and replay.** `deactivateEmployeeAction({ employeeId, requestId,
replacementManagers })` records one `employee_deactivation` row per request ID
(unique per organization) with the fingerprint, the instant, the picks, the
applied ids (`applied`, the #1441 checklist source) and the replay result. The
same request again returns its first result and repeats only the after-commit
work that is safe to repeat: session revocation, seat recount, export pause,
the planner notice and the deputy notices (both keyed, so nothing is sent
twice) and calendar deletions. Audit rows and the self-service absence notices
are not repeated; a deactivation reactivated since repeats nothing. The same
request ID with other picks is refused (`refusal: "request_conflict"`). The
history event `employee_deactivated` (`employee_departure_event`, no departure)
is written when the employee has an employment period.

**Lock order** (`inDeactivationLocks`), all in one transaction, so that the
deactivation never waits
on a guard it should already hold while another writer waits on it: the absence
and period
submission approval write gates (rank 2, shared, via `withAuthorizationMutation`'s
`beforeProtection` hook), the exclusive organization configuration guard
(rank 3, `organizationWide: true`), the user guards (rank 4) of the person,
their reports, their own managers and the picked replacements, the employee
coordination guard, then the organization row `FOR UPDATE`. The plan is computed
under these locks, the deactivation is recorded, the employee row is locked
`FOR UPDATE` and Employment ending ends what the person holds; then the
employee is switched off with `deactivated_at = <instant>` and the roster
areas apply in order: manager links, team links, approval duties, shifts,
absences. Notices and other external effects run after the commit.

**Follow-up.** The employee page shows the deactivation's handovers and reviews
where a departure's show, with the instant in the organization's zone; reviews
are resolved and replacements assigned the same way
(`assignDepartureReplacementAction` accepts `deactivationId`). *Reactivate*
restores nothing and marks the open deactivation reactivated, so its pending
handovers stop (`employee_rehired`). It also resolves the deactivation's open
reviews and completes its undelivered tasks as obsolete (outcome `obsolete`),
each audited as `deactivation.follow_up_closed` with
`{ reason: "employee_reactivated", deactivationId }`: nobody could see or
resolve them once the person is current again. A task a worker holds at that
moment finishes on its own. A deactivation principal that names a row it does
not match is denied as `deactivation_mismatch`, and a deactivation that no
longer holds as `deactivation_not_effective`.

**Non-interactive deactivation (#1627).** `runNonInteractiveDeactivation`
(`deactivation/non-interactive.ts`) deactivates one employee nobody confirms:
someone already switched off (`is_active = false`) with no effective or pending
departure and no open `employee_deactivation` row
(`formerEmployeeWithoutDeactivation`). The caller names the actor, the reason,
when they left (`deactivatedAt`, or null when not recorded) and optionally the
instant the consequences apply from. In its own transaction it takes the lock
order above (no replacements are picked), re-checks the employee under the
locks and skips anyone it no longer applies to. Then it records the `employee_deactivation` row, locks the employee row,
sets `employee.deactivated_at` to the row's instant (replacing an instant the
switch-off trigger wrote, audited as `employee.updated`), runs Employment
ending and the roster areas with `replaceManagers: false`, stores the outcome,
and writes the `employee_deactivated` history event for a recorded instant. It
never refuses: reports who would be left with no current manager keep the link
and are returned (`reportsWithoutManager`); the caller tells the current admins
(`reportsStillWithoutCurrentManager` narrows the list to those still without
one, then `notifyFormerEmployeeReportsWithoutManager`). Audit forwarding and
the after-commit steps run inside the call; failed steps come back as
`warnings`. The ledger row is the idempotency marker, so a second run changes
nothing. `planNonInteractiveDeactivation` plans the same thing without writing.
`completePendingDeactivation` is its second entry point, for a row recorded
pending (below): same locks, no new row.

**Follow-up deactivation (#1629, Organization ADR 0011).** Member removal and
SCIM deprovisioning are deactivations. A deactivation has four reasons:
`employee_deactivated` (an admin), `employee_deactivation_backfill`,
`member_removed` (admin removal, leaving, pending rejection) and
`scim_deprovisioned`, and a `status`: `applied` (every admin and backfill
deactivation), `pending` or `withdrawn`.

- **The hook.** The removal and SCIM hooks already hold the removed user's
  guard, so they cannot take a deactivation's locks. They keep switching the
  person off (membership off, `is_active = false`, sessions deleted) and end
  nothing the person holds, deputy duties included; in the same transaction
  `recordFollowUpDeactivation`
  (`deactivation/follow-up-record.ts`) records a `pending` row: `deactivated_at`
  is the instant the switch-off trigger stored (copied in SQL, so it equals
  `employee.deactivated_at` to the microsecond), `created_by` is the removing
  admin, else the removed user (SCIM: the deprovisioned user), the period is
  the current one (read without writing), and `metadata` is `{ actorKind:
  "system" }` plus the SCIM `connectionId`. It reads and inserts only: no lock
  beyond the removal's. Nothing is recorded when the transaction did not switch
  the employee off (a retried cleanup, someone already former), when a
  departure took effect or is pending, or when an open deactivation exists.
  A pending row counts as an open deactivation everywhere: the person is a
  former employee from the removal moment.
- **The follow-up.** `runFollowUpDeactivations` (`deactivation/follow-up.ts`)
  runs at the start of every employee departure maintenance scan
  (`cron:employee-departures`, every minute), with the release gate open or
  closed. It completes pending rows oldest first (50 per run), each in its own
  transaction through `completePendingDeactivation`: under the deactivation's
  locks it re-reads the row `FOR UPDATE`. A row no longer pending is skipped. A
  row whose person came back first (a reactivation stamped `reactivated_at`, or
  the employee is on the current roster again) becomes `withdrawn` and ends
  nothing. Otherwise the full consequences apply from the recorded instant,
  under the recorded actor, reason and period, with `replaceManagers: false`;
  every audit row carries the row's `metadata` (`actorKind: "system"`,
  `connectionId`), and the row becomes `applied`. Reports left with no current
  manager keep the link, and the row is marked `reports_notice_pending` in the
  same transaction. After the pending rows, the follow-up sends every owed
  notice: the current admins get one `former_employee_reports_without_manager`
  notice for the reports still without a current manager, keyed by the list,
  and the marker is cleared. A failed send keeps the marker, so the notice is
  retried on the next run until it is sent, and sent once.
- **Retries and idempotency.** A failed row stays pending and is retried on the
  next run, without limit; failures (and failed notices) are logged and
  returned in `followUpDeactivations.errors`. An applied or withdrawn row is
  never applied again.
- **Withdrawn.** Coming back before the follow-up ran is a reactivation (see
  *Reactivation*): it stamps the pending row too. A withdrawn row always has
  `reactivated_at` (constraint `employeeDeactivation_withdrawn_check`), shows no
  reactivation checklist, and never hides an older deactivation's checklist.
  A SCIM disable and re-enable before the follow-up runs therefore keeps
  everything.

**Backfill of earlier deactivations (#1442).** Employees deactivated before
#1440 get its consequences once, through the one-off script
`bun run employees:backfill-deactivations` (`apps/webapp/scripts/backfill-former-employees.ts`,
library `deactivation/backfill.ts`; deploy steps in `deploy/README.md`). It is a
dry run unless `--apply` is given. The real run applies each employee through
the non-interactive deactivation; the dry run plans with
`planNonInteractiveDeactivation`, so it reports exactly what the real run
applies, and writes nothing. It handles the employees the non-interactive
deactivation applies to.

- **When they left**: `employee.deactivated_at` if already set, else the latest
  surviving `employee.deactivated` audit entry or SCIM `leave` event
  (`user_lifecycle_event`), unless a later `employee.reactivated` entry, SCIM
  `join` or the start of the current employment period undid it. The recovered
  instant is written to `employee.deactivated_at` (the trigger is not involved,
  audited as `employee.updated` with the backfill's reason) and gets the
  `employee_deactivated` history event. For an instant already on the employee,
  the action's `employee.deactivated` audit entry written just after it (within
  minutes) is matched: its admin is the actor, and the history shows the
  deactivation once. Member removal writes no such evidence. Audit entries live
  365 days. Without evidence the date stays *not recorded*.
- **Consequences** apply from the run instant (user decision 2026-10-24): the
  recovered instant is kept only as when they left (`deactivated_at`, *Former
  since*), so no past shift is reopened and no past absence cancelled. They run
  with `replaceManagers: false` and the reason `employee_deactivation_backfill`.
  Audit rows are attributed to the admin whose audit entry deactivated the
  employee, else to the organization's longest-standing current owner (or
  admin). A report who would be left with no current manager keeps the link.
  Through the non-interactive deactivation it runs Employment ending in full,
  so it also ends equipment responsibility, document requests and deputy duties
  (the absent employees are told after the commit).
- **Record**: one `employee_deactivation` row per employee (reason
  `employee_deactivation_backfill`) is the idempotency marker. Its
  `deactivated_at` is when they left: the recovered instant, else the run
  instant, while `employee.deactivated_at` stays NULL. The reactivation
  checklist then says the date is not recorded. The approval handover (`offboarding-authority.ts`) treats such a
  row as effective while the employee stays off without an instant. The
  absence cancellation capability takes the row's instant in place of the
  missing one. The offboarding view marks the row `dateNotRecorded`.
- **Admins told**: each organization whose reports keep only a former manager
  gets one `former_employee_reports_without_manager` notification per current
  owner and admin. The notification lists the reports and links to the
  employee page (Settings → Employees when there are several). It is keyed by
  the listed reports.
- Each employee is applied in its own transaction, in the lock order above. An
  absence in a closed month is kept and listed rather than failing the
  employee. An employee that fails is listed, and the run exits non-zero. A
  second run changes nothing.

## Reactivation

*Reactivate* (#1441) runs `executeReactivation`
(`apps/webapp/src/lib/employee-lifecycle/reactivation.ts`) inside the
lifecycle transaction: it switches the employee on (the 0283 trigger clears
`deactivated_at`, so they are on the current roster again and the personnel
file retention clock stops: retention reads a deactivated employee's open
period as ended at `deactivated_at`), stamps the open `employee_deactivation` row
with `reactivated_at`, `reactivated_by` and a server-generated
`reactivation_request_id`, and records the history event
`employee_reactivated` (`employee_departure_event`, no departure, metadata
`{ deactivationId }`) when the employee has an employment period. It restores
no grant, badge, fob, driving authorization, manager link, team or project link,
shift or absence; the acceptance suite asserts that.

**Every way back is a reactivation** (#1628). The invite-code join, the
pending-member approval, joining (`joinOrganization` in
`lib/employee-lifecycle/joining/`) and a SCIM re-enable (the reconciler's
`onEmployeeReactivated` hook) each make one call in their transaction (#1643):
`reactivateOnReturn(tx, { organizationId, employeeId, actorUserId, metadata? },
audit)`. It switches the employee on when they are off (the SCIM reconciler has
already done so, with its own ownership check). It then does the same ledger
work as *Reactivate* when the employee is on the current roster again and has
an open deactivation, and nothing otherwise: a departed employee the database
guard kept inactive (`current: false`) and an employee who was never
deactivated (`reactivationRequestId: null`) get no reactivation. The actor is
whoever brought them back: the approving admin, the joining or accepting user
(the added user for `addMember`, whose hook names no actor), or for SCIM the
user, with `{ connectionId }` in the audit metadata. The `employee.reactivated`
entry, with the `reactivationRequestId`, is recorded into the caller's
`AuditTrail` in the same transaction, so it commits or rolls back with the
ledger. After its commit the caller only forwards that trail to the external
audit service, where it opens the transaction (`withAuditTrail`, or
`queueAfterAuthTransactionCommit` for SCIM). *Reactivate* records the same
entry the same way (`executeReactivation`, #1640), with the actor's email as
`actorEmail` in its metadata, and forwards its trail after its commit. These paths serialize with Deactivate
through the user's exclusive configuration/access guard and do not take the
organization row lock.

**Checklist.** The ledger row keeps the applied consequences (`applied`) and,
since migration 0286, the plan they were applied from (`plan`, with only the
chosen replacements among the replacement options), so a deleted absence can
still be named. `loadReactivationChecklist` (`reactivation-checklist-store.ts`)
returns the checklist of the employee's latest deactivation once it was
reactivated and until an org admin dismisses it (`checklist_dismissed_at`,
`checklist_dismissed_by`; first dismissal wins, for every admin).
`buildReactivationChecklistItems` (`reactivation-checklist.ts`) lists exactly
what `applied` lists and links each item to where it is granted again: reports
and own managers to the employee pages, grants to their settings tabs, kiosk
badges to the employee page, driving authorizations to
`/team/driving-licence/<id>`, teams to `/settings/teams/<id>`, projects to
`/settings/projects`, shifts to `/scheduling`, absences to `/team/absences`,
share links to `/settings/report-share-links`, cancelled document requests to
the personnel file (`/personnel-files/<id>`). The items of what Employment
ending ended come from its participants (`reactivationItems`); rows stored
before #1624 keep their `accessEnds` shape and are still listed. Approval duties are not listed:
they were handed over. An ended kiosk fob is not listed either: nobody grants it
again, the employee registers a fob themselves at a kiosk. The dialog after *Reactivate* and the card on the
employee page are org-admin only (`employee-reactivation.actions.ts`).

**History.** `loadLifecycleHistory` (`lifecycle-history.ts`) lists the
`employee_deactivated` / `employee_reactivated` events plus, for older ones,
the surviving `employee.deactivated` / `employee.reactivated` audit entries
(kept 365 days). Those audit entries now carry `deactivationId` or
`reactivationRequestId`, so an entry of a recorded event is shown once. The
Contract & Work Model card shows them in the organization's zone, to everyone
who may read the employment history.

## Access grants

When the departure takes effect, the expense officer grant, the payroll access
grant and the personnel file officer grant the employee *holds* are revoked in
the departure's transaction (#750, #866). Each revocation is audited as
`expense_officer.grant_revoked`, `payroll_access.grant_revoked` or
`personnel_file.grant_revoked` under the departure's initiator, with metadata
`{ reason: "employee_departure", departureId, employmentPeriodId }`. Grants of
other officers that *name* the departed employee in their scope are untouched,
so that employee's last reports can still be reimbursed and their personnel
file stays manageable (the departed employee keeps no access to it).

## Equipment returns

The departure preview lists outstanding required equipment, quantities and effective
return dates. The server recomputes the equipment state when saving. Required returns
are due by the last working day in the departure's frozen organization timezone,
unless an explicit deadline is earlier. Moving or cancelling the schedule changes
only its derived deadline; explicit agreements and recorded handovers remain.

At the cutoff the employee's equipment officer grant ends and their teams are
captured for authorized follow-up before roster cleanup. Currently authorized
officers can continue receiving former employees' equipment within that scope;
owners and admins remain the fallback. **Equipment → Former employees / Outstanding
returns** shows unresolved returns. Lost or waived quantities close the obligation
without claiming physical receipt, and recovery never settles the same quantity twice.

A missing item never delays employment, access or paid-seat ending. Physical key or
fob receipt does not restore its credential. Rehire preserves old equipment
obligations and their original employment lineage, and does not restore a grant.

See the [equipment implementation reference](equipment-return-tracking.md#scheduled-departure-implementation-1545).

## Driving licence control

Driving authorizations, including suspended classes and person-wide suspension
state, end at the departure cutoff. Held driving licence verifier grants are
revoked at that same cutoff. Current verifier scope still permits reading an
ended employee's retained evidence; it never permits a new check while the
employee is departed. Employees lose their own access at the cutoff, including
when departure processing is delayed.

Check records and their supplements follow the driving licence policy's own
finite retention and legal-case holds. Departure does not delete them immediately
or apply Personnel File document retention. Rehire restores neither class
authorization nor verifier responsibility: a new original check and a separately
issued verifier grant are required. An old departure retry cannot affect the new
employment period. Old impediment reports remain historical evidence, rather
than being represented as resolved or applied to the new employment period.

## Kiosk badges

A kiosk badge (#889, Time Tracking ADR 0013) belongs to the employment period
it was issued in. Kiosks stop accepting it at the departure cutoff through the
employment access rule, also while departure processing is delayed; a scheduled
departure ends nothing early, and an edit or cancellation before the cutoff is
followed. When the departure takes effect, the badges of the ended period are
revoked in the departure's transaction (#1365), with `revoked_at` at the cutoff
(never before the badge was issued) and reason `employee_departure`, audited as
`kiosk_badge.revoked` under the departure's initiator with metadata
`{ reason: "employee_departure", departureId, employmentPeriodId }`. The
revocation names the ended period, so an old departure retry never touches a
badge of a later period. A rehire never revives a badge: a manager issues a new
one, which belongs to the new period; the employee card offers it only while
the employee has access. The kiosk PIN keeps its own rules and is left as is.

## Kiosk fobs

A kiosk fob (#1358, Time Tracking ADR 0014) is bound, like a badge, to the
employment period it was registered in. A fob only selects the employee; the
kiosk PIN still proves. Kiosks stop selecting anyone by it at the departure
cutoff through the employment access rule, also while departure processing is
delayed; a scheduled departure ends nothing early, and an edit or cancellation
before the cutoff is followed. When the departure takes effect, the fobs of the
ended period are ended in the departure's transaction (#1509, through
Employment ending), with `ended_at` at the cutoff (never before the fob was
registered), reason `departure` and `ended_by_user_id` the departure's initiator,
audited as `kiosk_fob.ended` under the initiator with metadata
`{ reason: "employee_departure", departureId, employmentPeriodId }` (before
#1626 the metadata reason was `departure`). An old departure
retry never touches a fob of a later period.

A link whose employee no longer has access but whose departure was not
processed yet never selects, and it does not block the card: when someone else
registers it, that link is ended first, as the departure would end it. A
deactivation ends the fob too (reason `removed`, see Deactivation).

A rehire never revives a fob, and an ended link is never reopened: the employee
registers the card again at a kiosk, which links it to the new period. Once
ended, the card may be registered by someone else. The fob is in the
employee's personal data export (Integrations, `kiosk_fobs`: serial number,
registered at and where, ended at and why); kiosk badges are not. Fob rows are
deleted with the employee's record and with the organization (foreign-key
cascades).

## Report share links

When the departure takes effect, every report share link the employee created
that was live at the cutoff is revoked in the departure's transaction (#1622,
Organization ADR 0006, through Employment ending), as at a
deactivation: `revoked_at` at the cutoff (never before the link was created),
column reason `creator_lost_access`, `revoked_by` the departure's initiator,
and the snapshot deleted. Each is audited as `report_share_link.auto_revoked`
under the initiator with metadata
`{ reason: "employee_departure", departureId, employmentPeriodId }`. Links that
expired before the cutoff are left to the expiry sweep, and links of other
employees are untouched. A retried departure revokes nothing twice. A rehire
never revives a link.

## Absence deputies

When the departure takes effect, the employee is cleared as **deputy** on every
pending or approved absence of the organization that has not ended at the
cutoff (#1014), in the departure's transaction. "Not ended" is the absent
employee's own day (user timezone, then organization, then UTC); ended absences
keep their historical deputy. Each cleared absence is audited as
`absence.deputy_changed` under the departure's initiator with metadata
`{ actorKind: "system", reason: "employee_departure", departureId, employmentPeriodId }`
and queues one `notify_deputy_release` task, which tells the absent employee
and their eligible managers (never the departed person) that the deputy is no
longer available. A deputy-required absence then shows *Deputy missing* on the
team absence page until someone names a new deputy. While a departure is
scheduled, the departure card lists *Deputy on running or upcoming absences: N*,
counted with the same rule, so the handover can arrange new cover.

Deactivations outside a departure clear the deputy the same way, through
Employment ending in their own transaction, with the deactivation's audit
metadata (`{ actorKind: "system", reason, deactivationId, employmentPeriodId }`):
*Deactivate* (`employee_deactivated`, audited under the acting admin), member
removal or leaving (`member_removed`, under the removing or rejecting admin,
otherwise the removed member's own user) and SCIM deprovisioning
(`scim_deprovisioned`, under the deprovisioned user, with the connection id).
The deputy participant returns the notices as an after-commit step, which the
deactivation's caller runs. Member removal and SCIM deprovisioning release
nothing in their own transaction: their follow-up deactivation (#1629) does,
so a person re-added or re-enabled before it runs stays deputy. A rehire or
reactivation restores nothing.

## Personal data reminder

Personal data self-service on **My data** ends at the cutoff; afterwards only an
admin export reaches the employee (Organization ADR 0003). Recording a departure
with a future cutoff, or moving its cutoff, queues one
`notify_data_export_reminder` task (#1173). The worker tells the departing
employee, in-app and by email, to download their data on My data before the
cutoff day, shown in the departure's organization zone. Re-saving without a new
cutoff queues nothing; *Offboard now* has no future cutoff and sends nothing. At
delivery the task sends only while the departure is still pending with the same
future cutoff and no later reminder supersedes it; kiosk-only employees are
skipped, because their notifications would go to their managers.

## Rehire

*Rehire employee* is offered after an effective departure. It requires approved
membership; otherwise re-invite first. Confirm role, team, primary manager, work
policy and all contract terms. The new period starts at the server's instant,
and its terms start on the organization-local date of that instant, so terms
dated on the rehire day replace them (#1162). Terms dated before the rehire day
are refused. The gap between periods is shown in the employment history, which
is grouped by stint (legacy periods without a recorded start show *Date not
recorded*). A rehire never restores expense officer, payroll access or
personnel file officer grants; an admin must grant them again. Nor does it
revive a kiosk badge (issue a new one) or a kiosk fob (the employee registers
it again at a kiosk).

### Engagement kind: employees and External Contractors

Every employment period records its `engagement_kind` (`employee` or
`contractor`, #1995); `employee.engagement_kind` is the kind in force today.
Migration 0328 refuses any change of a period's kind and any change of the
employee's kind while an open (or reopenable legacy) period has another kind,
so historical stints keep their exact legal status. Converting contractor ↔
employee is therefore a departure (scheduled, immediate or retrospective)
followed by a rehire that names the new period's kind. A contractor period gets
no employment terms and no work policy; a rehire as employee still requires
them. Ending a contractor period runs the same Employment ending participants,
clock-out, session revocation and `billing_sync` as for an employee, but opens
no `payroll_reconciliation` review (payroll reconciliation is employee-only);
`work_after_cutoff` reviews still apply. Active contractors count as billable
seats like employees until their engagement ends.

### A membership that needs a rehire

A former employee whose departure took effect can regain an approved membership
by accepting an invitation, redeeming an invite code, being approved as a
pending member, or signing in through the organization's identity provider.
Joining then keeps them off the current roster, and its outcome is
`membership_only` (#1672). Who is told:

- **The approver of a pending member** sees it on the pending members card,
  with *Start rehire*, which links to the employee's page.
- **The admin who sent the invitation** gets the `former_employee_needs_rehire`
  notification. Without a recorded inviter, the organization's current owners
  and admins get it.
- **The organization's current owners and admins** get the same notification
  for an invite code that needs no approval, a direct member add, and an SSO
  sign-in that creates the membership. A later SSO sign-in with the kept
  membership tells nobody again.
- **The person** sees *Your employment here has ended* in place of the
  employee-profile card, asking an administrator to rehire them.

Joining sends the notification after the membership commits, as best effort,
keyed by membership and recipient, so a retry sends nothing twice. The warning
comes after the membership is granted, not before.

## Personnel file retention

A departure starts the retention of the employee's documents (#870): a
document's retention start is the end of the later of the year of the last day
of employment (in the organization's timezone) and the year of its document
date. Once the category's retention period has passed, the document is listed
as *due for deletion* and is purged only when a personnel file officer confirms.
The open period a rehire creates stops the clock: none of the employee's
documents is due while they are employed again. A deactivation ends the
employment the same way (#1440): while the employee stays deactivated, their
open period counts as ended at `employee.deactivated_at`, read by the shared
loader `lib/personnel-file/retention-employment.ts` for both the documents'
due list and the deletion of document requests. Reactivation clears that
instant, which stops the clock again. Someone deactivated before the instant
was recorded (migration 0283) has no retention start until the #1442 backfill
recovers it. Their documents are listed as *retention start unknown*, and stay
listed there when no evidence of the date survives. A former employee whose
employment end was never recorded (no employment period, or only a legacy
period without an end) has no retention start: their documents are listed
separately as *retention start unknown*, never counted by the daily reminder,
and purged only when an officer reviews and confirms them. A purge also
removes the document's descriptions (title, file name, ZIP entry names and
free-text reasons) from every audit record about it (#923). The records
themselves, with the actor, the employee, the category, the dates and their
timestamps, stay until the 365-day audit-log cleanup.

## Billing reconciliation

A billable seat is an approved member who is not a former employee (#1439):
not deactivated, not departed (effective, or past the cutoff of a due departure
that would take effect). This holds whether or not the release gate is open. A
member without an employee profile counts until the release; afterwards a seat
requires an employee profile. Departure and rehire each queue a `billing_sync`
task that recomputes the current count and delivers it in order; an uncertain
Stripe outcome is reconciled rather than blindly resent. Local seat counts are
updated even when Stripe is disabled.

*Deactivate* and *Reactivate* have no departure to hang a task on, so they
reconcile the organization's seats after the commit, as member removal does
(`reconcileBillingSeatsForOrganization`, only while billing is enabled). A
failed delivery is logged, and the hourly billing seat reconciliation job
settles it.

## When a former employee left

`employee.deactivated_at` (migration 0283) is kept by a trigger: set to the
transaction's now when `is_active` turns false without the writer naming an
instant, cleared when it turns true. A departure taking effect writes its own
cutoff. `employee_left_at(...)` returns the later of the latest departure that
ended access and `deactivated_at`, so a rehire followed by a deactivation
reports the deactivation; `employee_left_on(...)` gives that moment as the
organization-local date. Read them through `readEmployeeLeftOn`,
`employeeLeftAt`, `formerSinceDate` or `formerEmployeesAmong`; views show
*Former since <date>*, or *date not recorded* for employees deactivated before
0283 whose date the #1442 backfill could not recover from surviving evidence
(see Deactivation).

## Release gate and rollback

`EMPLOYEE_OFFBOARDING_RELEASE_READY` in
`apps/webapp/src/lib/employee-lifecycle/release.ts` controls whether new
departure, past-departure correction/backfill, and rehire commands (and previews)
are accepted and whether the maintenance job runs. Review resolution,
replacement assignment and retries stay available regardless.

**Status: open.** Verified under #1931 (completing #341 task 3.7 and Spec #1921
release-gate verification) against a real PostgreSQL 16 database migrated via
`runBoundaryAwareMigrations` through `0327` and a production Next.js build
(`WORK_POLICY_VERSIONING_ENABLED=true`):

- Automated release gates passed: complete unit suite, Docker migration target
  runtime tests, static contract-read boundary guard, Tolgee EN/DE catalogs,
  organization action coverage, current-roster surfaces, complete PostgreSQL
  integration suite (including `acceptance.integration.test.ts`,
  `billable-seat-count.integration.test.ts`, `final-payout.integration.test.ts`,
  `employee-departures.integration.test.ts`, Drain Gate 1 & 2 matrix, and
  10k-employee + 1,000+-policy latency benchmarks), `oxlint`, `oxfmt`,
  `tsc --noEmit`, and `CI=true bun run --filter webapp build`.
- Live headless Chromium browser verification passed in both English (`/en/...`)
  and German (`/de/...`) with zero console errors, zero uncaught page errors,
  and zero HTTP 500s across:
  - **Settings -> Contracts** (`Defaults`, `Templates`, `Work Policies`,
    `Bulk & CSV`, `Reviews & Conflicts`): 1-step org default setup, primary
    team default override + preview, immutable template creation + previewed
    apply, future-dated work policy version + same-day replacement warning,
    CSV dry-run validation, and legacy-terms adoption/conflicts queue.
  - **Employee Detail & Offboarding** (`#employment-history`, `#offboarding`,
    `?review=<id>`, `/settings/employees`, `/settings/organization`): as-of
    date switcher, Term / Value / Source table, stint-grouped timeline,
    Remote -> Presence exempt preview & override, 4-kind § 12 TzBfG On-Call
    statutory copy, fixed-term agreement & extension + departure sync,
    team-move operational preview, Will Leave + searchable
    `ReplacementEmployeeSelect`, edit/reschedule, cancel, Offboard Now, Rehire
    (opening a second employment period), Has Left across closed payroll month
    + settled day + post-cutoff work (leaving closed/settled rows untouched and
    opening durable `payroll_reconciliation` + `work_after_cutoff` reviews),
    date-only correction keeping `status = 'effective'`, legacy former-employee
    backfill, and scoped-manager isolation (redirected from
    `/settings/contracts`, zero wages/terms/defaults/leaving dates on Employee
    Detail, wage-free policy-only assignment preserved).

### Spec #1921 operator rollout runbook

Deploy the unified contracts, versioned work policies, and leaving-date release
in strict drain-gate order:

1. **Drain Gate 0 (Prerequisite — #1922):** Deploy the ArbZG 7-column atomic
   work-policy update fix before any Spec #1921 migration so no running pod
   emits partial regulation writes.
2. **Phase 1 — Expand (`0318`–`0321`):** Run the migration target
   (`runBoundaryAwareMigrations` with `DB_ALLOW_CONTRACT_CONSTRAINTS` and
   `DB_ALLOW_POLICY_V1_SEAL` unset/`false`). Adds additive contract, policy
   version, review, and bulk-batch tables/columns, backfills legacy data, and
   installs concurrent indexes without blocking legacy writers.
3. **Roll out application pods (dual-compatible writers):** Deploy the new
   webapp/worker image (`WORK_POLICY_VERSIONING_ENABLED=false` initially if
   staging incrementally) and drain all pre-#1921 pods.
4. **Drain Gate 1 — Contract constraints (`0322`–`0326`):** Once zero legacy
   pods remain, run migrations with `DB_ALLOW_CONTRACT_CONSTRAINTS=true`.
   Validates and enforces NOT NULL, FK, overlap exclusion, and date-boundary
   constraints on contract/employment tables.
5. **Drain Gate 2 — Policy v1 seal (`0327`):** Once all running pods use the
   versioned policy writer, run migrations with
   `DB_ALLOW_CONTRACT_CONSTRAINTS=true` and `DB_ALLOW_POLICY_V1_SEAL=true`.
   Seals v1 policy snapshots and activates child-table immutability triggers.
6. **Feature & release activation:** Set `WORK_POLICY_VERSIONING_ENABLED=true`
   to enable future-dated policy version scheduling in the UI.
   `EMPLOYEE_OFFBOARDING_RELEASE_READY` is `true` in `release.ts` to accept
   departure, past-date correction/backfill, and rehire commands and run
   `cron:employee-departures`.

### Rollback boundaries

- **Disabling new commands (`EMPLOYEE_OFFBOARDING_RELEASE_READY = false`) does
  not undo effective departures.** Access and seat decisions for existing
  departures are enforced by the database regardless of the gate, and due
  departures still deny access at their cutoff. Review resolution, replacement
  assignment, retries, and `employee_deactivation` follow-up remain active.
- With the gate closed the maintenance job does not materialize or deliver;
  re-open it (or run the job) to finish pending follow-up.
- Setting `WORK_POLICY_VERSIONING_ENABLED=false` hides future-dated policy
  version scheduling in the UI while preserving all already-published versions.
- **Rolling back the schema after activation is unsupported**: migrations
  0071–0073, 0076, 0077, and 0318–0327 hold departures, periods, reviews,
  contracts, versioned policies, seat delivery and audit that other tables and
  access checks depend on.

## Operational checks

- If a local database was created with `drizzle-kit push`, install the access
  functions before running setup. See [schema push and repair](database-schema.md#commands).

- Real-PostgreSQL suites: `bun run --filter webapp test:approval-workflow-repository:integration`
  (includes `acceptance.integration.test.ts` with the ten cross-system scenarios).
- A departure stuck *pending* past its cutoff already denies access and the paid
  seat; the next `cron:employee-departures` run materializes it.
- A member removal or SCIM deprovisioning whose deactivation stays `pending`
  (`select * from employee_deactivation where status = 'pending'`) is retried by
  every `cron:employee-departures` run, gate open or closed; the run's
  `followUpDeactivations.errors` and the `FollowUpDeactivation` log name the
  failing row. The person already has no access and no seat meanwhile.
- Follow-up counts on the departure card come from persisted tasks and reviews,
  never from guesses.
