---
status: accepted
---

# A corrected leave notice is suspended and its expiries reversed

A delivered leave notice that stated the wrong deadline cannot establish expiry (#2057, #2086). Notices, opportunity assessments and notice-based expiries are final records (ADR 0008), so a correction adds records instead of changing them.

HR confirms the error with its basis and the corrected deadline (`vacation_leave_notice_correction`, one per notice, organization admins only). From then on the notice is suspended for good: it is no longer expiry evidence, no opportunity can be documented on it, and its recorded expiries no longer date or spend anything. Its days are undated German-protected leave again until a corrected notice covers them. A corrected notice is an ordinary external or Z8 notice that names the correction (`correction_id`) and must state its leave year and confirmed corrected deadline; like any notice, it dates days only once HR documents the opportunity to take them.

If the notice had already expired days, the correction restores exactly those days in the same transaction, one `vacation_leave_notice_expiry_reversal` per expiry record, under the employee row lock the expiry job also takes. The days keep their earning year and earning policy:

- While the earning-year row's receiving year is the current organization-local year and the row was not carried on, the days go back onto the row (its `expired_days` and the receiving allowance's live carryover total), so the corrected notice can cover them like any other day of the row.
- When the year-end already carried the row's rest on, the days go onto the row that now holds it in the current year (its `days` and the current allowance's live carryover total), so the corrected notice dates them with the rest.
- Otherwise (no row of the current year carries the leave on), they count as restored leave of that earning year, without a deadline, in the correction's year, like a restored historical loss (#2087), and later year-ends carry them on.

The expiry records and their reversals form the employee's leave expiry history.

## Consequences

- A second correction of the same notice is refused, and the unique reversal per expiry means the same days are never restored twice.
- Days restored as leave of a later year without a carrying row are not covered by a corrected notice whose deadline falls in that year until a year-end carries them onto a stored row.
- A reversal writes a `vacation.carryover_expiry_reversed` audit-log row beside the expiry's, so the audit trail and the personal-data export show both.
