---
status: accepted
---

# A leave notice dates only the German-protected days it covers

German-protected leave may lapse only after the employer asked the employee to take it, warned of the lapse, and gave a real opportunity to take it by the deadline (#2057, #2084). ADR 0006 left such leave undated; this ADR says how a notice establishes its expiry.

A leave notice (external attestation, #2082; Z8 notice once delivered, #2083) counts as evidence only once HR documented the opportunity to take leave. The balance reader then carves the days it covers out of the German-protected earning-year row of its leave year as a separate item (`notice:<source>:<notice>:<row>`) that carries the notice's deadline; the days it does not cover stay undated under the row. Coverage follows `leaveNoticeCoverage`: at most the notice's own days, earliest deadline first, never a day twice. Because the item has an established deadline, the ADR 0006 charge order and the ADR 0007 rules (only a timely request protects its days; released days return to review) apply to it unchanged. Policy-terms rows and extra days under separate terms keep their own deadline, so a notice never touches them and the statutory portion is protected independently.

A notice applies to the row whose receiving year holds its organization-local deadline. The row's year-end therefore never carries the noticed days on: a deadline on 31 December is debited from that row on 1 January, after the year-end has carried the undated rest. A notice whose deadline falls in the leave year itself would have to lapse the year's own leave at its year-end; this release does not do that, so such a notice dates nothing and the days stay outstanding.

After the deadline the expiry job writes one `vacation_leave_notice_expiry` row per (earning-year row, notice), unique, under the employee row lock: the covered days and the unused ones it debits from the row's `expired_days` and from the receiving allowance's live carryover total. The record spends the notice even when nothing was unused; the used covered days stay charged under the notice's deadline. The row's own `expired_at` stays reserved for its configured deadline, so later notices can still cover the row's remaining days.

## Consequences

- Days added after a notice (or beyond its stated days) need a new notice and documented opportunity before they can lapse.
- Reversal of an erroneous notice (#2086) can restore exactly the days a record debited and add its own record; the expiry record is final.
- Year-end lapse of the year's own leave under a notice with a deadline in that year is not supported yet; the days carry and stay outstanding.
