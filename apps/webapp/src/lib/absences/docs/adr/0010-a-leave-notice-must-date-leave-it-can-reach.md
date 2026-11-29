---
status: accepted
---

# A leave notice must date leave it can reach

Under § 7 Abs. 3 BUrlG, leave lapses at the end of its leave year (or of the carryover period) only when the employer asked the employee in time to take it, warned of the lapse and gave a real opportunity to take it (CJEU C-684/16). ADR 0008 dates German-protected days through a notice, but only on the stored earning-year row whose receiving year holds the notice's deadline. The spec #2057 review found three ways a notice could be accepted, shown to HR as covering days, and still date nothing or the wrong days.

We considered lapsing the year's own leave at a deadline inside the leave year (for example 31 December). The year's own leave has no stored row until its year-end, yet timely requests (ADR 0007), HR review of released days and the reversal of an erroneous expiry (ADR 0009) all hang off a stored row. Lapsing it at year-end would need a second, row-less path through each of them. We decided against it: Z8 refuses what it cannot date instead, consistently in the proposal, at recording and at expiry.

## Decision

- **The deadline falls after the leave year.** Recording an external notice, preparing a Z8 notice and correcting a notice's deadline refuse a deadline in the leave year itself (`deadline_in_leave_year`). Z8 proposes the end of next year's carryover period (31 March) for this year's own leave. The expiry evidence ignores such notices recorded earlier. The days carry at year-end and a notice dated in the receiving year lapses them.
- **The notice reaches the employee before its deadline.** A Z8 notice is never sent on or after its deadline's organization-local date (`deadline_not_after_today`), and neither notice kind supports an opportunity assessment when delivered on or after it (`deadline_not_after_delivery`). The evidence filters the same case.
- **The opportunity is documented while the deadline's year is open.** After that year-end the days were carried on without the deadline, so a late assessment is refused (`deadline_year_ended`) and ignored as evidence; a new notice for the year now holding the days is needed. The same rule applies to HR's confirmation of continuous incapacity (#2085): once the year of the 15-month deadline has closed, the confirmation is refused.
- **A notice covers only days outstanding at its delivery.** Charges dated before delivery never use the notice's days (`availableFrom`), the row days used before delivery are not covered, and days of the leave year used since delivery in earlier years reduce what it covers. Days added later stay undated.
- **HR's coverage view shows what expiry will date.** For notices due in the viewed year the table takes the balance's notice-dated days; other usable notices are projected, net of usage since delivery. A spent notice, and one of the cases above, covers nothing.

## Consequences

- An employer that wants this year's own leave to lapse sends the notice with a deadline in the carryover period; leave cannot lapse at its own year-end through Z8.
- A notice whose opportunity HR could not document in time no longer leaves days looking covered; the coverage table shows them uncovered, prompting a new notice.
- Coverage is conservative where two notices of one row were delivered on different dates: usage between the deliveries may be counted against both, leaving days undated rather than lapsing them.
