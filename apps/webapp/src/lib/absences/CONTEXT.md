# Absences

Employees request time away from work, such as vacation or sick leave, and managers approve it. Absences draws the vacation each employee takes from their allowance, and records who covers for an employee while they are away.

## Language

### Changes

**Absence change request**:
An employee's request to change the dates or half-day coverage of, or cancel, their own approved absence, including one recorded on their behalf. It keeps the absence category unchanged and takes effect only after another eligible approver approves it.
_Avoid_: adjustment (reserved for vacation balances), direct edit, sick-day correction

### Counting

**Working day**:
A day the employee's work policy in effect on that day schedules them to work, and that isn't a public holiday for them. An employee whose policy has no schedule works Monday to Friday.
_Avoid_: business day, weekday, workday

**Working days per week**:
The number of distinct days an employee's effective work policy schedules them to work each week, before public holidays are excluded and regardless of hours per day. With no schedule, it is five. A day without any employment period has no working days per week at all: it is not employment, and never a schedule without working days.
_Avoid_: weekly hours, full-time equivalent

**Absence days**:
How many working days an absence takes. Each working day counts 1, and a morning or afternoon half counts ½, however many hours the day has.
_Avoid_: business days, vacation hours, calendar days

### Vacation

**Reference allowance**:
The vacation days a policy grants for a full year on a five-day working week. The employee's vacation allowance converts it to their scheduled working days per week, with each scheduled day counting equally regardless of hours and without reducing the week for public holidays.
_Avoid_: full-time allowance, organization allowance

**Vacation allowance**:
The absence days an employee may take as vacation in a year, before carryover and adjustments. For a part-time employee it is already reduced to their working days, because absence days count only the days they work. In a year the employee joins or leaves, it is their prorated allowance.
_Avoid_: vacation entitlement, annual hours

**Vacation policy period**:
The organization-local calendar dates during which the same vacation policy applies to an employee. Their direct assignment takes precedence over their applicable teams, then an organization assignment, then the company default. Matching team policies count once; differing team policies are a configuration conflict. HR designates once per policy whether German leave rules apply: German leave expiry and German statutory entitlement, such as the youth minimum, which applies only to dates under a designated policy. An unclassified policy gets no German statutory entitlement until HR designates it. Leave keeps its earning policy’s designation of whether German leave-expiry rules apply, including after the employee moves to another policy. A year’s own leave counts as earned under the policy in effect on 31 December of that year, even when the policy changed during the year ([ADR 0006](docs/adr/0006-leave-keeps-its-earning-year-and-earning-policy.md)). If the earning policy has no designation, unused days remain visible as outstanding until HR classifies it.
_Avoid_: current team policy, latest policy

**Extra contractual days**:
Vacation days granted above the statutory minimum. Under a vacation policy designated for German leave-expiry rules, these days have the same expiry protections as the statutory days unless HR explicitly records separate terms for them. A general carryover cap or expiry date alone does not establish separate terms.

When an employee takes vacation, days with the earliest established expiry date are used first. Days with no established expiry are used after dated days. When expiry dates match, or neither balance has an established expiry, the older leave year is used first.

**Z8 leave notice**:
In the first release, Z8 prepares the notice with the employee’s outstanding days and proposed deadline. HR reviews it and chooses when to send it. Before sending a German leave notice, HR confirms the expiry date and records why it applies to the covered days. Confirmed delivery to the employee establishes that the notice was given. Z8 retains the exact notice and delivery time. Employee acknowledgement is optional. Queued, failed, and unknown delivery states leave the notice unconfirmed. Z8 sends the notice by email and counts delivery as confirmed when the organization's email transport accepts it; Z8 never resends a notice whose delivery is unconfirmed, so HR prepares a new one instead.

**External leave notice**:
A notice given outside Z8 and recorded through a dated HR attestation. HR identifies the employee, when and how the notice was given, the leave year, days covered, and deadline. HR confirms that the notice asked the employee to take those days and warned that unused days could lapse. Supporting documents are optional.

If a delivered notice gave the wrong deadline, Z8 retains the original notice and suspends expiry for the affected days. HR confirms the corrected deadline, gives the employee a corrected notice, and documents their opportunity to take the days by that date before expiry can resume. If HR confirms the error after expiry, Z8 immediately restores the days debited under that notice to their original leave year. They are available to request again, and the balance history shows both the expiry and its reversal. A corrected notice names the correction and states the confirmed corrected deadline; see [ADR 0009](docs/adr/0009-a-corrected-leave-notice-is-suspended-and-its-expiries-reversed.md).

**Opportunity to take leave**:
For expiry based on an employee notice, HR’s documented finding that the employee could actually take the outstanding days covered by that notice before its deadline. Those days remain outstanding until HR records the basis for that finding. Days added after the notice remain outstanding until a new notice covers them and HR documents the employee’s opportunity to take those additional days. A notice covers only days outstanding when it reached the employee, its deadline must fall after the leave year and after its delivery, and HR documents the opportunity before the deadline’s year ends; see [ADR 0010](docs/adr/0010-a-leave-notice-must-date-leave-it-can-reach.md).

**Continuous incapacity for leave expiry**:
For the German 15-month rule, HR confirms that the employee was unable to work throughout the leave year and remained so through the deadline 15 months after the end of that year. If the employee worked part of the year or the evidence has a gap, the days remain outstanding for individual review.

The deadline is the end of 31 March two years after the leave year, in the organization's timezone. HR can confirm continuous incapacity only after it has passed and before that year’s year-end, with the evidence relied on; the confirmation is final and applies to that year's leave earned under a policy designated for German rules. It then counts as that leave's established expiry, so the charge order, timely-request protection and automatic expiry below apply to it.

A vacation request submitted by the expiry deadline protects the requested days that fall on or before that deadline while approval is pending. Approval charges those days to the original balance. A denial after the deadline returns them to HR for individual review. If approved vacation is cancelled, or overridden by sickness, after its original expiry deadline, the returned days are restored to their original leave year and are available to request while HR reviews the circumstances. Only a request’s submission counts: an absence recorded afterwards by a manager or an import is judged by its dates.

After the deadline has passed and HR has documented that the applicable expiry conditions are met, Z8 automatically expires the eligible unused days. Days protected by a timely pending request remain outstanding. See [ADR 0007](docs/adr/0007-timely-requests-protect-dated-leave-and-released-days-return-to-review.md). A leave notice establishes the deadline only for the German-protected days it covers; see [ADR 0008](docs/adr/0008-a-leave-notice-dates-only-the-german-protected-days-it-covers.md).

**Historical leave loss review**:
An HR review of identifiable unused days lost before the earning policy was classified. It shows the affected year, number of days, and reason for the loss. HR can restore the days or document why the expiry stands. Previously lost days become available to request once HR restores them. Days still outstanding during an expiry review remain available through the usual vacation request and approval process.

A loss is identifiable when Z8 still holds its evidence: carried days the expiry job debited, or a year-end transfer that carried less than the year's unused days because the policy disallowed or capped carryover. Restored days keep their original leave year and earning policy and count, without a deadline, in the vacation year of HR's decision. Each loss is decided once.

**Severe disability difference review**:
The same review-and-restore shape for additional leave for severe disability that a status recognised retroactively reaches in a committed leave year. A leave year is committed for an employee once its year-end carryover is committed, or once it has closed with accrual postings although no year-end carryover was committed for the employee. Balances, requests and the review use this same rule. A year committed by its carryover keeps the additional leave it counted then. A year with no record of it counted none, which is accurate: the status, the additional leave and this review were released together. A year committed by its postings keeps what the status and the already granted days as recorded at the year's close give. Every write of the status, of the already granted days and of a review decision is numbered in order under the employee's lock, and that close-time state is rebuilt in that order. If the order is ever unclear, the year's baseline is unknown: it counts none, and the whole amount waits for HR review. Z8 never rewrites a committed year or its carryover ([ADR 0005](docs/adr/0005-vacation-postings-preserve-committed-amounts-and-expiry.md)). When the status entered or changed later derives more for that year, after any days HR stated were already granted, the surplus is a historical difference. Until HR decides, it is neither outstanding nor available to request. HR can restore the difference or choose why no restoration is made from a fixed list: already granted or compensated outside Z8, status not confirmed for this period, or correction of an earlier entry. Neither decision takes free text. A restoration credits the days once as statutory, German-protected leave of their original leave year and the German-designated policy they were earned under. They count without a deadline in the earliest vacation year from the decision's that is not yet committed, appear among that year's earning-year leave and in the balance history, and never expire automatically, also after later year-ends carry them on: neither a leave notice nor the 15-month rule dates them. Each difference is decided once, against the committed days and derived total HR was shown. If the status later reaches further back again, only the new surplus beyond the committed days and earlier decisions is reviewed. A status that now derives less never reduces a committed year. Only holders of the severe disability permission see and decide differences, and decisions wait for any change of the status or of the days already granted. Decisions are audit-logged with years and day counts only, under the same restrictions as the status's audit entries, and are part of the employee's personal data export.
_Avoid_: recalculated year, back pay, retroactive adjustment

**Vacation team eligibility**:
The dates during which an employee belongs to a team for vacation policy selection. Leaving a team preserves its earlier eligibility; today's team does not establish unknown earlier membership.
_Avoid_: compatibility team, reconstructed membership

**Policy coverage gap**:
Dates for which no applicable vacation policy is known. An unknown allowance needs review and cannot be treated as zero days or filled with an unrelated policy.
_Avoid_: zero allowance, no vacation

**Custom allowance**:
A vacation allowance an admin sets for one employee and one year in place of their policy's: the contractual amount, never prorated. It is not final against the statutory minimum: on an annual policy the balance reads it as never below the statutory floor of the year, for adults and minors alike. The stored amount is never rewritten, so existing custom allowances and later birthday corrections are covered when read. The floored part counts as statutory days, and the allowance explanation names the binding minimum: § 19 Abs. 2 JArbSchG for a youth minimum, § 3 BUrlG for the policy's statutory minimum, with the proration of a part year. A custom allowance entered below the current floor shows a warning, also on an accrual policy, where the accrual floor applies instead; while HR changes the policy in the same edit, the floor is checked on saving. Saving always succeeds, and a custom allowance saved below the resulting floor is warned about afterwards.
_Avoid_: override, manual allowance

**Statutory floor**:
The effective statutory minimum of a year over the dates under a vacation policy designated for German leave rules, from leave year 2026 behind the vacation policy calculation rollout gate, prorated by itself: an employment that completes the waiting period and does not leave by 30 June owes its full minimum, any other gets 1/12 per full employment month with a fraction of ½ day or more rounded up to a whole day, and together they never exceed one minimum for the year. It is rounded once, upwards, and never derived from the policy's allowance. A missing birthday leaves the policy's statutory minimum. Dates without the German designation add nothing.
_Avoid_: minimum allowance, legal floor

**Prorated allowance**:
The vacation allowance of a year the employee joins or leaves: 1/12 for each full employment month they work in that year, with a fraction of ½ day or more rounded up to a whole day. It never drops below the statutory minimum once the employee completes the waiting period in that year and does not leave by 30 June. Each employment of a rehired employee is prorated separately, and together they never exceed the full allowance.
_Avoid_: pro-rata vacation, partial vacation, "Teilurlaub" in English copy

**Employment month**:
A month counted from the day an employment starts, such as 15 October to 14 November. Days left over at the end of the year or before the last working day do not make an employment month.
_Avoid_: calendar month, month worked

**Waiting period**:
The first six months of an employment. Each rehire starts a new one.
_Avoid_: probation, probationary period

**Statutory minimum**:
The minimum annual vacation allowance of an employee and year: for each vacation policy period, the larger of the policy's statutory minimum and the employee's youth minimum, weighted over the year; also called the effective statutory minimum. The policy's statutory minimum is stated for a five-day working week and converted to the employee's working days per week. The full-year allowance never falls below the effective statutory minimum, and the prorated allowance never cuts below it once the waiting period is complete, unless the employee leaves by 30 June. On German-designated dates it also floors a custom allowance, prorated by itself as the statutory floor; with a youth minimum the statutory days of a prorated year are that prorated minimum too.
_Avoid_: legal allowance, minimum vacation

**Youth minimum**:
The minimum vacation of a minor under § 19 Abs. 2 JArbSchG, by their age on 1 January of the leave year: under 16 gets 30, under 17 gets 27 and under 18 gets 25 Werktage, counted on a six-day week. A birthday later in the year does not change it, and it applies to mid-year hires too. It converts by working days per week ÷ 6 for each working-week period, weighted like the reference allowance. It applies only to dates under a vacation policy designated for German leave rules, from leave year 2026, behind the vacation policy calculation rollout gate: each designated period's allowance is floored at its youth minimum before the periods are weighted, so the other dates keep the policy's amount, and their dates appear in the allowance explanation. Full precision is kept through the weighting and the proration, and a result the youth minimum raises is rounded once, upwards, to two decimals (25 Werktage on a full five-day year are 20.84 days); a prorated share of ½ day or more still becomes a whole day. It is derived from the recorded birthday when read; no minor flag is stored, and the allowance explanation never shows the birth date. Without a recorded birthday the policy allowance applies as before, and where HR sees the allowance explanation (the settings/vacation pages, an admin's Team Absences) it notes that the youth minimum could not be assessed; the server strips the note from every other balance, so the employee and managers never receive it, and nothing is blocked. Under separate terms for extra contractual days, the youth minimum counts as statutory days, never as extra days. The 3 extra Werktage for minors working underground (§ 19 Abs. 2 JArbSchG, 2.5 days on a five-day week) are not automated: HR grants them as a manual adjustment.
_Avoid_: minor flag, youth bonus

**Severe disability status**:
The periods in which an employee's recognised severe disability (§ 208 SGB IX) applies, from a valid-from date through an optional valid-until date, the last eligible day. One employee's periods never overlap, and valid-from may lie in the past. Only recognised severe disability counts: equal status (Gleichstellung, § 151 Abs. 3 SGB IX) does not. Z8 keeps the dates only, never a degree of disability, diagnosis, document or note. Only holders of the severe disability permission (owners, admins and custom roles granting it; never managers by their role) see the periods and their audit entries; nobody else learns that they exist. Org admins open an employee's status from Employee Allowances; a holder who is no org admin opens it from the Severe disability status entry in Settings, an employee picker that names the current roster only and never shows who has periods or any allowance or balance. The periods are part of the employee's personal data export.
_Avoid_: disability flag, GdB, handicap

**Additional leave for severe disability**:
The § 208 SGB IX leave an employee gets on top of their whole basic entitlement, including policy leave above the statutory minimum, a custom allowance and the youth minimum, for the dates on which their severe disability status, their employment and a vacation policy designated for German leave rules all hold. It is one working week a leave year: 5 days on a five-day week, converted by working days per week ÷ 5 like the reference allowance. With the status on every day of the year, it is prorated once for part-year employment exactly like the prorated allowance, including the full week after the waiting period (hired 1 October: 3/12 × 5 = 1.25 days); this statutory proration (§ 5 BUrlG) applies even when the employee's vacation policy turns its own proration off. With the status for part of the year, each full month in which status, employment and designation hold, counted like an employment month from the latest of their starts, gives 1/12 of the working week over that month; the months are summed and rounded once, a fraction of ½ day or more up to a whole day and a smaller one kept to two decimals (six months: 2.5 → 3 days), and the result is not reduced again for part-year employment. It applies from leave year 2026, behind the vacation policy calculation rollout gate. It is statutory leave with German protection, also when a policy following its own terms holds on 31 December: it keeps the German-designated policy it was earned under, so no carryover cap or configured deadline removes it, and under separate terms for extra contractual days it counts as statutory days beside the youth minimum, with their expiry protections and consumption order. It is derived from the records when read, never written into an adjustment; a committed leave year keeps the amount it counted when committed, and a later difference goes through the **Severe disability difference review**. Only the employee and holders of the severe disability permission see it as a line of the balance; everyone else sees only the vacation balance's totals (see **Vacation balance**). The **already granted days** of the year are subtracted from it, never below 0.
_Avoid_: disability bonus, extra week

**Already granted days**:
The days of additional leave for severe disability that HR states an employee's custom allowance or manual adjustments of one leave year already include, so the additional leave is not granted twice. Default 0; only HR's stated amount counts, never a matching number of days in an allowance or adjustment. It belongs to the severe disability record: the same permission, audit entries that never leave Z8, and the employee's personal data export.
_Avoid_: § 208 offset, deduction

**Overdrawn vacation**:
Vacation an employee has already taken beyond their prorated allowance. It is shown but never reclaimed.
_Avoid_: negative balance, vacation debt

**Weighted annual policy allowance**:
The annual allowance combined from an employee's effective vacation policy periods. A full calendar month contributes 1/12 of its annual rate; an intra-month change splits that share by the covered calendar days and the month's actual length. Sum at full precision, then round the combined annual rate and statutory minimum once to two decimals. Apply employment proration afterwards, without restarting employment-month or waiting-period clocks. A custom allowance stays final. Working-week conversion (ADR 0003, #990) converts each combined policy and working-week period by its working days per week ÷ 5, and each employment averages those rates over its own employed dates.
_Avoid_: final policy allowance, latest policy for the whole year

**Vacation balance**:
An employee's vacation allowance plus their additional leave for severe disability, carryover and adjustments, minus the absence days of their approved and pending vacation in that year. On an accrual policy it starts at 0 instead of the allowance, and the accrual adjustments carry the allowance; the additional leave stays a component of its own on both kinds of policy, counted once, and is part of the year's own leave that requests, carryover and expiry draw from. On dates under a vacation policy designated for German leave rules, from leave year 2026 behind the vacation policy calculation rollout gate, the accrual adjustments count as at least the effective statutory minimum (the policy's statutory minimum, or a minor's larger youth minimum; adults included) as entitled on the date the balance is read: in full for an employment that completes the waiting period and does not leave by 30 June, once its waiting period is complete (so a continuing employee has it from 1 January, and one who leaves in July keeps the whole minimum, not seven monthly shares); otherwise 1/12 per full employment month completed by that date, each month at the minimum of its own German-designated dates, with the half-day rule per employment and any smaller fraction kept until the year's sum, rounded once, upwards; once per year across employments. A German designation that starts after that date credits nothing yet; a continuous designation starts once, however its working week or German-designated policy changes within it. Request validation reads it on the request date, the balance view today, and carryover at the year's end. The floor is derived when the balance is read: no accrual or manual adjustment is written for it, it adds nothing once the posted monthly shares reach it, and manual adjustments come on top. The floor is the statutory part of the year's own leave, so the monthly shares' rounding above it stays extra leave. When it raises the balance, the allowance explanation names the days accrued and the binding minimum: the youth minimum (§ 19 Abs. 2 JArbSchG) or the policy's statutory minimum (§ 3 BUrlG), the German-designated dates when they cover only part of the employed year, each period's binding minimum and the weighted result when the binding minimum changes during the year, the employment whose own full minimum the year keeps when that sets the floor (with its own binding minimum and Werktage conversion, or its dated periods and the result weighted over it when the minimum changes or the German designation covers only part of it), and whether only the full employment months count; never the birth date. The employee and holders of the severe disability permission (organization owners and admins by default) see the whole balance: its allowance and why, the additional leave as a line of its own, adjustments and each earning year's carried leave. Anyone else, such as a line manager, a report or an export, sees only totals for every employee alike, whether or not they have additional leave: total, used, pending, remaining and overdrawn days, and carryover as one figure, never the allowance, its explanation, accrual or the policy's and custom amounts beside it, so the additional leave can neither be read nor worked out. Configuration screens still show their configured values to those who edit them. The policy applicable to the employee supplies their allowance; a missing policy or conflicting team policies require review.
_Avoid_: remaining vacation, leave account

**Accrual policy**:
A vacation policy that grants its allowance in monthly or biweekly shares instead of all at once on 1 January.
_Avoid_: accrual type monthly (in prose)

**Adjustment**:
A signed number of vacation days added to one employee's balance for one year. A **manual adjustment** is made by an admin or manager and appears in the adjustment history. An **accrual adjustment** is one month's share of the employee's effective accrual-policy periods for the days of the month they are employed, leavers included, written by the system on the month's first day; an employee has at most one per month, and together they are the employee's accrual to date. Amount changes within the month are weighted by the month's actual calendar days; a custom allowance supplies the final annual rate. A posted share stays unchanged on automatic retries or later assignment changes.
_Avoid_: correction, bonus days

**Carryover**:
The unused vacation transferred from one year to the next. The policy effective on 31 December of the source year supplies permission and the cap; the policy effective on 1 January of the receiving year supplies expiry. A newly committed transfer keeps its amount and expiry through later policy or assignment changes, including a committed zero transfer or an explicit absence of expiry. Earlier stored carryover retains its prior expiry treatment unless explicitly reviewed. Carryover keeps each earning year and its earning policy as separate **earning-year leave**; the policy's cap and deadline apply only to leave whose earning policy is designated for the policy's own terms, or to extra contractual days with separately recorded terms. See [ADR 0006](docs/adr/0006-leave-keeps-its-earning-year-and-earning-policy.md).
_Avoid_: recalculated carryover, current-policy carryover

**Earning-year leave**:
The unused days of one leave year that a year-end transfer carried into a later year, with the vacation policy they were earned under. Carrying them again keeps the same earning year and policy.
_Avoid_: carryover bucket, pooled carryover

**Posting configuration problem**:
Missing or conflicting vacation policies for dates needed to calculate an automatic accrual or carryover. The affected employee is skipped with the dates and configuration state visible for review; correctly configured colleagues still process. An unknown allowance is never a zero-day posting.
_Avoid_: zero allowance, organization-wide failure

### Cover

**Deputy**:
The colleague an employee names on an absence to cover for them while they are away. Naming a deputy needs no acceptance from them, and the deputy is not part of what the absence's approver approves. Being someone's deputy shows no more about their absence than the deputy could already see.
_Avoid_: substitute, stand-in, delegate, proxy; "Vertretung" (unqualified) in German copy, use "Abwesenheitsvertretung"

**Deputy required**:
An absence category whose absences must always name a deputy. Sick leave never requires one.
_Avoid_: mandatory deputy, deputy rule

A deputy is not the escalation **backup manager** (who takes over one overdue approval) and not the offboarding **replacement** (who permanently takes over a departed employee's duties).

## Vacation policy calculation rollout

Dated readers and automated postings share the organization-scoped `vacation_policy_rollout.calculations_enabled` gate. Admission activates the period contract for 2026 onward only when both reader and posting consumers are ready. Dates before the organization's known or reviewed eligibility baseline retain legacy company-default selection, and earlier years retain their existing result. Each employee returns an independent resolved, legacy, missing, or conflicting configuration; an unavailable balance is never presented as a zero allowance. Employee, dashboard, manager, admin, reporting and proration-notice readers use the shared balance store.

Automatic accrual resolves the employee's required unposted months. Annual carryover resolves the source balance, source-year-end permission and cap, and receiving-year-start expiry. Jobs delegate employee eligibility to these consumers rather than filtering whole organizations by their company default. Missing or conflicting required coverage produces an employee-specific skipped reason while other employees continue. All calendar boundaries use the organization's timezone.

The daily vacation job carries last year over once per organization. It is due in January of the organization's calendar until a finished run is recorded for the source year (`vacation_carryover_run`), so a missed January 1 or an organization-wide failure is caught up on a later day in January. Employees skipped with a problem do not keep the run open. After January nothing is calculated any more: a missing record is logged as an error, because HR has worked with the new balances by then. An organization created during the current year is neither due nor reported.

Admission, policy history and assignment changes never rewrite posted accrual or stored carryover. New carryover commits an immutable outcome, including zero or disallowed carryover, and freezes its expiry or explicit no-expiry terms. Later policy changes cannot create an extra transfer or alter those terms. Legacy carryover retains its prior company-default expiry treatment without inferred snapshots. Balances, expiry processing, reports and the admin detail honor the stored terms. A dated expiry remains valid through its final millisecond; expiry applies after that instant.

Reviewed historical usage, absence reconciliation and employment-date correction retain their preview overrides. Only an explicit reviewed correction may change eligible stored amounts; assignment changes and scheduled jobs never invoke that correction path. Employment-date correction includes policy resolution evidence in its preview fingerprint so stale configuration requires another review. Configuration gaps require review before a correction that needs an allowance can commit. See [ADR 0005](docs/adr/0005-vacation-postings-preserve-committed-amounts-and-expiry.md).
