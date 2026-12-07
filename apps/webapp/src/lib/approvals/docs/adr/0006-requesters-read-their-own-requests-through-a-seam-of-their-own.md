---
status: accepted
---

# Requesters read their own requests through a seam of their own

My Requests, the workday timeline and period submission blockers read an employee's own requests across approval kinds, and a central loader queried every owning context's tables, re-parsed Approvals' time correction snapshots and spoke a string protocol (`title`, `subtitle`) that each reader parsed back. We decided that each owning context lists its own employee's requests as typed facts (dates, amounts, the work period a time correction is about) with their status and available actions, behind a seam separate from the Approval inbox, and that each reader writes its own words from those facts. The aggregator only merges, counts and orders.

## Considered Options

- **Reuse the Approval inbox seam (`CanonicalInboxRead`, `ApprovalInboxLocalizedText`, `ApprovalInboxValue`).** Rejected: the approver asks which assignments they may decide under which decision right, with triage, covering and paging; the requester asks what happened to their own requests. The kinds differ (the inbox has absence changes, manual time and policy clock-outs; My Requests has none), the status sets differ, and the inbox shows instants in a named zone while My Requests shows them in the viewer's.
- **Owners return localized text.** Rejected: the timeline needs facts anyway (which day, which work period), the two readers load different translation namespaces, and six contexts would write one screen's copy.
- **Derive the list from canonical workflows alone.** Rejected: expense claims and reports have no canonical adapter, compliance exceptions have no workflow (ADR-0005), legacy-mode absences have none, and owner states such as `returned`, `withdrawn` and `expired` are not workflow states.

## Consequences

- A time correction's list identity (its request or workflow) and its subject (its work period, which several requests may share) are separate: focus links and cancellation name the work period.
- Lifecycle mode stays inside the Approvals module that lists time corrections; My Requests, the timeline and period submission blockers share its eligibility rule.
- The requester seam and the Approval inbox seam stay two seams, even when they are deepened; a kind's two reads may sit side by side in its owning context.
