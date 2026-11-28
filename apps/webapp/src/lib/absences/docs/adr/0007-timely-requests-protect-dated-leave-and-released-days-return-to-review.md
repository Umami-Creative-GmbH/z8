---
status: accepted
---

# Timely requests protect dated leave, and released days return to HR review

A vacation request submitted by an established deadline protects its days on or before it while pending, approval charges them to the original leave, and a denial or cancellation after the deadline must not let them lapse silently (#2081, Absences CONTEXT "Continuous incapacity for leave expiry", last paragraphs).

Allocation stays a read-time computation in the ADR 0006 charge order. Each charge carries its request's submission instant (`absence_entry.created_at`, now written from the app clock at submission): a request submitted after a deadline never uses that leave, even for its days before it. Days of one date go in submission order. Approval changes only the status, so it keeps the allocation, and the expiry job, which counts pending and approved charges as used, debits each row once.

When a write releases vacation (a denial, a cancellation, an approved change request), it snapshots the days each passed-deadline earning-year row is charged with before the write and compares after it, in the same transaction and under the employee row lock the expiry job also takes. Each loss becomes a `vacation_leave_review` row in the leave's original earning year. The difference, not the absence, decides: another timely request that now uses the released days keeps them charged. A review carves its days out of the row: they lose its deadline, stay requestable, and are charged as undated leave of their year. An org admin keeps them, or documents why expiry stands and expires the days still unused, once; that reduces the receiving allowance's live carryover total, so the rows stay recognised.

We considered durable per-request allocation rows. They would pin every write path that changes an absence (sick-day overrides, re-dating, deactivation) and duplicate the reader's order; the snapshot difference gives the same totals with one seam.

## Consequences

- A passed deadline now counts only the days charged by it, whether or not the expiry job ran, so released days never reappear as spendable dated leave.
- Sick-day overrides that shrink approved vacation and employment-date refreshes do not create reviews yet.
- A review whose days are carried to the next year becomes an undated successor row; HR can then no longer expire it through the review.
