---
status: accepted
---

# Timely requests protect dated leave, and released days return to HR review

A vacation request submitted by an established deadline protects its days on or before it while pending, approval charges them to the original leave, and a denial or cancellation after the deadline must not let them lapse silently (#2081, Absences CONTEXT "Continuous incapacity for leave expiry", last paragraphs).

Allocation stays a read-time computation in the ADR 0006 charge order. Each charge carries its request's submission instant (`absence_entry.request_submitted_at`, written from the app clock at submission): a request submitted after a deadline never uses that leave, even for its days before it. An absence recorded without a request (a manager's record, an import) has no submission instant, so only its dates decide. Days of one date go in submission order. Approval changes only the status, so it keeps the allocation, and the expiry job, which counts pending and approved charges as used, debits each row once.

When a write releases vacation (a denial, a cancellation, an approved change request), it snapshots the days each passed-deadline earning-year row is charged with before the write and compares after it, in the same transaction and under the employee row lock the expiry job also takes. Each loss becomes a `vacation_leave_review` row in the leave's original earning year. The difference, not the absence, decides: another timely request that now uses the released days keeps them charged. A review carves its days out of the row: they lose its deadline, stay requestable, and are charged as undated leave of their year. An org admin keeps them, or documents why expiry stands and expires the days still unused, once; that reduces the receiving allowance's live carryover total, so the rows stay recognised.

We considered durable per-request allocation rows. They would pin every write path that changes an absence (sick-day overrides, re-dating, deactivation) and duplicate the reader's order; the snapshot difference gives the same totals with one seam.

## Consequences

- A passed deadline now counts only the days charged by it, whether or not the expiry job ran, so released days never reappear as spendable dated leave.
- A sick-day override that shrinks approved vacation releases days like a cancellation and keeps the split-off part's submission instant. Employment-date refreshes do not create reviews.
- Days released after their row's year was closed by its year-end are held for review in the open year (`held_in_year`), where they are requestable.
- German-protected leave past its 15-month deadline is checked as if HR had confirmed continuous incapacity when days are released, so a later confirmation never lapses days a timely request held (#2085).
- Days under review are undated: a year-end carries them in full whatever the cap or permission, as undated days of their row's successor (`undated_days`, migration 0354). HR can then no longer expire them through the review.
