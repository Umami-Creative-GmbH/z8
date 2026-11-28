# Approvals

Deciding approval requests and delivering their cards while each organization moves each approval kind from legacy requests to canonical workflows.

## Language

### Rollout

**Lifecycle mode**:
The rollout stage of one approval kind in one organization: `legacy`, `shadow`, `ready`, `canonical` or `complete`. It only moves forward; an organization with no recorded stage is in the kind's starting stage (`legacy`, or `complete` for a **Canonical-only kind**).
_Avoid_: rollout mode, cutover state

**Canonical-only kind**:
An approval kind decided by canonical workflows from its first day in every organization (ADR-0002; period submissions, absence change requests, personal details change requests): its lifecycle mode starts and stays `complete`, it has no cutover, and no legacy request is ever written for it. Declared in `workflow/kind-start.ts`. A personal details change request also routes by itself: its one stage names the employee's deciders, never approval policies or managers.
_Avoid_: canonical-first, greenfield kind

**Approval authority**:
Which record decides an approval: **legacy** (legacy requests decide; lifecycle mode `legacy`, `shadow` or `ready`) or **canonical** (canonical workflows decide; `canonical` or `complete`).
_Avoid_: "legacy mode" when authority is meant

**Shadow mirroring**:
Copying each legacy write into a canonical workflow while legacy authority still decides, in lifecycle modes `shadow` and `ready`.
_Avoid_: mirroring (unqualified), shadow observation

**Observed workflow**:
The canonical workflow that shadow mirroring keeps for one legacy request. It follows the legacy request and never decides.
_Avoid_: shadow workflow, mirror

**Late mirroring**:
Mirroring a legacy request that was submitted before shadow mirroring began, as a fresh submission, when it is first acted on under shadow mirroring, so the action itself can be mirrored onto its new observed workflow.
_Avoid_: backfill, bootstrap

**Compatibility writing**:
Keeping legacy requests in step with canonical workflows once canonical authority decides, in lifecycle mode `canonical`.
_Avoid_: reverse mirroring

### Routing

**Approval route**:
What submitting one approval kind for one requester at one instant would produce: **routed** (a request would be written, with the approver stages that would decide it, even when every stage completes automatically because the requester is their own approver), **skipped** (the request path writes no request because no approver is needed, such as an owner recording their own manual work) or **unroutable** (submitting would fail).
_Avoid_: route (unqualified; Time Tracking's scope routing is a different thing), routing check, approver check

**Approval route preview**:
Working out approval routes without starting a workflow or writing a request, by the same rules a submission applies. Where the outcome depends on the request itself (how far back it reaches, its amount, category or items), it shows the route for when approval is needed rather than guessing a skip.
_Avoid_: dry run, simulation

**Shift request decider**:
A manager or admin on the current roster at the instant, who may approve or reject shift requests (swaps and pickups), except their own (ADR-0004). The pending shift request list and the decision check use this one rule.
_Avoid_: shift approver, shift manager

**Prospective requester**:
Someone who is not an employee yet, previewed as a member of a team with no managers, groups or account of their own.
_Avoid_: invitee (Organization's word for how they arrive), synthetic employee

### Deciding

**Approval inbox**:
The single workspace (`/approvals/inbox`) where authorized approvers review and decide pending requests across all supported approval kinds, including absences, absence change requests, time approvals, expense reports, earlier expense claims, period submissions, ArbZG compliance exceptions, and personal details change requests (shown only to the approver they are assigned to).
_Avoid_: legacy approvals page, approvals workspace, compliance settings queue

**Compliance exception approval**:
A manager or compliance-manager decision on an employee's ArbZG working-time or rest-period waiver (`compliance_exception`), surfaced in the Approval inbox via a dedicated adapter with deliberate single-item review, required rejection reason, and no deputy covering (ADR-0005).
_Avoid_: compliance settings, ArbZG settings queue

**Time approval**:
An approval of one of the three time kinds, each about one work period: a time correction, a manual time submission or a policy clock-out.
_Avoid_: time request, time entry approval

**Decision right**:
Why one person may decide one approval, and as whom: as its approver, an eligible manager, a manager of approvals or a covering deputy. A decision is made under exactly one right, which is never exchanged for another if it no longer holds; a person's own right wins over covering, and a card conveys only its recipient's right as approver or covering deputy.
_Avoid_: authority (approval authority is legacy or canonical), management authority, permission

### Deputies

**Deputy decision**:
A decision made by an approver's deputy, during the approver's approved absence, on an approval still assigned to that approver. It records both people.
_Avoid_: delegated decision, proxy approval, on-behalf decision (that term means acting for the requester)

**Covering**:
A deputy covers for an approver on each day, in the approver's timezone, of the approver's approved absence that names them and does not count as working time, while the organization lets deputies decide approvals and the deputy is active and can use the approval inbox. Covering never reaches back before the absence was approved or before this deputy was named, so a later approval or a replacement deputy brings no cards for approvals already waiting. Resolved only by `deputy/covering-store.ts`.
_Avoid_: standing in, substituting, "Vertretung" (German copy says "Abwesenheitsvertretung")

**Acting-for record**:
The stored fact that a deputy decision was made: the deputy, the approver acted for, the absence that made the cover, the authority, the subject and the outcome. One row per decision in `approval_deputy_decision`, written in the decision's transaction (`deputy/deputy-decision-store.ts`), keeping the absence by value with its dates so a cancelled absence still gets its return summary; canonical decision events carry the same acting-for in their metadata. Own rights win: an approver, eligible manager or manager of approvals never makes a deputy decision.
_Avoid_: delegation log, proxy record

### Cards

**Review binding**:
An opaque handle on a card, permanently tied to its organization, recipient, submission cycle, assignment, submitted revision and the approval authority it was issued under. It decides only under that same authority. A deputy card's binding also names the absent approver its recipient acts for, and decides only while the recipient is still **Covering** for them.
_Avoid_: card token, action handle
