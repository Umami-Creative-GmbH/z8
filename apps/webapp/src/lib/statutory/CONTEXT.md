# Statutory Compliance

Monitors German statutory employment limits (Minijob, short-term employment, working students,
§ 12 TzBfG on-call work, JArbSchG youth protection, BBiG apprentice release, adult ArbZG § 11
Sunday and holiday rest) and the § 3 ArbZG working-time average against recorded work and, except
for that average, planned shifts. Advisory: it warns and documents decisions; it never blocks
clocking, changes contracts or touches payroll.

## Language

**Statutory baseline**:
A platform-managed, effective-dated legal value in `statutory_threshold` (`organization_id IS NULL`),
such as the Minijob monthly limit. Read for the day being judged; tenants cannot change it.
_Avoid_: hardcoded limit, setting

**Warning tiers**:
An organization's warning and critical percentages of a statutory limit (default 80 % / 95 %).
_Avoid_: thresholds (ambiguous with baselines)

**Daytime band** (working student):
The local wall-clock hours of a lecture-period weekday whose work counts against the 20-hour rule
(§ 6 Abs. 1 Nr. 3 SGB V); work outside it (evenings, nights), weekends and lecture-free days do
not. An organization statutory preference beside the warning tiers and the JArbSchG publish
block, not a statutory baseline: the law names no hour and health insurers read "evening and
night" differently, so each organization sets the band its insurer and payroll advisor accept
(Settings → Contracts → statutory limits, org admins only, audited with what it replaced).
Default 06:00–18:00; whole quarter hours, start before end, 00:00 to 24:00 (24:00 is the next
day's start, also across a DST change). An edge in the hour clocks skip starts or ends at the first
minute after the gap, and a band wholly inside the gap leaves that day without daytime; the rest of
the day is evening/night, so no minute counts twice. Every working-student evaluation reads it with the other
preferences, loaded once per evaluation. It is part of the lecture-week input fingerprint, so
changing it makes that week's acknowledgement stale (changing it back makes it current again), and
it decides the week's core minutes, the finding's breach depth.
_Avoid_: core hours, hardcoding 06:00–18:00

**Working-time average** (§ 3 Satz 2 ArbZG, #2128):
Eight hours per Werktag on average over a rolling window of whole weeks (24 by default, a
statutory baseline) ending on an ISO week's Sunday; one finding per employee and week, subject key
the week (`2026-W48`), review domain `arbzg_working_time`. Total completed work (breaks excluded,
allocated to employee-local days by the payroll credit rule at each clock-in's stored offset) is
compared with `480 × eligible Werktage`, unrounded; only a greater total is a finding, always
critical, never in warning tiers. A Werktag is Monday to Saturday, free Saturdays included, minus
assigned public holidays; work on Sundays and holidays still counts. Days outside an employee stint,
outside the ArbZG (executive exempt, a minor) and approved full-day absences, work on them included,
are neutral: in neither total; a half day off still counts as a Werktag, its work included. A week
whose window the employment does not cover is **insufficient history**, not judged: the window starts
before the employment, or a gap between two employee stints (a rehire) lies inside it. The days after
a departure are no gap but neutral. Otherwise a week
whose window counts a day with recorded work the payroll credit rule cannot allocate (stored minutes
that disagree with the interval) is **unresolvable records**, not judged either; a record on neutral
days only does not block it, and the employee's other weeks and the rest of the roster are still
judged. Reviews & Conflicts names the employees and weeks left unjudged by such records beside the
findings; they are no finding and not in the review inbox's counts. The week's last employee day
decides whether the ArbZG applies; contractors and minors are never judged. Advisory and acknowledgeable (`arbzg_working_time_average_review`); not part of
clock-out. A rolling window can be stricter than the period an employer applies.
_Avoid_: calling the 48-hour week a statutory weekly limit

**Night worker** (§ 2 Abs. 5, § 6 Abs. 2 ArbZG, #2129): an employer-confirmed, effective-dated
flag on employment history (`arbzg_night_worker`, with a contract template default), never derived
from time entries; a single night shift does not make one. The status in effect on the week's
last employee day (its closing Sunday, or the last day before a mid-week departure) picks the rule: a night worker's week is judged over the **night-worker window**
(4 weeks, a statutory baseline) when that window holds **night work**, a shift with more than two
hours of completed work between 23:00 and 06:00 of one night at the clock-in's stored offset (only
night time inside the window counts). A **night-work shift** is recorded work, not a planned shift:
completed periods whose gap to the work before them is under two hours are one shift, so night
minutes add up across its breaks; a gap of two hours or more starts a new shift, and two shifts of
one night never add up. Without night work the standard window applies,
history requirement included (§ 6 Abs. 2 Satz 3). The finding names its rule.
_Avoid_: calling every employee with a night shift a night worker

**§ 7 deviation** (§ 7 ArbZG, #2130): an organization statutory preference, org admins only and
audited with the value it replaced, like the working-student daytime band. It names the collective
or works agreement and its enabling clause (required) and sets both window lengths in whole weeks
(1..52): the standard window, which also judges a night worker without night work, and the
night-worker window. It replaces the baselines for every judged week while it is set (it is not
effective-dated); the finding names the agreement, cites § 7, and the whole deviation, reference
included, is part of the input fingerprint.
_Avoid_: calling the deviation an exemption; the 8-hour average still applies

**Statutory context**:
Per-employee facts a monitor needs beyond Z8's own records: external or prior-employment offsets,
lecture-free periods, apprentice school and exam releases. Voided, never edited.

**Statutory finding**:
One monitor result for one employee and one subject (a month, week, year or shift), with a
wage-free summary and admin-only detail.

**Subject**:
What a finding judges, written as its subject key: `2026-03`, `2026-W10`, `2026`, `shift:<id>`, or a
worked day `2026-03-08`.

**Input fingerprint**:
A deterministic hash of everything a finding's decision depends on — not of how far a plan has
been worked, so a shift worked as planned leaves it unchanged.

**Statutory acknowledgement**:
An org admin's immutable, reasoned record that a finding was reviewed, tied to its input
fingerprint. **Current** while the fingerprint still matches; **stale** once inputs change. A
current acknowledgement documents a finding only while the finding still qualifies for it; it
never softens one that has turned critical.
_Avoid_: dismissal, resolution

**Documenting a finding**:
An org admin recording a statutory acknowledgement for a finding they were shown. The finding is
judged again at that moment, by its review projection, and the acknowledgement is refused when the
finding no longer exists, is not acknowledgeable now, or its input fingerprint differs from the one
shown; it records the finding and fingerprint as judged, never as the request describes them.
_Avoid_: acknowledging the warning (the planner's publish acknowledgement), dismissing

**Review projection**:
How a monitor judges a subject for org-admin review: which work, shifts and window count, and
whether the finding is acknowledgeable now. The review inbox lists findings by it and documenting a
finding judges by it, so what the inbox offers to acknowledge is what an admin can document. Each
monitor has one beside its Scheduling projection (see **Projections**).
_Avoid_: review list (one review domain's part of the review inbox, which judges by the projection), documentable (say acknowledgeable)

**Breach depth**:
How far a finding goes past its visible limit: `used` and `limit` in the same unit once past it
(above a ceiling, below a floor), and the work it covers (`coveredMinutes`). Only what restricted
readers see counts: an earnings-derived finding has its tier alone. A running clock-in counts
without the minutes it grows by (`stableDepth`, server-only): its time inside planned shifts
counts to the shift's end, also once it runs past it, on the shift's own day and week (an on-call
clock-in from Sunday evening running into Monday's shift counts that shift's time on Monday);
only its minutes outside them (clocked in early, between shifts, or past the shift's end) grow,
on the clock-in's start day, whether or not the clock has reached the shift (on-call: the
**call-off day**, the same for finished work). A week's figures depend neither on the window it is
judged in nor on other employees. While nobody is clocked in, a started shift still counts its rest from the end of its last
recorded work, or from its start, until it ends: a break, a late start or a missed shift holds the
figures. A breach the rules attribute by position (a minor's rest
period or shift span) is matched by its day or week when the running work carries it. The planner's publish acknowledgement goes stale when a finding's severity, tier,
acknowledgement, publication block or breach depth changes, not while the clock runs.
_Avoid_: input fingerprint (that one documents an org admin's acknowledgement)

**Review inbox**:
Settings → Contracts → Reviews & Conflicts and the Compliance Command Center's workforce card
(`review-inbox.ts`), org admins only. Per **review domain** (Minijob, short-term, working student,
on-call, youth & apprentice: JArbSchG and BBiG share one, Sunday & holiday rest, maternity protection
(MuSchG, `maternity_protection`), and the § 3 ArbZG working-time average, `arbzg_working_time`) it holds the **open** findings (not
documented by an acknowledgement, as the monitor judges it: a Minijob month acknowledged before it
became a third exceedance or went above twice the cap stays open and critical, its acknowledgement
**no longer applies**, as that of maternity Sunday or holiday work does while its week has no substitute
day), the **pending** acknowledgements (acknowledgeable, none recorded) and the
**stale** ones (acknowledgeable again, but invalidated by newer work, shifts or figures; a finding
that can no longer be acknowledged never counts as stale). Each review domain contributes one
**review list** (`review-list.ts`, registered in `review-lists.ts`), the monitor's own decision of
what needs review: it judges its subjects, and whether each is acknowledgeable comes from its
**review projection**, the rule documenting it applies. Findings that cannot be acknowledged
(Minijob tiers and rolling cap, short-term limits, JArbSchG hard limits, apprentice release
conflicts, maternity work bans and limits) are listed beside them, as `monitor` subjects, over the
planning horizon (the last week to eight weeks ahead, `review-window.ts`). Every review list covers
the whole horizon (the Minijob list every month it touches, short-term every calendar year) except
the working-time average's, which judges completed work only: the current week and the seven before
it; the weeks it could not judge are notices, never counted, as is the on-call notice of terms
without a frame. Callers read either counts (the Command Center: no names, no detail) or items of
all or chosen domains; either read evaluates each monitor once. For items each review list also
**presents** its subjects: typed detail by finding id, which neither adds nor drops one; a domain
that misses a subject is shown as unavailable, its counts unaffected. Reviews & Conflicts reads the
limits to act on, Minijob, short-term, working students, on-call, Youth & Apprentice and maternity
protection this way (`statutoryReviewPageDomains`); its other sections still load their own lists
(#2229). A documented total (Minijob, short-term) is the figure shown there, which the item's detail
carries; documenting it judges the month again and decides whether that figure still covers it. An
acknowledgement's history (who,
when, reason, legal note, current / invalidated / no longer applies / earlier) is read per subject
and never carries fingerprints.
_Avoid_: queue (the migration & departure reviews), dismissed

**Minor contractor** (youth protection):
An External Contractor (`engagementKind = contractor` employment period, #1996) who is under 18 on
a contractor day. Contractor days are no employee's, so no Milestone 2 monitor judges them, the
JArbSchG monitor included. A contractor day is what the contract resolver says
(`engagementKindOnDay`, `contractorDaysByEngagement`): a day in a contractor stint, and outside every stint
a day whose deciding stint (`engagementPeriodDecidingDay`: the one that ended last before it, or
before the first stint the one the resolver picks on the first day a stint starts, which after a
first-day conversion is the later stint) is a contractor's. But § 1 Abs. 1 Nr. 3
JArbSchG also covers minors whose services resemble an employee's work, so by default every
contractor engagement that decides a contractor day of a minor in the review horizon
(`review-window.ts`, current roster) is one **review item** (`jarbschg_minor_contractor`, subject
`engagement:<period id>`; `engagement:unrecorded` for a contractor with no recorded stint, judged by
`employee.engagement_kind`), so no day the monitor skips goes unreviewed. An ended stint whose
person is still on the roster as a contractor, or the stint deciding the days before the first
start, keeps its own item, which says so. It is a warning in the Youth & Apprentice review domain and the Compliance
Command Center, never a publish block. An org admin documents their assessment with a reason
(`jarbschg_minor_contractor_review`); the fingerprint covers the stint's recorded start and end,
the birthday, whether the window holds contractor days after the stint ended on which the
person is still under 18, and whether the stint decides the days before the first start while the
person is under 18 (only changed data changes that, e.g. removing the stint that decided them). So a corrected birthday or a changed period re-opens it, and so does the
window first reaching such a day after the end of a stint with no later one (that turns true once
and only changed data turns it back). The window otherwise moving does not: not past the start of
a first stint, and not onto days after the end that fall on or after the 18th birthday. The
organization statutory preference **Apply youth protection (JArbSchG) to minor contractors**
(`applyJarbschgToMinorContractors`, default off, migration 0337, org admins only, audited with
the other preferences) judges contractor days of minors exactly like employee days instead,
everywhere the monitor runs (Scheduling, Staffing, the publish block, clock-out recording, review
lists), and raises no review item. Minijob,
short-term, working-student, on-call and apprentice release monitors keep excluding contractors
either way.
_Avoid_: judging every minor contractor as an employee by default, silently skipping them

**Restricted audience**:
Everyone below org admin (scoped managers, planners, the employee). Sees summaries only, never EUR
amounts, wages, external earnings or EUR baselines.

**Released day** (on-call):
A day an on-call employee cannot be called: approved absence that requires no work, or an assigned
public holiday, unless worked or still planned anyway. It leaves the weekly call-off band and the
§ 12 Abs. 4–5 TzBfG reference-period average. A child-sick day (`sick_detail = 'child_sick'`)
releases the employee too, as unpaid release (§ 45 SGB V, Kinderkrankengeld replaces pay): a public
holiday inside it is not paid as a holiday.

**Own illness** (on-call):
Approved sick leave other than child-sick days, back-to-back leave joined into one. Only an own
illness is a § 12 Abs. 4 TzBfG sick-leave event and gets § 3 EFZG continued pay (waiting time, six
weeks); child-sick days around it neither start nor extend it.
_Avoid_: counting `child_sick` absence as sick leave

**Call-off day** (on-call):
The day and compliance week work counts on for the weekly call-off band, calls and their breach
depth. Minutes inside a planned shift count on that shift's date; minutes outside every shift on the
day the work started. One rule for running and finished work, so clocking out moves no minute
between weeks: a clock-in at Sunday 23:45 for Monday's 00:00–06:00 shift counts 15 minutes on Sunday
and the shift on Monday, before and after it clocks out. Only shifts dated up to the day after the
work's start day take its minutes, so a clock-in left running for days counts on its start day in
any window. It does not work a later shift it runs through: that shift's rest stays planned until
the shift ends, as for a shift nobody clocked into, and the clock-in's minutes inside it stop
growing once it has ended. The § 12 Abs. 4–5 TzBfG reference period that pays released days
(`reference-period.ts`) is a different figure: continued pay averages the hours worked per calendar
day, so it splits work at local midnight (`allocateTrackedDailyWorkMinutes`) and ignores shifts.
_Avoid_: bucketing on-call band work by its start day alone

**On-call frame** (on-call, Zeitrahmen):
The reference days and reference hours the employer sets, within which it may call the employee
in (§ 12 Abs. 3 Satz 1 TzBfG). A call outside it does not oblige the employee: it is voluntary, not
unlawful. Recorded on the versioned on-call terms (`on_call_frame`, and as a template default
`default_on_call_frame`) as weekly slots: an ISO weekday (1 = Monday … 7 = Sunday) and a half-open
organization-timezone wall-clock interval [start, end) at minute precision, 00:00 ≤ start < end ≤
24:00. Slots on one weekday never overlap; touching slots, Sunday 24:00 and Monday 00:00 included,
are one continuous frame, so an overnight frame is two slots split at midnight. A frame holds at
most 70 slots (`MAX_ON_CALL_FRAME_SLOTS`). An empty slot set
means **not recorded**: Z8 holds no frame, which does not show the employer never set one. Every
existing, imported and new terms row starts not recorded, and Z8 never infers a frame. Employer
data per contract, not a statutory baseline; only org admins edit it, through the versioned terms
writer. `lib/statutory/on-call/frame.ts` validates it; the contract resolver exposes the effective
frame as `onCallTerms.frame`. Distinct from the **pay reference period** of § 12 Abs. 4–5 TzBfG
(`reference-period.ts`), which looks back at hours worked to pay released days. Each terms period
in the review window with no frame recorded raises one `info` notice, `on_call_frame_unrecorded`
(subject `terms:<employment history id>`), with or without planned calls. It takes no
acknowledgement, clears once a frame is recorded or the period leaves the window, and stays out
of Scheduling, which judges shifts. A **call outside the frame** (`on_call_outside_frame`, per shift,
`warning`) is a planned call (draft, published or a Staffing proposal) with elapsed minutes outside
the frame of the terms in effect on its shift day, a call across midnight included; `used` is those
minutes, `limit` 0. A shift that has ended is judged too, however late it was entered (unlike its
notice); recorded work never is. The frame's slots resolve by the same DST rule as shift times (`outside-frame.ts`). It never
blocks publishing or clocking.
_Avoid_: reference hours (ambiguous with the pay reference period), agreed frame (the employer sets it)

**Employee agreement** (on-call):
The employee's voluntary agreement to a published call they need not work, recorded by an org admin
with a reason: `on_call_short_notice_agreement` or `on_call_outside_frame_agreement`, one per finding.
A draft or a proposal announces nothing to agree to. The frame agreement covers the assignee, the
shift day and resolved times, the frame, the timezone and the last announcement; a change of any of
them makes it stale, and moving the call back once re-announced does not revive it. Nor does
changing the frame back: the terms writers record each change of a day's frame as a durable audit-log
entry (`frame-changes.ts`), and the agreement holds those of its shift day. Edits that leave that
day's frame alone (pay, hours, splitting the period) keep it current.
_Avoid_: acknowledging the warning (the planner's publish acknowledgement, which records no agreement)

**Block-week training allowance**:
In a full block-release week (at least 25 hours of lessons on at least five days), additional
in-company training events of up to two hours a week are allowed (§ 9 Abs. 1 Nr. 3 JArbSchG,
§ 15 Abs. 1 Satz 3 BBiG). Up to 120 minutes of planned work on the week's block days,
earliest first and work that overlapping shifts share counted once, are no release conflict;
for a minor they also stay outside the § 8 JArbSchG day and week totals: they come on top of the
block week, which § 9 Abs. 2 Nr. 2 JArbSchG credits with the average weekly working time. Only the work past them conflicts, on the block day it
falls on.

**Shift span** (*Schichtzeit*, § 12 JArbSchG):
A minor's working time plus breaks on a local day, from the start of the first work to the end of
the last, planned and recorded work alike. At most 10 hours; 11 hours in hospitality,
agriculture, animal husbandry and on construction and assembly sites, which an org admin
documents by acknowledging the span as a sector exception. A span over 11 hours cannot be
acknowledged. `executive_exempt` does not change it. The acknowledgement documents the day's
planned shifts and stays current while the day is worked roughly as planned (clocked in a few
minutes early, out a few minutes late); other shifts, or a span 15 minutes or more past the
planned shifts' span, make it stale.

**Night-work sector hours** (§ 14 Abs. 2, 3, 5, 6 JArbSchG):
Minors may work only from 06:00 to 20:00 (§ 14 Abs. 1). An org admin's sector exception covers
night work only inside the union of the hours § 14 lets the employer use for the minor's age
without the supervisory authority's approval: from 15 05:00 to 21:00 (a minor still in full-time compulsory schooling gets none, § 2 Abs. 3, except in a school-holiday job of at most four weeks per calendar year, § 5 Abs. 4: the admin confirms it; a child under 15 gets none here: § 7 S. 2 would extend § 14 to a child past full-time schooling, which Z8 deliberately does not support, so that case stays blocked) (Abs. 5 S. 1: until 21:00
where the usual working time ends after 20:00 for transport reasons, after notice to the
authority, where it spares the minor unnecessary waiting; Abs. 6: from 05:00 in the warm season in
workplaces with extraordinary heat); from the 16th birthday 05:00 to 23:30 (Abs. 2: hospitality
and fairgrounds until 22:00, multi-shift operations until 23:00, agriculture from 05:00 or until
21:00, bakeries and pastry shops from 05:00; Abs. 5 S. 2: multi-shift operations from 05:30 or
until 23:30 after notice, where it spares the minor unnecessary waiting); from the 17th birthday
also from 04:00 (Abs. 3, bakeries). The evening is judged by the age that day, the early morning
by the age that morning. Night work outside them cannot be acknowledged, as a span over 11 hours
cannot: the finding stays and blocks publication like a hard limit, and the planner names only its
minutes outside the hours (`beyondSectorHours`). Abs. 5 needs only a notice to the authority and
that the hours spare the minor unnecessary waiting, which the admin confirms; Abs. 7 (performances until 23:00) needs the authority's approval and is
out of scope. Which permission applies, and that § 14 Abs. 4 does not exclude it (no Abs. 2
Nr. 1–3 work after 20:00 on the day before a vocational school day whose lessons start before
09:00), is what the acknowledgement confirms: lesson start times of school days are optional, block
weeks carry none and minors at school need not be recorded as apprentices, so Abs. 4 is not
judged automatically. The admin names the permission from the fixed list (Abs. 2 Nr. 1–4, Abs. 3,
Abs. 5 S. 1 and S. 2, Abs. 6), and the acknowledgement records it (`section14Permission`, #2221),
so the history shows what it relied on; another permission is another acknowledgement. One
recorded before the permission was asked names none and stays valid; Saturday, Sunday, holiday
and shift-span exceptions name none. Which one is named does not change what lifts the block.
_Avoid_: one acknowledgement lifting night work at any hour or age

## Relationships

- **Engagement → Statutory Compliance**: monitors judge **employee time** only (#2010). An External
  Contractor stint is no employment under any monitor here, whatever its terms rows, agreements
  or profile, and whatever the person's age unless the organization applies JArbSchG to minor
  contractors (see **Minor contractor**; youth limits then read all time, `loadYouthJudgedTime`):
  every monitor reads work and shifts through `employee-time.ts`
  (over `loadEmployeeTime`), which drops contractor time and, on a conversion day, splits at the
  exact instant as payroll does. Short-term reads no terms row of a contractor stint, so a
  contractor stint never forms, joins or bridges a short-term employment. Staffing's proposals
  are clipped like shifts. Youth limits judge the days with any employee time; apprentice
  releases are credited on days the resolver gives apprentice terms, never a contractor day.
  Monitors that pick their days by the resolver's profile (Minijob, short-term, working student,
  on-call, releases) give a same-day employee → contractor conversion the contractor kind, as the
  resolver does: its employee morning is not judged.
  _Avoid_: a per-monitor "is contractor" check
- **Contracts → Statutory Compliance**: a monitor applies to an employee through the effective
  contract's employment profile, ArbZG scope and on-call terms; Statutory Compliance never changes them
- **Statutory Compliance → Scheduling**: monitors contribute wage-free `statutory` findings to the
  schedule compliance evaluation and Staffing suggestions through the contributor registry. Staffing
  shows a finding a proposal changes (severity, tier, acknowledgement, block) or deepens past its
  visible `limit` (same unit: `used` grows above a ceiling, or falls below a floor when the summary
  says `limitDirection: "floor"`, e.g. a youth rest period or break, an on-call notice, call or
  week below its minimum). It judges each suggestion without and
  with the proposal on one request-scoped `memoizedReader`, so the persisted data both runs read is
  loaded once. The planner's publish acknowledgement covers each finding's **breach depth**. The
  JArbSchG publish block refuses an edit or a publication by the same rule (a publication's two
  runs share one `memoizedReader`; an edit's do not, as the save lies between them), running only
  the monitors that can block publication
  (`statutoryBlockingScheduleContributors`). It counts only breaches on what goes live (the
  edited shift, the range's drafts, published shifts); a breach on a draft outside the range is
  judged when that draft is published. A breach is the same before and after only within its
  scope (`breachScopeOf`, `causedBlockingFindings`): a rest-period, daily, shift-span, weekly or
  days-per-week breach its judged day (or week), whichever shift a reordered day moves it to;
  work past a block week's training allowance its compliance week, whichever block day it falls
  on (its summary holds the week's work on its block days as `used`, the 120 minutes as `limit`:
  more work in the week is caused, moving work between its block days is not); an apprentice
  release conflict its release day (for a night shift into a school morning, the next day), not
  the day its shift starts nor the rule it cites (a minor's shift before early lessons on a full
  school day cites § 9 Abs. 1 Nr. 1, shortened past the lessons' start § 9 Abs. 1 Nr. 2: still the
  same day's conflict); any other breach (night, weekend, holiday work, breaks) its own shift
  on its local day. Within the scope a change is caused only when it goes deeper than every
  breach the scope had (for a weekend or holiday breach counted in days: more work on that day).
  A release conflict is as deep as the planned work inside the conflicting release time (the
  exam, the lessons and the time before lessons starting before 09:00, or the whole day released
  in full; `coveredMinutes`) on its release day; on a block day only the work past the week's
  training allowance, the allowed training is not covered. A shift that conflicts with two release days (a
  night shift through two block days) has a conflict on each, dated that day, covering only its
  work there and citing that day's rule, so moving work from one release day into the other is a
  deeper conflict on the second. A release day is judged by the total of all its conflicts, work
  that overlapping shifts share counted once: more of it, on the edited shift or on one moved in,
  is caused; the same or less is not. A shift published across the first 15 minutes of an exam
  may be shortened, not lengthened, and no other shift may be moved into the exam
  beside it. Sector exceptions are judged the same way, though their scope holds one shift:
  the work of all its pieces (worked before a lunch break and the rest still planned) counts.
  A breach whose block an acknowledged sector exception lifted counts as one the scope had: the
  edit makes the acknowledgement stale and the new state cannot be acknowledged before it is
  saved, so easing it saves and extending it is refused. A breach carried to a day or week that
  had none is new there, at any figures: moving a published 10 h Tuesday to Wednesday at 9 h is
  refused, shortening it to 9 h on Tuesday saves
- **Statutory Compliance → Contracts reviews**: acknowledgements live in
  `contract_review_acknowledgement` beside Milestone 1's contract review notices
- **Scheduling findings list** (#2026): the compliance banner, the publish dialog and the
  publish-block refusal list the statutory findings behind their counts
  (`scheduling/findings-list-view.ts`): employee name, the wage-free projection and the period
  each judges. A scoped manager gets only the employees of their `ManagedScope` (manager links);
  the rest is counted, never named. An org admin or workforce admin gets every employee, and only an
  org admin the link to the finding's Reviews & Conflicts domain. Org admins get the projection too:
  amounts stay in Reviews & Conflicts. The counts and the publish fingerprint stay organization-wide.
  **Blocks publishing** on a listed finding means this publication is refused for it
  (`blocksThisPublication`, decided by `findingsBlockingPublication` for the range's drafts),
  not the finding's `blocksPublication`, which only says it can block: a published shift's breach
  beside an unrelated draft can block but does not block this publication. When that check fails,
  the banner still lists the findings, none marked; `publishShifts` still refuses with its own list

## Decisions

Confirmed as intended in the final review of PR #2007 and made visible in the product (#2023).

**Executive exemption switches off all adult ArbZG handling.** `arbzg_scope = 'executive_exempt'`
marks leitende Angestellte as defined in § 5 Abs. 3 BetrVG, whom § 18 Abs. 1 Nr. 1 ArbZG takes out of the ArbZG entirely. So it
suppresses adult ArbZG findings and also the automatic ArbZG break deductions and break
reminders: none of them has a legal basis for these employees. JArbSchG is a separate law that
§ 18 ArbZG does not touch, so a minor marked exempt keeps every youth-protection check. Explained
beside the ArbZG scope wherever an admin sets or sees it (effective contract terms, the change form,
contract templates).

**The on-call sick-pay line is guidance, not a payroll calculation.** The payroll reference card
states whether § 3 EFZG continued pay is owed for an own illness (owed, waiting time of § 3 Abs. 3,
six weeks of § 3 Abs. 1 exhausted, not owed). Z8 does not see everything that decides the claim
(a new illness or a continuation of an earlier one, § 3 Abs. 1 Satz 2; fault), so the line is labelled
"Guidance for payroll" and the card says the payroll system decides. It changes no figure.

**The block-week training allowance stays out of a minor's § 8 totals.** In a full block-release
week, § 9 Abs. 1 Nr. 3 JArbSchG and § 15 Abs. 1 Satz 3 BBiG allow in-company training of up to
two hours a week, in addition to the block week, which § 9 Abs. 2 Nr. 2 JArbSchG credits with the
average weekly working time (Z8 uses 40 hours when the terms give none). For a full-time minor that
already reaches the § 8 weekly maximum, so counting the allowed minutes as well would breach § 8 and
the allowance could never be used. They are therefore left out of a minor's day and week totals (see
**Block-week training allowance**). Said where the allowance shows: the apprentice's block-week
release credit and the release-conflict warning in Staffing and Reviews & Conflicts.

## Short-term employment

Agricultural declarations identify the employing period and its Betriebsnummer. Each change has an effective date and an admin author. A same-date correction appends a revision. The latest revision for that date governs. The annual monitor reports cumulative usage against the limit for the employment on the assessment day (last counted day or agreed start). Earlier effective dates keep their declarations. From 1 January 2026 an eligible employment uses 90 working days, 15 consecutive weeks for one stint, or 105 actual calendar days for combined stints. Prior-employer offsets entered in months keep their existing 30-calendar-day or general working-day equivalent because they do not identify an agricultural establishment.

§ 8 Abs. 1 Nr. 2 SGB IV (*kurzfristige Beschäftigung*), judged per calendar year in the
organization's calendar timezone.

**Short-term day**:
An organization-local calendar day under short-term terms with completed work, an open clock-in
or a shift that has not ended. Counted once, however many work periods or shifts it has. Work that
belongs to a shift counts on the shift's date (a clock-in at 23:50 for a 00:00 shift counts on the
shift's day); other work on its clock-in's day.

**Short-term employment**:
Confirmed short-term terms of one employment period that follow each other without a gap, as in
force after later confirmed terms supersede them. A new wage or week does not end it; other terms
or a gap do. Terms that end only because later terms supersede them mark where the short-term
terms stop; they do not make the employment fixed-term. **Fixed-term** when its employment
period's current employment agreement (the last link of its `employment_term_agreement` chain) is
fixed-term; it then ends on the agreement's last day, or where later terms take over if that is
earlier. Else an open-ended **framework agreement**.

**Agreed length**:
A fixed-term employment is judged on its whole agreed length, from its first day to its agreed
end: § 8 Abs. 1 Nr. 2 SGB IV asks whether the employment is limited *in advance by contract*, and
the Geringfügigkeits-Richtlinien apply that to an employment across the year end too. So the
agreed length counts as soon as it is agreed, before any shift is planned, and in every calendar
year it touches: a fixed term from 1 November to 28 February is over 3 months in both years.
Under the 70-working-day limit its agreed working days (see **70-working-day limit**) and its
short-term days in the other calendar year count as well.
The ticket's "reset on January 1" applies to adding up separate employments within a calendar
year, not to one continuing fixed-term employment.

**Stint**:
The part of the employment that counts towards the limit. A fixed-term employment is one stint
over its whole agreed length, pauses included (see **Agreed length**). Under a framework
agreement, and for short-term days after an agreed end, a run of the year's short-term days no
more than 14 calendar days apart is a stint, and a longer pause starts a new one. Separate
employments are separate stints, and only those of the calendar year are added up.
_Avoid_: contract, assignment

**3-month limit**:
Applies when the employee works a continuous week of 5 or more days. Counted in calendar days. One
stint alone is measured in **time months** (*Zeitmonate*) from its first day (§§ 187 Abs. 2,
188 Abs. 2 and 3 BGB): the period ends on the day before the day with the start's number in the
third following month, or on that month's last day if it has no such day. 15 June – 14 September
is 3 months, 31 January – 30 April too (90 days), and a fixed-term employment from 1 June to
31 August uses all 92 days even with July off. A fixed term agreed for longer than 3 time months
is exceeded from the day it is agreed (reason `agreed_fixed_term_exceeds_limit` in the finding's
admin detail). Several stints, prior employers' included, are added up against **90 calendar days**, a full
calendar month counting as 30; the time between stints never counts.

**70-working-day limit**:
Applies to a week of fewer than 5 days or an irregular week, and to the whole year as soon as any
stint has one. Counts short-term days. A fixed-term employment whose terms plan the employee's own
week counts its **agreed working days** instead: every calendar day of its agreed length that the
week in force that day plans (a multi-week rota by its mean), plus short-term days the week does
not plan. The week in force can change with a new terms row, an individual work-policy assignment
starting or ending, or a new version of the employee's own policy. Like the agreed length, they count as soon as it is agreed: a fixed term from 1 March to
28 February planning Monday and Tuesday holds 104 working days and is exceeded before any shift is
planned (reason `agreed_fixed_term_exceeds_working_days`, with `agreedWorkingDays`, in the
finding's admin detail). Without an own week, only its short-term days count.

**Limit choice**:
Taken from the employee's own planned week: custom days or a work policy set on their terms or
assigned to them. A week inherited from a team or organization default, weekly hours alone,
published shifts and on-call terms are no agreed week; the limit then follows the mean full week
observed in each stint's short-term days worked or planned under them, stint by stint: one stint
of a four-day week puts the year under 70 working days however many six-day weeks another stint
has. A week off inside a stint, and a
week left short by an approved absence (sickness, leave; not home office), are not observed
weeks: they say nothing about the week. Open-ended framework terms with no short-term days say
nothing about the week and do not choose the limit, whether or not they plan an own week; a
fixed-term employment's own week does, as it is agreed in advance. A fixed-term employment across
the year end is one employment with one limit: both calendar years read its week from its whole
agreed length (its terms and short-term days in either year), so a December of five-day weeks
chooses 3 months for January too. A shorter week in either year, also another stint's, puts both
years under 70 working days: the fixed term counts in both with its working days.

**Prior-employer offset**:
Short-term working days or months another employer used in the same calendar year, recorded as
statutory context. Recorded working days switch the year to the 70-working-day limit; recorded
months count as 30 calendar days each (or 70 / 3 working days each under that limit).

**Berufsmäßigkeit verification**:
When a month's short-term earnings exceed the Minijob monthly limit, the employer must verify that
the employment is not *berufsmäßig* (not the person's livelihood). Z8 prompts and an org admin
documents the verification as an acknowledgement; Z8 never decides social-security status. The
acknowledgement documents the month's total as the admin was shown it, and goes stale when the
month's shifts, wages or cap change, closed work outside shifts or beyond shifts that are over
grows by a material step of 15 minutes, or its total rises more than 15 minutes' pay (at the
month's highest wage) above the documented one, as for Minijob exceedances. Work in progress never
enters the fingerprint by its minutes: an open clock-in outside any shift counts by its id, and a
shift whose clock-in is still open past its end is not over yet. Its growth shows in the total;
the clock-out that fixes its minutes may make the acknowledgement stale. A shift worked a few
minutes off its plan (early in, late out, a break) keeps it.

## Sunday and holiday rest (ArbZG § 11)

Spec #2059, decided in triage (2026-11-28) and by the orchestrator's decisions of 2026-11-29.
Adult employees under § 11 ArbZG: the annual minimum of free Sundays (#2123); replacement rest days
(#2124), § 12 collective arrangements (#2125) and the rest beside a replacement day (§ 11 Abs. 4,
#2126) extend the same monitor (`sunday-rest/`). Advisory everywhere: no finding blocks publication, and JArbSchG stays
the only Sunday and holiday rule for minors.

**Worked day** (Sunday, holiday):
A local calendar day (00:00–24:00) that any work overlaps by a positive amount of time, the Sunday
part of an overnight interval included. Recorded work is placed by its event-local offsets: the day
opens at local midnight of the clock-in's offset and closes at local midnight of the clock-out's
offset (see the Timekeeping Reference), so work across a DST change or abroad counts on its own
Sunday. Shifts and Staffing proposals use the shift's calendar (the organization zone). Recorded work
and plans count nothing twice: a shift counts only while it has not ended, and once work belongs to
it only its part after now; a running clock-in counts to now, or to its shift's end when later.
_Avoid_: classifying recorded work by the organization's or the viewer's zone

**Free Sunday**:
A **covered Sunday** that is not a worked day. A Sunday before today (organization calendar)
without recorded work is free, whatever was planned: a plan nobody worked was not worked. From
today on, a Sunday without work is free only where a roster covers it; elsewhere it is **unknown**,
never free. An acknowledgement never makes a Sunday free.
_Avoid_: counting a day without a plan as a day off

**Covered Sunday**:
A Sunday on which the employee is judged: employed (effective contract), on an employee stint (not
an External Contractor), not `executive_exempt`, and 18 or older (an 18th birthday within the year
covers only the Sundays from it). Uncovered Sundays are neither free nor worked and require nothing.

**Roster coverage**:
Which future days a roster covers, per projection. Scheduling: every day of the evaluated schedule
range; later days hold only what is planned or proposed on them. Review inbox: days up to the
organization's last published shift ("roster published through"); drafts never cover or count.

**Annual free-Sunday minimum** (§ 11 Abs. 1 ArbZG):
Per employee and calendar year (subject `2026`), `ceil(Σ minimum of each covered Sunday ÷ Sundays
in the year)` Sundays must stay free, rounded once at the end: 15 for a whole year at the statutory
baseline, 8 for the second half (7.5), and a minimum that changes mid-year never reaches back. The
minimum is the platform baseline `de_arbzg_min_free_sundays_per_year` on that Sunday, or the agreed
minimum of the **§ 12 collective arrangement** covering the employee on it; a policy with regulations
disabled keeps the baseline. The count reads
the whole calendar year to date and ahead, not just the window judged. **Critical** once the minimum
is unreachable even if every Sunday not known to be worked stays free; **warning** at the
organization's warning tiers of the Sundays that may be worked (covered − required); nothing below
them. The summary holds worked Sundays (`used`) against Sundays that may be worked (`limit`).
**Provisional** while unknown Sundays could still raise the severity (an unreachable minimum is
definite); `evidence` holds the dates the finding knows, up to the first unknown Sunday. Neither
lowers a severity. The fingerprint covers the worked Sundays, covered Sundays and the requirement,
not which Sundays are still unknown, so a roster covering them with free days leaves an
acknowledgement current. The acknowledgement records the worked Sundays it documents: fewer worked
Sundays leave it current (a planned Sunday nobody worked, say when the employee was sick, is free
once it passed), a worked Sunday it never saw makes it stale, and so does a change of the covered
Sundays or the requirement. Scheduling also counts draft shifts
and proposals as worked: a Sunday planned there is new evidence, so an acknowledgement given in the
inbox shows stale in Scheduling until it is reviewed again. An org admin documents a review with a
reason (`arbzg_sunday_rest_review`, also for replacement findings; it never counts as a free Sunday or
a replacement day). The review inbox judges the previous calendar year too
through 31 March, so its final annual finding stays listed and can be documented after year end.

**Replacement day** (§ 11 Abs. 3 ArbZG, _Ersatzruhetag_):
A work-free Werktag (Monday–Saturday) that lies, together with a worked Sunday or a worked Werktag
public holiday, inside one window of the applicable length, the worked day included: the platform
baselines `de_arbzg_sunday_replacement_window_days` (14) and
`de_arbzg_holiday_replacement_window_days` (56) in force on the worked day, so at most 13 or 55 days
before or after it, across year boundaries. Only **covered** worked days need one (as for free
Sundays: adult employee, not `executive_exempt`, not an External Contractor day). Public holidays
are the employee's assigned statutory ones (`loadHolidayDateKeys` with `publicOnly`): an
organization's own holiday counts when its category is a public holiday, never a company holiday; a
preset (country or region) holiday counts by the type it was imported as (public, never a school
holiday or an observance), whatever category it was given, and without a type unless its category
says otherwise. A Werktag holiday, Saturday included, triggers
the holiday rule; a Sunday holiday is a Sunday and triggers only the Sunday rule. A replacement day
is free of work (a **free** day as for Sundays: past days without recorded work, future days only
where a roster covers them), no public holiday, no day of any approved absence (vacation, sick and
every other type, half days too), and inside the employment as an employee. Each worked day needs
its own: one free day never replaces two. Matching (`replacement.ts`) is a maximum matching: worked
days in order of their window's end, each taking the earliest free day left in its window, run
first with unknown days as not free and then as free. A worked day matched the first time is
replaced; matched only the second time
it is **provisional** (`warning`: no replacement day planned yet, but days no roster covers could
still hold one); matched neither time it is **missing** (`critical`). One finding per worked day,
subject the worked date (`arbzg_sunday_replacement_missing`, § 11 Abs. 3 Satz 1;
`arbzg_holiday_replacement_missing`, § 11 Abs. 3 Satz 2), `evidence` the dates it knows: the whole window
of a missing one, which no unknown day can change; up to the first unknown day that can change whether
it is replaced for a provisional one. That day need not lie in its window: a worked day competing with
it may move to an unknown day and leave it a known one (then `evidence` starts with the earliest window
that holds the unknown day). An unknown day another worked day takes whenever it is free is not one.
Days after `endExclusive` may be known again, so Scheduling names it as the first day without a roster
the finding rests on, not as the end of the roster. Its fingerprint covers the worked day, the window length and the
outcome, so a provisional finding turning missing makes a review stale. Every worked day whose
window reaches the judged days is judged, and for the same facts its outcome and `evidence` (so its
finding) are the same whatever days are judged: a worked day competes with the ones before it whose
days it shares, and those with the ones before them, so a look-back of fixed length is never enough.
The days read (the judged days widened by four statutory windows back, or one of the employee's
longest and two statutory ones, and two of the longest ahead, with the annual years) **settle** a
worked day when it is matched to the same day whether nothing was worked on the days not read or
every Sunday and public holiday there whose window reaches the days read; that is what happens once a
free day to spare for each of those, a worked day without any, an absence or another gap lies between.
Its outcome is settled where it is replaced either way, not always by the same day: only that is read
back for, so whoever needs the matched day itself must check `settled` and read on (the rest beside it,
#2126, does not need it). A
provisional one is settled only when the same holds for every worked day an unknown day could reach it
through, by one passing the day it holds on to the next. Employees with a worked day whose outcome is
not settled are followed back together, twice as far and then, where that is not enough or little is left,
to their first recorded work: only the days not read yet are read, and only what is not settled is judged
again. The longest window is each employee's own: an arrangement's counts for whom it covers on
a holiday whose window reaches the judged days, and employees are read in groups within a doubling of
it, so nobody is read further back for someone else's arrangement or for one that ended. A worked day
whose window ends later never
takes a day from one whose window ends earlier, so two windows ahead are enough for the replacement day
(the rest beside it is read further ahead where it needs to be). The review inbox judges replacement days over its horizon only: the 31 March grace is for
the annual finding, and a replacement finding leaves the inbox a week after its window closed.
A § 12 collective arrangement may set its own holiday window, or owe no holiday replacement day.
_Avoid_: day off in lieu (time off, not a free Werktag), counting an approved absence or a public
holiday as a replacement day

**Adjacent rest** (§ 11 Abs. 4 ArbZG, #2126):
An uninterrupted rest of the applicable § 5 length directly before or directly after a replacement day,
measured from the actual end of the last work before it and the actual start of the first work after it,
never from daily totals. Each side counts on its own: enough on either satisfies it, and hours before
never add up with hours after (7 before and 8 after are no 11). The length is the minimum rest period of
the adult ArbZG regulation covering the employee on that day (`adultArbzgRegulationOn`, so none with
regulations disabled or `executive_exempt`), else the platform baseline
`de_arbzg_min_daily_rest_minutes` (660) in force on it; § 5 Abs. 2 and § 7 deviations are what the policy
sets. An employee with neither on a day needs no rest beside it, so nothing is reported for it: another
employee's policy is never their length. The hours beside it may be any time without work: a free Sunday,
a public holiday, an absence or another replacement day all hold the rest. A day starts and ends at the organization's local midnight,
so a DST change counts as the hours that passed; beside work recorded with an offset the organization
does not have then, at midnight of that offset. Recorded work, plans and a running clock-in end the rest
as they make a day worked (see **Worked day**): nothing counts twice, and a plan nobody worked never
does. A side on a day no roster covers is **open**, unless work already known there is too near.
A worked Sunday or holiday that is replaced but can have no replacement day with adjacent rest is the
finding `arbzg_replacement_rest_adjacency` (subject the worked date, so it stays the same finding when
days are matched otherwise). _Which_ free day a worked day is matched to is arbitrary (nobody designates
replacement days in Z8), so the finding never rests on that day. It is judged over every allocation
(`adjacency.ts`, `rest-allocation.ts`) that gives each replaced worked day a day of its own first: the same
worked days as the replacement matching, so a missing finding and this one always agree. Among those, the
ones that give as many of them as possible a day with adjacent rest count, and among those the ones that
give it to the worked day whose window ends first, then the next. So a worked day goes without where
another one could not be replaced otherwise (the 8th has a free day without rest and shares the only one
with rest with the 15th, which has no other: the 8th is named), the number of findings is exact, and an
employee with any allocation that leaves everyone rest has none.
Unlike a replacement day, the rest can therefore depend on worked days whose window ends later, and theirs
on later ones. An outcome is settled when it is certain from the days read: the worked day keeps a day with
rest however the others are allocated, has none at all, or every worked day it depends on is read.
Employees with one that is not are followed back, ahead, or both in the same way, at the latest from their
first recorded work to their last planned work; the rest itself is worked out once, when it is final. A day with rest to spare, or days without rest to spare
for whoever goes without, end the dependence; a roster where no day has rest settles at once.
**Definite** when days without a roster can change nothing (tier `exceeded`), else **provisional**
(`warning`): an open side, or a day without a roster that could be free with rest, or free without and so
decide whose rest another worked day's replacement costs; `evidence` then ends at the first such day, which
may be a neighbour of a free one that the rest needed would overlap. Both are a `warning`: technical or
organizational reasons may allow it, and Z8 knows them only once documented. A worked day whose
replacement is itself missing or provisional has that finding only.
The acknowledgement (`arbzg_sunday_rest_review` on this finding kind) records the employer's technical or
organizational reason for this finding alone: it supplies no replacement day and leaves a missing one
open. Its fingerprint covers the worked day, the outcome and every day without adjacent rest that could replace
it (of a definite one, every day too short on both sides: a side still open decides nothing about it), with the rest needed and the whole minutes on either side (at most those needed; `running` while a
running clock-in keeps it short), so another replacement day, another rest or another policy length makes
it stale, and so does any other such day of the window that appears or changes: the matched day alone
would need the whole history, and could leave a reason current for a day nobody reviewed. A day without a
roster that has no rest either way counts like a free one, so a definite finding and its review are the
same whatever days are judged.
_Avoid_: daily totals, adding both sides up, the matched day as the designated one

**§ 12 collective arrangement** (#2125):
A collective agreement, or a works agreement based on one, that departs from § 11 ArbZG for the
employees on a work policy. It belongs to the regulation of a **work policy version** and records a
reference, a sector, the agreed minimum of free Sundays and a holiday rule. The agreed minimum lies
between the sector's floor (§ 12 Satz 1 Nr. 1: 10 for § 10 Abs. 1 Nr. 2, 3, 4 and 10; 8 for
broadcasting, theatres, orchestras and Schaustellungen; 6 for cinemas and animal husbandry) and 15.
§ 12 Satz 1 Nr. 2 names no sector, so any **other sector** may agree on a holiday rule and keeps the 15
Sundays. The holiday rule is the statutory window, an own window of 2 to 366 calendar days (the worked
holiday included; the statute names no longest one, a year keeps the days read bounded), or no
replacement day, which drops the holiday obligation only: a worked Sunday, also one that is a
holiday, still needs its own, and the Sunday window never changes. The rules live in
`lib/work-policy/collective-arrangement.ts` and in a database check, also the reference's form: one line,
at most 500 code points, single spaces and no control character. Presets carry no arrangement; a
duplicated policy and a version that does not touch it keep it.
It **covers** an employee on a day when the effective contract of that day (the batch loader, never a
read of the policy tables) resolves to that version with regulations enabled and not
`executive_exempt` (`adultArbzgRegulationOn`, the semantics of `getAdultArbzgPolicyAt`): a Sunday by
its own day, a holiday by the worked day. There is no organization-wide value. Versions never take
effect in the past, so a reduction is never retroactive. Where it lowers a minimum or sets a window the
finding cites § 12 Satz 1 Nr. 1 or Nr. 2; its reference is admin detail, kept in the acknowledgement's
metadata. Reviews and fingerprints follow the figures it leads to (requirement, window, outcome): an
arrangement change that moves them makes a review stale, one that changes only its reference does
not. The change key has no arrangement of its own: what a planner must react to shows in severity, tier
and acknowledgement status. The longest own window of any version in the organization
(`loadLongestHolidayArrangementWindow`) only bounds the holidays looked at; how far work is read is
each employee's own (see **Replacement day**).
_Avoid_: an organization-wide minimum, tariff flag

**Projections**:
One monitor, two projections. Scheduling and Staffing judge recorded work plus draft and published
shifts and proposals (`sundayRestScheduleContributor`, never in the publish block's list). The
review inbox (review domain Sunday & holiday rest) judges recorded work and published shifts of the
whole current roster, so Sunday work without any shift is caught. Restricted readers see days and
dates only, and the length of the rest a replacement day needs; the admin detail holds the required,
covered, free and unknown Sundays, a replacement finding's window, and the free days with the rest beside
them of one without adjacent rest.

## Maternity protection (MuSchG)

Decided in triage of #2058 (2026-11-28). §§ 3–6 MuSchG for pregnant and breastfeeding employees,
judged like the JArbSchG limits through the same findings, acknowledgements and publish check.
Health facts stay out of Z8: it stores only the effective restriction an org admin enters.

**Protection record**:
Statutory context (voided, never edited) an org admin enters for an employee, in two kinds. A
**limits period** (start and end date, both required) says §§ 4–6 apply; it does not say whether
the employee is pregnant or breastfeeding, since the same limits apply to both. A **work-ban period**
(start and end date) says no work may be planned; it is **mandatory** (§ 3 Abs. 2 after birth, or a
total § 16 ban) or **waivable** (§ 3 Abs. 1 before birth, § 3 Abs. 5 after a pregnancy loss from the
13th week), and nothing else says which § 3 case it is. Z8 stores no due date, birth date, pregnancy
week, child count, disability, diagnosis, certificate or note, and computes no period: the admin
enters the dates, guided by the statutory durations in the form (6 weeks before; 8 weeks
after, or 12 after a premature or multiple birth or, on her request, when a disability of the child is
medically established within the 8 weeks (§ 3 Abs. 2), plus days lost through an early delivery; 2, 6 or 8 weeks after a loss from the 13th, 17th or
20th week). A changed date is a void and a new record.
_Avoid_: pregnancy flag, miscarriage flag, storing the due date

**Willingness declaration**:
The employee's express declaration that she is willing to work during a waivable work-ban period
(§ 3 Abs. 1 Satz 1, Abs. 5). Recorded as an append-only event with its work-ban period, effective
instant, who recorded it and when, and whether the employee declared it in Z8 or an org admin
attested it. A **revocation** is a later event with its own effective instant; it has effect for the
future only. The employee can revoke in Z8 herself, effective immediately. A mandatory period accepts
no willingness.

**Who sees what**:
Only org admins create, void and read protection records, and only they see the MuSchG detail of a
finding (Reviews & Conflicts, review domain Maternity protection). The employee reads her own
records and declarations. Everyone else in the restricted audience (planners, scoped managers,
workforce admins, the employee at clock-out) gets a neutral restriction finding: that a shift
conflicts with a work restriction and the operative limit (no work may be planned in this period,
at most 8.5 hours a day, no work after 20:00), never the law, a rule ID, the record kind or its
reason. The projection is applied on the server, on every surface (scheduling banner, publish
dialog and refusal, Staffing, APIs, exports, notifications, counts).
_Avoid_: naming MuSchG, pregnancy or a § to planners

**Enforcement**:
Every organization judges recorded protection the same way; there is no opt-out preference,
because entering a protection record is the organization's decision to protect that employee.
Publication is refused for a shift in a mandatory work-ban period, in a waivable one without
current willingness, or past a § 4 day or double-week limit, the 11-hour rest, § 5 night work or
§ 6 Sunday and public-holiday work, unless a current acknowledgement documents a lawful exception.
The § 4 monthly average only warns. Recording actual work is never blocked; clock-out warns.
A revocation, a voided record or an expired authorization re-judges published future shifts as
findings; it does not unpublish them.

**Maternity exception acknowledgement**:
An org admin's acknowledgement that lets a §§ 5–6 or § 4 breach be published:
- § 5 work from 20:00 to 22:00 (§ 28): the admin confirms the employee's express willingness, a
  medical clearance, a risk assessment ruling out unacceptable lone work, and the date the complete
  application reached the authority; it stops applying when the admin records a refusal or a
  provisional prohibition.
- § 6 Sunday and public-holiday work (§ 6 Abs. 1): the admin confirms willingness, an ArbZG § 10
  ground, and no unacceptable lone work; it stops applying for a week in which Z8 finds no
  work-free substitute day.
- § 29 Abs. 3 authorization (overtime past § 4 limits, night work 22:00 to 06:00): the admin records
  the authority, the decision date and its validity; it covers only shifts inside that validity. It is
  a record for the employee, not acknowledged shift by shift (see Authorization).
Nothing acknowledges a work-ban period (only willingness lifts a waivable one) or the 11-hour rest.

**Maternity working-time limits** (§ 4):
At most 8.5 hours on a local day and 90 hours in any 14 consecutive days, Sundays included; under 18,
8 and 80 hours (the JArbSchG monitor still runs independently). At least 11 hours uninterrupted rest
after the day's work. On monthly average, no more than the contractual weekly hours from the
effective terms (calendar month, warning only; with no contractual weekly hours a review item says
so). Work for other employers is not known and not judged. The values are statutory baselines in the
`maternity_protection` domain.
Days are local days of the organization's calendar zone (the zone shifts are planned in), at clock-out
too. Work across midnight is split into its days, minutes are real elapsed minutes, so a DST change
counts the hours worked, and work at the same time counts once. The exact time is compared with the
limits, over the whole day, window or rest; only the minutes a finding reports are rounded, to the
breach's side of the limit, and the part of a minute a work record's whole-minute duration drops is
work. Recorded work counts as recorded; a
planned shift carries wall times only, so the minimum break is assumed to be taken (§ 4 ArbZG: 30
minutes past 6 hours of work, 45 past 9; under 18 § 11 JArbSchG), as for youth limits. Where a break
lies is not known: it is taken in the middle of the work. A planned shift already worked, or still
being worked, counts once.
What a limits period covers: the **daily limit** judges its days, so of a night shift into its first
day only the hours on that day. The **14-day limit** judges, for each of its days, the 14 days up to
and including that day: work before the period counts (an employee protected from today may already
have worked most of her 90 hours), work after its last day does not. Every window of 14 consecutive
days that ends in the period is judged this way, whatever weekday it starts on; one that ends on an
unworked protected day adds nothing, because every window that contains protected work is covered by
its last worked protected day, and work wholly before the period is not judged. **Rest** is owed when
the work before or after it lies, in part, on one of its days. The age on the day judged decides
between 8.5/90 and 8/80; an unknown birthday is judged as an adult's.
Work without a gap (planned, running or recorded pieces that adjoin or overlap, across midnight too) is
one **working day**, however many pieces it comes in: no rest lies between them, and the daily and
14-day limits still apply to it. A gap shorter than 11 hours is a break only within one working day:
pieces of one shift, or work starting on the same local day as the working day whose last end lies
within 13 hours of its first start (24 hours less the rest). Any other one cuts the rest short, on the
work that follows it.
The **monthly average** (#2118) is judged per calendar month of the organization's zone: the hours
worked and planned in the month against its **contractual hours**, a seventh of the contractual weekly
hours for each calendar day she is employed in the month, compared exactly. That is the average week of
the month (hours divided by its days over seven), with no regard to which weekdays are worked: a month
of 23 weekdays worked 8 hours each is past 40 hours a week. Absences and holidays are neither hours
worked nor taken out of the month. The weekly hours are those of the effective terms on each day (own
terms, else inherited from the Primary Team's or organization's default), so a change within the month
counts from its day; on-call terms give their agreed weekly hours (a minimum without § 12 TzBfG's extra
calls). A work policy's schedule is not a contract, and none is assumed: 0 hours, or an on-call
agreement without weekly hours, are no contractual hours. A day outside employment and an External
Contractor's day count neither hours nor allowance.
A month is judged once she works on a protected day of it she is employed on: its work up to the last protected day worked
counts, work before the period too and work after it not, against the whole month's contractual hours,
so a period's edge never makes a shorter average. A month in which any employed day has no contractual
hours is not judged; org admins get one review item per employee (a limits period in the review horizon
touches such a month), planners nothing. The breach is one warning for the month, not on its work. It
never blocks publication, an edit or an approval and has nothing to acknowledge. Restricted readers get
the limit by name only, "the contractual weekly hours on monthly average": a figure would tell a
contract term. They are not told the month either: Scheduling's finding has no day or period, and an
identifier keyed with the server's secret stands for its month. What a warning cannot hide is that planned hours are past it.
A breach of the other limits is a finding on each piece of work of the day judged; it blocks publication on planned work,
never on recorded or running work. A clock-in on a shift makes only the past running work: while the
shift's time still ahead lies on the day judged, or in the 11 hours cut short, the finding is on the
shift and blocks, as before the clock-in. It refuses also a shift that takes an already published day past
its limit, or deepens it. What goes live is judged with published shifts, recorded work and the drafts
published with it: a draft outside the publication does not count until it is published itself, and
an edit of a published shift or an approved shift request counts no draft. Scheduling's findings,
which planners read, consider every draft.

**Maternity night work** (§ 5):
No work from 20:00 to 06:00 on the days of a limits period, as wall times of the organization's calendar
zone (like the other limits, at clock-out too), in real time across a DST change. It is judged in two
parts, each a finding of its own: **evening work** from 20:00 to 22:00, which the § 28 exception may
allow, and **night work** from 22:00 to 06:00, which nothing acknowledges (an authorization may cover
it, #2121). Of a night shift into or out of the period only the hours on its days count. The whole time
between start and end counts, breaks included: where one lies is not known. A finding is about a shift
with the work recorded for it, or about work without a shift; it blocks publication while time still
scheduled lies in these hours, also while she is clocked in on the shift: what was worked blocks nothing. Restricted readers get "no work after 20:00" or "no work between 22:00 and 06:00", dated by the work's own
days: those of its hours in the period are for org admins only, as they would tell where the period
starts or ends. They get nothing for evening work an acknowledgement covers.
The **evening exception** is acknowledged per finding, by an org admin, with the conditions above, confirmed
one by one, and the day the authority received the complete application, which is not after today or
the day of the work. No reason or note is taken: it could hold a health fact. Its fingerprint is the
shift's exact times, its evening hours and the evening work outside it in started quarters of an hour,
so the shift worked as planned stays covered and one moved or overrun does not. A **refusal** or
**provisional prohibition** (an *ending*, per employee) ends, from its recording on, the exceptions
acknowledged up to then and those for an application received before or on its day (organization zone);
only one received on a later day is acknowledged anew. Whether an ending was in force is judged at the
time of the evening work, for coverage and for acknowledging alike: one withdrawn after the work began still ends the
exception for it, and one recorded after the work was done neither ends nor refuses it. Evening work done before stays documented; published shifts become findings and stay
published. An ending the authority lifted, or recorded in error, is withdrawn, never edited, and what it
ended applies again from then on.

**Maternity Sunday and holiday work** (§ 6 Abs. 1):
No work on Sundays and public holidays on the days of a limits period: the whole local day of the
organization's calendar zone (the zone shifts are planned in; at clock-out too), in real time across a DST
change. Of work across midnight only the hours on a restricted day of the period count; a minute is
work. Z8 knows no half holidays. Breaks count, and a finding is about a shift with the work recorded for
it, or about work without one, as for night work; it blocks publication while time still scheduled lies on
such a day. Work from a Sunday into a holiday is one finding. Restricted readers get "no work on
Sundays and public holidays", dated by the work's own days, and nothing of work an acknowledgement covers.
**Public holidays of the worksite** are those of the holiday calendar assigned to the employee: to her,
to her Primary Team (a site's calendar) or to the organization, all of them together, as for minors. A
location has no calendar of its own, so a shift at another location changes nothing. Days the
organization categorizes as its own (company holiday, training day) are no public holidays (a day a
preset imported as `public` is one in any category), nor is what a
preset imported without a category as another type than `public` (bank day, observance…); a day nothing
says this of counts. ArbZG § 11 reads holidays more narrowly (`publicOnly`, above); the two are judged
independently, so a worked Sunday may show both a work restriction and a missing replacement day. An assignment gives the days of a holiday inside its effective dates, several together.
Without an assigned calendar no day is known to be a holiday: Sundays alone are
judged, and the limits-period form says so.
The **Sunday and holiday exception** is acknowledged per finding by an org admin, who confirms her
willingness and that no unacceptable danger from working alone exists, and names the number of § 10 ArbZG that
allows the work (a fixed list). No note or reason is taken. Its fingerprint is the shift's exact times,
its hours on restricted days and the restricted work outside it in started quarters of an hour. It covers
only while each week with restricted hours of the work has a **substitute day**, judged anew each time and
not in the fingerprint: without one the acknowledgement documents nothing (for review it no longer
applies, and is never stale), with one it applies again, and none is given meanwhile.
- The **week** is the compliance week, Monday to Sunday, that holds the Sunday or holiday worked: for a
  Sunday, the six days before it. A free day of another week is none of this one's.
- The **substitute day** is a whole local day of that week without any work, that is no Sunday and no
  public holiday: those are free anyway. It must follow the uninterrupted rest of 11 hours, so the
  work-free time around the day lasts 11 hours longer than the day (35 hours), into the neighbouring week
  too; while that rest's baseline is missing no day is one. One serves every restricted day of its week. Why the day is free does not matter (an absence too).
Work is what the other limits count: recorded, running and planned, every draft for planners and the review,
in the publish guards only drafts going live, at clock-out none. A publication or an edit that takes the substitute day from a published,
acknowledged shift is refused, whatever day of the week it is about, as an edit that shortens the rest
before that day is; also when the holiday was already worked on its shift and what is published is later work of its week.
Work recorded without a shift, or in the time of a draft (whose plan alone the guards leave out), is protected likewise.
An acknowledgement goes with the work recorded under it when the shift is deleted or edited away, or one is saved over the
work: it covers exactly the work its fingerprint was given for (the acknowledged shift's times are kept with it, the
shift's history is not, so work in the time of a shift changed before it was worked counts as well). Planned work is covered by
its own fingerprint alone. What takes the day is refused and told, on every
restricted surface, as a conflict of the planned work that takes it (in the findings list, of the planned work of
the window), never of the acknowledged work, which blocks for them only as it would without an acknowledgement: outside the acknowledged work's own days nothing else would show
that an acknowledgement exists. Work recorded anyway leaves the shift a finding; a week already without one does not
lock its other shifts. Clock-out warns also where the closed work, beyond what was planned, takes the day of other acknowledged work.

**Authorization** (§ 29 Abs. 3, #2121):
Statutory context (voided, never edited) an org admin records for an employee with a limits period: what the
authority allows (**overtime**, **night work** or both), the authority's name, the day of its decision (not
after today) and the validity, first and last day in the organization's calendar, starting no earlier than
the decision and at most 731 days. No reason, certificate or note. Z8 does not check the conditions of
§ 29, which the authority did, nor any figure its decision sets.
It covers work that lies whole in its validity: every protected local day the work touches, with the whole shift
while any of it is still planned. A night shift over the validity's first or last midnight is not
covered, nor partly. Days without protection need none; successive authorizations of the same scope join
where no day is missing between them. Each scope covers its own limits:
- **Night work** covers the time from 22:00 to 06:00 of § 5. Evening work from 20:00 to 22:00 has the § 28 exception
  alone, so a shift from 19:00 to 23:00 needs both, and either covers nothing of the other.
- **Overtime** covers the daily and the 14-day limit, under 18 too (JArbSchG still runs), and the monthly
  average. A breach is covered whole or not at all: by all the work that adds up to it (of the day, of the 14
  days, of the month), each shift with all its protected days, also those outside the day, the 14 days or the month.
  So one valid for the last of the 14 days alone covers nothing of them.
Nothing covers a work ban, the rest, or Sundays and holidays. What is covered conflicts with nothing: not for
planners, Staffing, clock-out or the review, where it needs nothing either. A breach it allowed is no prior one for the publish
guards: an edit out of the validity is refused, also with less work, as nothing can be acknowledged for it.
**Expiry**: work after the last day is not covered. When the authority ends it earlier, the record is voided and one with
the shorter validity recorded, which keeps the work done in it covered. Published shifts become findings and stay
published.

**Maternity retention**:
An employee's protection records, willingness events, acknowledgements and authorizations are kept
until two years after the later of the last record's end date and the last substantive change to
any of them (§ 27 Abs. 5 MuSchG is the minimum), then deleted by a scheduled job. Reading and
recomputing do not extend the period. Audit log entries keep only the event type, actor, time and
an opaque record id: no dates, kinds, rule names or fingerprints. Legal holds follow #2064.
The period is one per employee and organization, over all of these, evening endings included, and they
go together. Days are the organization's calendar days, and the two years run from the end of the last
one, so the whole anniversary day is kept; two years after 29 February end with 28 February. The end
date is that of the records in force: a voided one protects on no day and counts by its void. An
authorization's validity does not count, as it applies on protected days alone. A substantive change is
what writes one of these rows: a record or its void, a declaration or revocation, an acknowledgement,
an ending or its withdrawal, an authorization or its void.

**Where it lives** (#2115): records in `employee_maternity_protection` (migration 0375, void-only,
no void reason) through `maternity/protection-records.ts`; org-admin actions and the employee's own
read in `settings/employees/maternity-protection-actions.ts`. The `maternity_protection` contributor
(`maternity/maternity-contributor.ts`) judges planned shifts, Staffing proposals and completed work
against work-ban periods (`maternity/work-ban.ts`); it is always registered among the blocking
contributors and, unlike JArbSchG, guards edits of published shifts without any preference
(`alwaysBlockingScheduleContributors`). `toStatutoryComplianceFinding` projects every maternity finding
as a neutral `work_restriction` with its operative limit (`maternity/work-restriction.ts`), the
publish and edit refusals then name no law, and the generic restricted redaction refuses maternity
findings outright. Clock-out answers with a neutral `work_restriction` warning and writes nothing
(`maternity/clock-out.ts`). A work-ban period's days are the organization's calendar days; recorded
work in one is a non-blocking finding the review domain lists.
A record write commits with its audit entry or not at all, and waits for the employee's shifts just
going live: publication, shift request approval and edits of published shifts lock the shift rows,
then hold the employee's records until they commit (`maternity/protection-lock.ts`). The personal
data export holds the employee's records, voided ones included, in the employee and the admin
export; only she and org admins can start one.
**Willingness** (#2116) is stored in `employee_maternity_willingness_event` (migration 0376): append-only
rows (a trigger refuses updates and direct deletes) that belong to one waivable record and go with it,
written by `maternity/willingness-events.ts` through the records' own write path
(`maternity/record-write.ts`: lock, audit, value-free failure). What the employee enters takes effect
at once; an org admin may attest an effective time in the organization's timezone, for a revocation
not before it is recorded. `maternity/willingness.ts` derives when she is willing: a revocation ends
every declaration effective before it and every one recorded before it, so only a declaration recorded
afterwards, for a later time, starts it again. A waivable period bans the work outside these spans, to
the minute, so a revocation leaves earlier work alone and makes published future shifts findings. A
corrected period (void and new record) needs a new declaration; the voided record's events stay
readable for the employee and org admins. What they read tells current willingness from willingness
that starts later (`scheduled`), which can be declared from now or revoked before it starts.
It also says which events the server would accept now (`accepts`, by the write's own check), and the
controls offer those alone: an announced revocation cuts off declarations effective before it, so she
may have to wait for it, while an org admin may attest one for later or backdate a paper declaration,
also after the period.
**Working-time limits** (#2117): org admins record a limits period beside work bans
(`recordMaternityLimitsPeriod`, at most 731 days, both dates required). The 731-day cap is an input
sanity bound: longer protection is recorded as successive periods. The baselines `de_muschg_*` and
the assumed breaks `de_arbzg_break_*` are seeded by migration 0377, which `db:push` re-applies. The
rules are functions in `maternity/working-time-limits.ts` (pure), their reads in `working-time-facts.ts`. The contributor judges recorded work, open clock-ins,
planned shifts and proposals together, 15 days around the judged window, and reports what work on a
judged day helps cause; the publish and edit guards compare breaches by rule and judged day
(`maternityBreachScopeOf`), rests cut short on one day one by one (a rest is judged with every day
of the working day before it and the day before that, whose work decides whether it is cut; a second
one is caused, also with a smaller shortfall; a reordered day that worsens none is not), and tell the contributor which drafts go live (`draftsGoingLive`); the
youth monitors count all drafts there. Letting shifts of an employee with a limits period go live is
serialized (`protection-lock.ts`), since two shifts may break a limit only together. Clock-out judges recorded
work alone, up to the closed work and after the automatic break is enforced, and gives one neutral
warning per limit broken by any recorded part of the working day: the parts a break closed told nobody.
Both web clocks show it (`components/time-tracking/clock-out-warnings.tsx`). Staffing is told
that a proposal deepens a broken limit, never by how much.
**Monthly average** (#2118): a rule in `working-time-limits.ts` (finding on the month, severity warning),
fed by `maternity/contractual-hours.ts`, which resolves the effective terms of every day of the months
the judged days touch; the work read covers those months whole. The projection drops its limit and day
and gives its month an opaque subject (`work-restriction.ts`), the clock-out warning its value. Missing hours are
`missingWeeklyHoursReviews`, read by the review inbox alone: their kind has no operative limit, so the
projection refuses them.
**Night work** (#2119): the pure rule is `maternity/night-work.ts`, its hours are baselines seeded by migration
0378. The acknowledgement kind `maternity_evening_exception` is stored like every statutory one (its
conditions in `metadata`), the endings in `employee_maternity_evening_ending` (migration 0378). The
contributor attaches the state itself (`maternity/evening-exception.ts`), because endings count beyond
the fingerprint; `evening-exception-review.ts` presents and acknowledges for Reviews & Conflicts,
`evening-exception-endings.ts` records and withdraws on the employee's page. Both write through
`record-write.ts` (lock, audit with an opaque id, value-free failure), so a publication sees an ending
whole or comes before it; documenting an exception, evening or Sunday and holiday, does so as the
documenting command's maternity write policy (`maternity-write-policy.ts`), auditing only a row it created.
**Sunday and holiday work** (#2120): the pure rule is `maternity/sunday-holiday-work.ts`, holidays are read by
`loadPublicHolidayDateKeys` (`holiday-days.ts`). The kind `maternity_sunday_holiday_exception` is stored like
the evening one; no table and no ending. `sunday-holiday-exception.ts` attaches its state: work outside the
judged days is reported only where its week takes the exception from it, and then blocks while planned work
takes part in that week. It names what takes the day (`substituteDayTakenBy`) and withholds the acknowledged
work (`subjectWithheld`) or, of work done, its block (`blocksForSubstituteDayAlone`); `documentedBy` matches what is acknowledged to recorded work whatever shift it belongs to now; `onTakingWork` (`work-restriction.ts`) attributes it, and the projection of a withheld one is opaque.
`exceptionUnavailable` on the finding tells `causedBlockingFindings` that a breach
whose block was lifted is caused by the change. `sunday-holiday-exception-review.ts` presents and acknowledges.
**Authorizations** (#2121) are stored in `employee_maternity_authorization` (migration 0379, void-only) and
written by `maternity/authorization-records.ts` through `record-write.ts`. `authorization.ts` (pure) says whether
they cover days; the § 4 and night rules attach it as a `current` acknowledgement state to a finding without
an acknowledgement kind (`isAuthorizedWorkRestriction`), which the seam lifts like an acknowledged one.
**Retention** (#2122): the hourly cron job `cron:maternity-retention` (`lib/jobs/maternity-retention.ts`)
erases what has expired, organization by organization. `maternity/retention-deadline.ts` (pure) says when,
`maternity/retention.ts` judges each employee again and erases her data in one transaction under the
records' lock. The acknowledgements' guard admits it alone (migration 0380, which `db:push` re-applies):
the transaction names the employee, and only her maternity kinds may go, while nothing of her maternity data
ended or changed within two years (less two days' slack; it names every table retention counts); willingness
events go with their record. It holds the organization's row `FOR SHARE`, as the timezone decides, and gives
way after a short wait. A date it cannot read (`infinity`) fails that employee alone, kept and reported each
run; the tables do not refuse one, the stores do. The erasure writes no audit entry, having no actor. The retained entries name
no employee, so nothing attributes them any more: in the personal data export what she did herself becomes
an action with no person, what others did about her leaves hers, and an org admin's remain actions
with no person.
Queries on protection records, or on what only protected employees are read for, run in
`withoutBoundValues` (`maternity/value-free-failure.ts`): a failed one logs its `errorLogSummary` and
rejects with a failure that carries no bound value, cause or detail.

**Out of scope** (#2058): a maternity-protection absence category and its payroll mapping
(follow-up), § 3 Abs. 4 early return after a child's death, partial § 16 bans, § 7 nursing breaks,
§§ 9–13 risk assessment and unsuitable working conditions, § 27 notices to the authority, maternity
benefits and employer allowance, dismissal protection, BEEG parental leave, and work for other
employers.
