# Page width audit and proposal

Date: 24 December 2026. Status: proposal, not implemented. Source reading only; no page was rendered. Widths are computed from class values.

261 views were checked. Tabs, modes and separate error states count as their own view. Redirects are left out.

| Finding | Views | Meaning |
| --- | --- | --- |
| Fine | 151 | The width suits the content and does not change |
| Too wide | 54 | Labels, values and actions drift apart on large screens |
| Jumps | 31 | The width or column layout changes between tabs, or between loading and loaded |
| Too narrow | 16 | Content is squeezed into 896px beside empty space |
| Misaligned | 9 | Blocks or messages do not share the page's edges |

## Proposed rule

| Width | Maximum content width | Used by |
| --- | --- | --- |
| Standard (default) | 88rem (1408px) | Everything under `/settings`, and every page not listed below |
| Wide | 120rem frame (1872px of content) | `/`, `/today`, `/time-tracking`, `/analytics/*`, `/reports/*`, `/payroll` |
| Canvas | No limit | `/calendar`, `/scheduling`, `/organization` |

1. The width belongs to the route. Header, tab strip, every tab, loading, empty and error states share it.
2. All widths start at the same left edge.
3. `page-measure` (896px) stops being a page width. Forms, switch rows and short lists use a split card instead: title and help in a 20rem left column, controls in a right column of at most 56rem.
4. Card grids add columns when there is room. They do not stretch a fixed 2 or 3 columns.
5. Layouts inside a page respond to the page container, not to the screen width.

Pages without the app navigation (sign-in, onboarding, kiosk, legal, platform admin) keep their own layouts.

## Route map

### Settings

| Route | View | Now | Finding | Problem | Proposed |
| --- | --- | --- | --- | --- | --- |
| `/settings` | page | 896px | Too narrow | 2 card columns stop at 896px, about 460px stays empty at 1920 and about 970px at 2560 while the page scrolls long | Standard |
| `/settings/employees` | tab=employees (local state, not in URL) | up to 1872px | Jumps | Skeleton at frame width, then 896px 'Loading...' block while organization.isLoading, then frame again | Standard |
| `/settings/employees` | tab=members (local state) | up to 1872px | Fine |  | Standard |
| `/settings/employees` | tab=invitations (local state) | up to 1872px | Fine |  | Standard |
| `/settings/employees` | tab=invite-codes (local state) | up to 1872px | Fine |  | Standard |
| `/settings/employees/:employeeId` | tab=overview | 896px | Too narrow | 3-column layout squeezed into 896px: info card 288px truncates name and email, form fields about 260px, equipment table cramped, right side of the screen empty | Standard |
| `/settings/employees/:employeeId` | tab=contract | 896px | Too narrow | Very long single 896px column; 6-7 column weekly table and 3-column history form are cramped | Standard |
| `/settings/employees/:employeeId` | tab=time-balance | 896px | Fine |  | Standard, split card |
| `/settings/employees/:employeeId` | tab=assignments | 896px | Too narrow | 5 small cards in one 896px column with unused space on the right | Standard |
| `/settings/employees/:employeeId` | tab=offboarding | 896px | Fine |  | Standard, split card |
| `/settings/employees/:employeeId` | tab=personnel-file | 896px | Fine |  | Standard, split card |
| `/settings/employees/:employeeId` | invitation draft (no tabs) | 896px | Too narrow | Same squeezed 288px / 592px split as the overview tab | Standard |
| `/settings/employees/:employeeId` | missing employee / load error | 896px | Fine |  | Standard, message capped |
| `/settings/employees/:employeeId` | reduced variant (personal details / emergency contacts only) | 896px | Fine |  | Standard, split card |
| `/settings/teams` | page | up to 1872px | Too wide | Fixed 3 columns stretch each small card to about 610px at 2560; opening a team then drops the page to 896px | Standard |
| `/settings/teams/:teamId` | page | 896px | Too narrow | Two-card layout squeezed to 288px + 592px although its list page uses the full frame | Standard |
| `/settings/organization` | page | 896px | Fine |  | Standard, split card |
| `/settings/roles` | tab=roles | up to 1872px | Fine |  | Standard |
| `/settings/roles` | tab=team-permissions | up to 1872px | Fine |  | Standard |
| `/settings/vacation` | tab=vacation, sub-tab policies | up to 1872px | Fine |  | Standard |
| `/settings/vacation` | tab=vacation, sub-tab categories | up to 1872px | Fine |  | Standard |
| `/settings/vacation` | tab=vacation, sub-tab assignments | up to 1872px | Too wide | Employee name and its row actions sit at opposite ends of rows up to about 1820px wide on big screens | Standard |
| `/settings/vacation` | tab=holidays, sub-tab presets | up to 1872px | Too wide | Fixed 3 columns stretch small preset cards to about 600px at 2560 | Standard |
| `/settings/vacation` | tab=holidays, sub-tab assignments | up to 1872px | Too wide | Two-button nested tab strip and short assignment rows stretch across the whole frame | Standard |
| `/settings/vacation` | tab=holidays, sub-tab custom | up to 1872px | Fine |  | Standard |
| `/settings/vacation` | tab=holidays, sub-tab categories | up to 1872px | Fine |  | Standard |
| `/settings/vacation/employees` | page | up to 1872px | Fine |  | Standard |
| `/settings/vacation/employees/:employeeId` | allowance editor (org admin) | 896px | Too narrow | Balance stats wrap inside a 592px card; drops from a 12-column full-frame list to 896px | Standard |
| `/settings/vacation/employees/:employeeId` | severe disability only (non-admin permission holder) | 896px | Fine |  | Standard, split card |
| `/settings/vacation/severe-disability` | page | 896px | Fine |  | Standard, split card |
| `/settings/contracts` | tab=defaults | up to 1872px | Too wide | Date and number inputs grow to about 590px at 2560 while selects stay short, so fields drift apart | Standard |
| `/settings/contracts` | tab=templates | up to 1872px | Too wide | Only 2 columns at any size, so small cards reach about 900px at 2560 | Standard |
| `/settings/contracts` | tab=work-policies | up to 1872px | Fine |  | Standard |
| `/settings/contracts` | tab=contractors | up to 1872px | Fine |  | Standard |
| `/settings/contracts` | tab=bulk | up to 1872px | Too wide | Date and file inputs stretch to about 590px at 2560 while selects stay short | Standard |
| `/settings/contracts` | tab=reviews | up to 1872px | Too wide | Explanatory text and review rows run across up to about 1820px | Standard |
| `/settings/contracts` | tab=statutory | up to 1872px | Too wide | Switches sit about 850px from their label at 1920 and about 1350px at 2560 | Standard |
| `/settings/custom-fields` | tab=employees | 896px | Fine |  | Standard, split card |
| `/settings/custom-fields` | tab=projects (projects module on) | 896px | Fine |  | Standard, split card |
| `/settings/custom-fields` | tab=customers (projects module on) | 896px | Fine |  | Standard, split card |
| `/settings/locations` | page | up to 1872px | Fine |  | Standard |
| `/settings/locations/:locationId` | page | up to 1872px | Jumps | Frame skeleton, then an 896px error/not-found state (:343-345); also the only record detail in this area at full frame while team, employee and allowance details are 896px | Standard |
| `/settings/approval-policies` | tab=policies | 896px | Fine |  | Standard |
| `/settings/approval-policies` | tab=groups | 896px | Fine |  | Standard |
| `/settings/approval-policies` | tab=triage | 896px | Fine |  | Standard, split card |
| `/settings/approval-policies` | tab=escalation | 896px | Fine |  | Standard, split card |
| `/settings/approval-policies` | tab=attention | 896px | Fine |  | Standard, split card |
| `/settings/approval-policies` | tab=channels | 896px | Fine |  | Standard |
| `/settings/approval-policies` | tab=history | 896px | Fine |  | Standard |
| `/settings/compliance/works-council` | page | 896px | Fine |  | Standard, split card |
| `/settings/implementation-checklist` | page | 896px | Too narrow | Checklist cards are only about 440px wide, so title, description and badges compete for one row | Standard |
| `/settings/skills` | page | 896px | Fine |  | Standard |
| `/settings/profile` | page | 896px | Fine |  | Standard, split card |
| `/settings/security` | page | 896px | Fine |  | Standard, split card |
| `/settings/notifications` | page | 896px | Fine |  | Standard, split card |
| `/settings/wellness` | page | 896px | Fine |  | Standard, split card |
| `/settings/my-data` | page | 896px | Fine |  | Standard, message capped |
| `/settings/enterprise/identity-setup` | tab=local-mfa | up to 1872px | Misaligned | Inside one tab the blocks alternate full / 896px / full / 896px, so right edges zigzag; the skeleton shows the form block at full width | Standard |
| `/settings/enterprise/identity-setup` | tab=setup (default) | Own value | Jumps | Effective width 1040px while local-mfa is full frame and sso/social-oauth are 896px; progress bar stops at 672px; loading card is full frame | Standard |
| `/settings/enterprise/identity-setup` | tab=sso | 896px | Jumps | 896px next to a 1040px wizard and a full-frame MFA tab; loading card is full frame | Standard |
| `/settings/enterprise/identity-setup` | tab=social-oauth | 896px | Jumps | Narrower than the local-mfa and setup tabs of the same page; loading card is full frame | Standard |
| `/settings/enterprise/api-keys` | tab=keys (default) | up to 1872px | Jumps | States go frame skeleton, then 896px context check or error alert, then full-frame table; the table itself has the right width | Standard |
| `/settings/enterprise/api-keys` | tab=webhooks | up to 1872px | Too wide | On 1920 and wider the switch and menu sit 1300px or more from the webhook name, with an almost empty card between | Standard |
| `/settings/enterprise/api-keys/:keyId` | page | 896px | Too narrow | 6-column request log squeezed into 896px with routes breaking mid-word, while its list page is full frame | Standard |
| `/settings/enterprise/domains` | tab=domains (default) | 896px | Jumps | Loading card is full frame, content then shrinks to 896px | Standard, split card |
| `/settings/enterprise/domains` | tab=branding | 896px | Jumps | Loading card is full frame, content then shrinks to 896px | Standard, split card |
| `/settings/enterprise/email` | tab=delivery (default) | 896px | Jumps | 896px here, full frame on the Templates tab of the same page | Standard, split card |
| `/settings/enterprise/email` | tab=templates | up to 1872px | Jumps | Opening ?tab=templates shows an 896px skeleton, then a full-frame workspace; at a 1440 viewport the viewport-based xl palette leaves the editor only about 170px | Standard |
| `/settings/audit-export` | tab=activity (default) | up to 1872px | Fine |  | Standard |
| `/settings/audit-export` | tab=config | 896px | Jumps | 896px while the Activity and Packages tabs are full frame; loading card is full frame | Standard, split card |
| `/settings/audit-export` | tab=packages | up to 1872px | Fine |  | Standard |
| `/settings/audit-export` | tab=keys | 896px | Jumps | 896px while the Activity and Packages tabs are full frame; loading card is full frame | Standard, split card |
| `/settings/avv` | page | 896px | Fine |  | Standard, message capped |
| `/settings/billing` | page | 896px | Fine |  | Standard, split card |
| `/settings/billable-time` | page (rates) | 896px | Fine |  | Standard, split card |
| `/settings/billable-time/cost-rates` | page | 896px | Fine |  | Standard, split card |
| `/settings/billable-time/accounting` | page | 896px | Fine |  | Standard |
| `/settings/export` | tab=export (local state) | 896px | Fine |  | Standard, split card |
| `/settings/export` | tab=history (local state) | 896px | Fine |  | Standard |
| `/settings/export` | tab=storage (local state) | 896px | Fine |  | Standard, split card |
| `/settings/export/history/:organizationId` | history (same three tabs, opens on history) | 896px | Fine |  | Standard |
| `/settings/export/history/:organizationId` | switch organization | 896px | Fine |  | Standard, message capped |
| `/settings/export-operations` | page | up to 1872px | Fine |  | Standard |
| `/settings/import` | tab=clockodo (default; connect, preview, selection, result steps) | 896px | Fine |  | Standard, split card |
| `/settings/import` | tab=clockodo (user mapping and project mapping steps) | 896px | Too narrow | 5-column user mapping has 848px, so longer emails wrap names or push the action select into horizontal scroll | Standard |
| `/settings/import` | tab=clockin | 896px | Fine |  | Standard, split card |
| `/settings/import` | tab=csv | 896px | Fine |  | Standard, split card |
| `/settings/import/:batchId` | csv work review | up to 1872px | Fine |  | Standard |
| `/settings/import/:batchId` | provider work review (Clockodo, Clockin) | up to 1872px | Too wide | Vacation category selects stretch over the whole pane (about 1300px at 1920, 1800px at 2560) and the few short columns drift apart | Standard |
| `/settings/import/:batchId` | accounting customer import review | up to 1872px | Fine |  | Standard |
| `/settings/payroll-access` | page | 896px | Fine |  | Standard, split card |
| `/settings/payroll-export` | tab=targets (local state, default; DATEV, Lexware, Sage, Personio, SuccessFactors, Workday) | 896px | Too narrow | The rail takes 296px of 896px, so the form card is only 600px while 400px or more beside it stays empty at 1920 | Standard |
| `/settings/payroll-export` | tab=mappings (local state) | 896px | Too narrow | 7 nowrap columns and the input matrix share 848px, so long category names or labels cause horizontal scroll next to empty space | Standard |
| `/settings/scheduled-exports` | page | up to 1872px | Fine |  | Standard |
| `/settings/report-share-links` | page | 896px | Fine |  | Standard, split card |
| `/settings/notification-channels` | tab=slack (default) | 896px | Jumps | Loading card is full frame, content then shrinks to 896px | Standard, split card |
| `/settings/notification-channels` | tab=teams | 896px | Jumps | Loading card is full frame, content then shrinks to 896px | Standard, split card |
| `/settings/notification-channels` | tab=telegram | 896px | Jumps | Loading card is full frame, content then shrinks to 896px | Standard, split card |
| `/settings/notification-channels` | tab=discord | 896px | Jumps | Loading card is full frame, content then shrinks to 896px | Standard, split card |
| `/settings/calendar` | organization admin (edit form) | 896px | Fine |  | Standard, split card |
| `/settings/calendar` | scoped manager (read only) | 896px | Fine |  | Standard, split card |
| `/settings/clocking` | tab=tracking | 896px | Jumps | The skeleton card fills the frame (~1360px at 1920, ~1870px at 2560), then the loaded card snaps to 896px. | Standard, split card |
| `/settings/clocking` | tab=automatic-clock-out | 896px | Jumps | The skeleton is full frame, the loaded card is 896px. | Standard, split card |
| `/settings/clocking` | tab=reminders | 896px | Jumps | The skeleton is full frame, the loaded card is 896px. | Standard, split card |
| `/settings/clocking` | tab=submissions | 896px | Jumps | The skeleton is full frame, the loaded card is 896px. | Standard, split card |
| `/settings/customers` | page | up to 1872px | Fine |  | Standard |
| `/settings/demo` | page | 896px | Fine |  | Standard, split card |
| `/settings/driving-licence` | tab=policy | 896px | Fine |  | Standard, split card |
| `/settings/driving-licence` | tab=intended-drivers | 896px | Fine |  | Standard, split card |
| `/settings/driving-licence` | tab=verifiers | 896px | Fine |  | Standard, split card |
| `/settings/driving-licence` | tab=retention | 896px | Fine |  | Standard, split card |
| `/settings/driving-licence` | retention_only mode (feature off) | 896px | Fine |  | Standard, split card |
| `/settings/equipment` | page | 896px | Too narrow | 5-column item and type tables share about 850px; serials and identifiers break mid-word and availability wraps while everything right of 896px is empty. | Standard |
| `/settings/kiosks` | page | up to 1872px | Fine |  | Standard |
| `/settings/personnel-files` | tab=access | 896px | Fine |  | Standard, split card |
| `/settings/personnel-files` | tab=reminders | 896px | Fine |  | Standard, split card |
| `/settings/personnel-files` | tab=retention | 896px | Fine |  | Standard, split card |
| `/settings/position-capture` | tab settings (no URL param) | 896px | Fine |  | Standard, split card |
| `/settings/position-capture` | tab assignments (no URL param) | 896px | Fine |  | Standard, split card |
| `/settings/position-stamps` | page | 896px | Fine |  | Standard, message capped |
| `/settings/projects` | tab=projects (organization admin) | up to 1872px | Fine |  | Standard |
| `/settings/projects` | tab=templates (organization admin) | up to 1872px | Fine |  | Standard |
| `/settings/projects` | scoped manager (no tabs) | up to 1872px | Fine |  | Standard |
| `/settings/projects` | task-only project manager | 896px | Jumps | The route fallback is full frame, then this mode renders at 896px. | Standard, split card |
| `/settings/shifts` | tab=templates | up to 1872px | Too wide | Name, time, duration and status are a few characters each but are spread over 1300-1800px, with large gaps between columns. | Standard |
| `/settings/shifts` | tab=coverage | up to 1872px | Too wide | The publish switch sits over 1000px from its label, and each subarea table stretches 3 short values across the whole pane. | Standard |
| `/settings/surcharges` | tab models (no URL param) | up to 1872px | Fine |  | Standard |
| `/settings/surcharges` | tab assignments (no URL param) | up to 1872px | Too wide | The delete icon is over 1000px from the short label it belongs to; the same kind of list on vehicles and position capture is 896px. | Standard, split card |
| `/settings/surcharges` | tab reports (no URL param) | up to 1872px | Fine |  | Standard |
| `/settings/travel-expenses` | tab=review | 896px | Fine |  | Standard, split card |
| `/settings/travel-expenses` | tab=currencies | 896px | Fine |  | Standard, split card |
| `/settings/travel-expenses` | tab=rates | 896px | Too narrow | The mileage table has about 848px for 6 mostly non-wrapping columns and two buttons, so it is likely to scroll sideways beside empty space. | Standard |
| `/settings/travel-expenses` | tab=exceptions | 896px | Fine |  | Standard, split card |
| `/settings/travel-expenses` | tab=access | 896px | Fine |  | Standard, split card |
| `/settings/vehicles` | tab=vehicles | 896px | Fine |  | Standard, split card |
| `/settings/vehicles` | tab=use | 896px | Fine |  | Standard, split card |
| `/settings/vehicles` | tab=assignments | 896px | Fine |  | Standard, split card |
| `/settings/work-categories` | tab categories (no URL param) | up to 1872px | Too wide | Only the name has real text; the factor and usage badges float far apart across 1300-1800px. | Standard |
| `/settings/work-categories` | tab sets (no URL param) | up to 1872px | Fine |  | Standard |
| `/settings/work-categories` | tab assignments (no URL param) | up to 1872px | Too wide | The delete icon is over 1000px from its label; equivalent lists elsewhere are 896px. | Standard, split card |
| `/settings/work-diagnostics` | page | up to 1872px | Fine |  | Standard |
| `/settings/work-policies` | tab=work, policies | up to 1872px | Fine |  | Standard |
| `/settings/work-policies` | tab=work, assignments (?view=assignments) | up to 1872px | Too wide | The remove icon is over 1000px from the name it belongs to. | Standard, split card |
| `/settings/work-policies` | tab=work, presets | up to 1872px | Fine |  | Standard |
| `/settings/work-policies` | tab=work, compliance (?view=compliance) | up to 1872px | Fine |  | Standard |
| `/settings/work-policies` | tab=changes, policies | up to 1872px | Fine |  | Standard |
| `/settings/work-policies` | tab=changes, assignments | up to 1872px | Too wide | Short rows stretch over the whole pane, with the remove icon at the far edge. | Standard, split card |
| `/settings/contracts` | tab=work-policies, sub-tab policies | up to 1872px | Fine |  | Standard |
| `/settings/contracts` | tab=work-policies, sub-tab assignments | up to 1872px | Too wide | The remove icon sits at the far end of rows that reach about 1270px at 1920 and about 1800px at 2560, far from the name it belongs to | Standard |
| `/settings/contracts` | tab=work-policies, sub-tab presets | up to 1872px | Too wide | Fixed 3 columns stretch each small preset card and its full-width buttons to about 610px at 2560; fine at 1920 | Standard |
| `/settings/contracts` | tab=work-policies, sub-tab compliance | up to 1872px | Fine |  | Standard |
| `/settings/organization` | organization not found | 896px | Fine |  | Standard, message capped |

### App

| Route | View | Now | Finding | Problem | Proposed |
| --- | --- | --- | --- | --- | --- |
| `/` | page (default region layout) | up to 1872px | Jumps | Frame is right, but card widths change on load: the skeleton shows 3 columns at 1024-1535px content where the default layout shows 2, and 4 where it shows 3 from 1760px | Wide |
| `/` | custom widget order | up to 1872px | Fine |  | Wide |
| `/absences` | view=calendar | up to 1872px | Fine |  | Standard |
| `/absences` | view=table | up to 1872px | Fine |  | Standard |
| `/absences` | no employee state | up to 1872px | Too wide | Error card and its w-full buttons stretch across the whole frame (about 1616px at 1920) | Standard, message capped |
| `/analytics` | overview | up to 1872px | Fine |  | Wide |
| `/analytics/team-performance` | page | up to 1872px | Fine |  | Wide |
| `/analytics/work-hours` | page | up to 1872px | Fine |  | Wide |
| `/analytics/overtime-burn-down` | page | up to 1872px | Fine |  | Wide |
| `/analytics/vacation-trends` | page | up to 1872px | Fine |  | Wide |
| `/analytics/*` | access restricted state | up to 1872px | Fine |  | Wide, message capped |
| `/approvals/inbox` | page | up to 1872px | Jumps | The skeleton shows a 320px side panel that never loads, so the list widens by about 336px on arrival; the loaded 3-cell rows then stretch across up to about 1870px | Standard |
| `/approvals/inbox` | error state | up to 1872px | Fine |  | Standard |
| `/approvals/inbox` | no employee state | up to 1872px | Too wide | Error card and its w-full buttons stretch across the whole frame | Standard, message capped |
| `/approvals/deputy-decisions/:absenceId` | page | up to 1872px | Too wide | 5 short columns spread over up to about 1870px with large gaps between values | Standard |
| `/approvals/review/:organizationId/:kind/:id` | ready / switch organization / unavailable | 896px | Fine |  | Standard, message capped |
| `/billable-time/hand-off` | page | 896px | Too narrow | Tables and changed-work rows are squeezed into 896px on the left while about 720px stays empty at 1920; it was a settings page and kept the settings measure | Standard |
| `/calendar` | day | Unlimited | Fine |  | Canvas |
| `/calendar` | week | Unlimited | Fine |  | Canvas |
| `/calendar` | month | Unlimited | Fine |  | Canvas |
| `/calendar` | year | Unlimited | Fine |  | Canvas |
| `/calendar` | no employee state | Unlimited | Misaligned | The same error card is centered and shrunk here but stretched full width on /absences, /my-requests, /approvals/inbox and /organization | Canvas |
| `/calendar/:employeeId` | day / week / month / year | Unlimited | Fine |  | Canvas |
| `/compliance` | page | up to 1872px | Too wide | Short sentences sit in very wide bordered boxes; event text runs up to about 1830px per line and the risk badge is a full screen away from its headline | Standard |
| `/driving-licence` | page | up to 1872px | Too wide | Evidence paragraphs, declaration quote and history entries run the full frame, up to about 1820px per line | Standard |
| `/equipment` | tab=assignments | up to 1872px | Fine |  | Standard |
| `/equipment` | tab=items | up to 1872px | Fine |  | Standard |
| `/equipment` | not set up / load error | up to 1872px | Fine |  | Standard |
| `/equipment/assignments/:assignmentId` | page | up to 1872px | Too wide | Main column reaches about 1530px for 3 short facts per row and a history timeline | Standard |
| `/equipment/items/:itemId` | page | up to 1872px | Too wide | Square photos scale with the frame to about 360px each, pushing the facts below the fold on big screens | Standard |
| `/equipment/employees/:employeeId` | page | up to 1872px | Too wide | Two KPI cells, each up to about 930px wide, hold one small number each; the 5-column table is stretched | Standard |
| `/my-documents` | page | up to 1872px | Too wide | Open and download icons sit up to about 1500px away from the document title they belong to | Standard, split card |
| `/my-equipment` | page | up to 1872px | Too wide | Only the item name takes the extra width, so quantity, status and deadline sit about 1100px away from it on a big screen | Standard |
| `/my-requests` | page | up to 1872px | Fine |  | Standard |
| `/my-requests` | no employee state | up to 1872px | Too wide | Error card and its w-full buttons stretch across the whole frame | Standard, message capped |
| `/notifications` | page (all / read-status filters) | up to 1872px | Too wide | Messages run up to about 1700px on one line, and the unread dot and hover actions sit at the far right edge away from the text | Standard, split card |
| `/organization` | view=reporting-lines (default) | Unlimited | Fine |  | Canvas |
| `/organization` | view=teams | Unlimited | Too wide | Grid stops at 3 columns, so above 1920px each card of short names passes 700px; add columns rather than change the frame | Canvas |
| `/organization` | no employee / load error states | Unlimited | Too wide | NoEmployeeError spans the unbounded frame (over 2200px at 2560) while the load error on the same route is 576px | Canvas |
| `/payroll` | tab=overview | up to 1872px | Fine |  | Wide |
| `/payroll` | tab=days | up to 1872px | Fine |  | Wide |
| `/payroll` | tab=absences | up to 1872px | Fine |  | Wide |
| `/payroll` | tab=settlement | up to 1872px | Fine |  | Wide |
| `/payroll` | tab=export | up to 1872px | Fine |  | Wide |
| `/payroll` | tab=closed-months (also standalone for close-month-only roles) | up to 1872px | Fine |  | Wide |
| `/payroll` | failure states (no access / unavailable / only former employees) | Own value | Jumps | Loading shows a full-frame header at the left; the failure state moves header and card into a centered 448px column | Wide, message capped |
| `/payroll/work-balances` | page | up to 1872px | Too wide | Name at the far left and its open link about 1500px away at the far right | Standard, split card |
| `/payroll/work-balances/:employeeId` | page | up to 1872px | Too wide | One figure and a short history stretched to the full frame, buttons far from the figure; the opposite of the narrow /settings/employees/:employeeId | Standard, split card |
| `/personnel-files` | page | up to 1872px | Too wide | Single-column name lists run the whole frame with empty middles | Standard, split card |
| `/personnel-files/:employeeId` | page | up to 1872px | Too wide | One-column stack of cards at up to 1920px; row actions sit far from the document name. Same kind of page as /settings/employees/:employeeId, which is 896px | Standard |
| `/personnel-files/document-requests` | page | up to 1872px | Too wide | Request rows span the frame; actions far from the text | Standard |
| `/personnel-files/due-for-deletion` | page | up to 1872px | Too wide | Sparse single list stretched over the whole frame | Standard, split card |
| `/personnel-files/payslip-batches` | page | up to 1872px | Too wide | Month/year selects and the batch list stretch across the frame; badge about 1500px from the period | Standard, split card |
| `/personnel-files/payslip-batches/:batchId` | page | up to 1872px | Too wide | Matching controls drift away from the file name on large screens | Standard |
| `/personnel-files/sick-leave` | page | up to 1872px | Fine |  | Standard |
| `/reports` | tab=time-and-absences | up to 1872px | Fine |  | Wide |
| `/reports/projects` | tab=portfolio | up to 1872px | Fine |  | Wide |
| `/reports/projects` | tab=customers | up to 1872px | Fine |  | Wide |
| `/reports/projects` | tab=project | up to 1872px | Fine |  | Wide |
| `/reports/vehicles` | tab=vehicles | up to 1872px | Fine |  | Wide |
| `/scheduling` | page | Unlimited | Fine |  | Canvas |
| `/team` | cards view | up to 1872px | Fine |  | Standard |
| `/team` | table view | up to 1872px | Fine |  | Standard |
| `/team/absences` | page | up to 1872px | Fine |  | Standard |
| `/team/driving` | page | up to 1872px | Too wide | Mild: five short columns spread over up to 1920px | Standard |
| `/team/driving-licence` | tab=checks | up to 1872px | Fine |  | Standard |
| `/team/driving-licence` | tab=planning | up to 1872px | Too wide | A single select stretches over the whole frame. Bound the select/card, not the tab frame, so the tabs do not jump | Standard, split card |
| `/team/driving-licence/:employee` | page | up to 1872px | Too wide | Status table and history text run across the full width | Standard |
| `/team/period-submissions` | page | up to 1872px | Too wide | Mild: 4-column table with large gaps between columns | Standard |
| `/team/presence` | page | 896px | Jumps | The shared team loading state is full width, then the page narrows to 896px | Standard, split card |
| `/team/presence/:locationId` | page | up to 1872px | Too wide | 3 columns over up to 1920px, and the page doubles in width when opened from the 896px location list | Standard, split card |
| `/time-tracking` | page | up to 1872px | Fine |  | Wide |
| `/today` | page | up to 1872px | Jumps | The loading state shows the sections in a different order and with different column widths than the loaded page | Wide |
| `/travel-expenses` | page | up to 1872px | Too wide | Three very wide create buttons and long single-line list rows; opening a report then drops to 896px at the left | Standard |
| `/travel-expenses/:claimId` | page | 896px | Fine |  | Standard, split card |
| `/travel-expenses/finance` | page (also ?coverage=uncovered) | up to 1872px | Too wide | Amounts and status sit at the far edge, away from the name | Standard |
| `/travel-expenses/reports/:reportId` | editable draft (standalone or trip) | 896px | Fine |  | Standard, split card |
| `/travel-expenses/reports/:reportId` | submitted report (owner, reviewer or finance; also a submission cycle) | 896px | Too narrow | Mild: finance scrolls past every expense to reach settlement while everything right of 896px is empty; the finance queue it opens from is full frame. Widening needs a side column, not just a larger maximum | Standard |
| `/works-council` | page | up to 1872px | Too wide | Change log and schedule lists are short text lines at up to 1920px; right two thirds empty | Standard |
| `/travel-expenses` | no employee state | up to 1872px | Too wide | Error card and its w-full buttons stretch across the whole frame | Standard, message capped |
| `/today` | no employee / no organization state | up to 1872px | Too wide | Error card and its w-full buttons stretch across the whole frame | Wide, message capped |
| `/team` | no employee state | up to 1872px | Too wide | Error card and its w-full buttons stretch across the whole frame | Standard, message capped |
| `/reports/vehicles` | no employee state | up to 1872px | Too wide | Full-frame error card, while the same card on /reports and /reports/projects is centered and shrunk | Wide, message capped |
| `/reports` | no employee state | up to 1872px | Misaligned | Card is centered under a left-aligned title; the sibling /reports/vehicles shows the same card at full frame | Wide, message capped |
| `/reports/projects` | no employee / access denied states | up to 1872px | Misaligned | Centered message under a left-aligned title, with extra p-6; differs from the full-frame card on /reports/vehicles | Wide, message capped |
| `/team/absences` | no employee state | Own value | Misaligned | The title moves from the left frame edge in the skeleton to the page center; sibling /team keeps the frame | Standard, message capped |
| `/time-tracking` | no employee state | Own value | Misaligned | Framed skeleton is replaced by a centered card without a title; /absences and /my-requests keep title and frame | Wide, message capped |
| `/calendar/:employeeId` | no employee / employee not visible state | Unlimited | Misaligned | Centered and shrunk card, unlike the full-width one on /absences, /my-requests and /organization | Canvas |
| `/travel-expenses/:claimId, /travel-expenses/reports/:reportId` | no employee state | 896px | Fine |  | Standard, message capped |
| `/payroll` | closed months could not be loaded (close-month-only roles) | up to 1872px | Fine |  | Wide, message capped |
| `/works-council` | disabled state | up to 1872px | Fine |  | Standard, message capped |

### Outside the app navigation

| Route | View | Now | Finding | Problem | Proposed |
| --- | --- | --- | --- | --- | --- |
| `/` | no organization state | Own value | Fine |  | Keeps its own layout |
| `/billing/suspended` | page | Own value | Fine |  | Keeps its own layout |
| `/platform-admin/* (overview, analytics, users, organizations, billing, settings, system-email-templates, diagnostics)` | page | Own value | Fine |  | Keeps its own layout |
| `/platform-admin/worker-queue` | page | Own value | Misaligned | Second padding inside the already padded admin main: this page is inset 24px on every side against all sibling admin pages and the header | Keeps its own layout |
| `/sign-in, /sign-up, /join, /join/:code, /accept-invitation/:invitationId, /forgot-password, /reset-password, /verify-email, /verify-email-pending` | page | Own value | Jumps | Loading card is 384px, the loaded card 448px: the card grows by 64px on arrival | Keeps its own layout |
| `/verify-2fa` | page | Own value | Jumps | Own fallback matches, but the layout fallback shown first is 384px, then 448px | Keeps its own layout |
| `/setup` | page | Own value | Fine |  | Keeps its own layout |
| `/share/:token` | shared report | Own value | Fine |  | Keeps its own layout |
| `/share/:token` | link unavailable | Own value | Fine |  | Keeps its own layout |
| `/init` | page | Own value | Fine |  | Keeps its own layout |
| `/kiosk` | paired: home | Own value | Misaligned | Minor: the notices bar is 1152px centered inside the 1280px column, so its edges do not meet the header or panels | Keeps its own layout |
| `/kiosk` | steps: pairing, PIN, employee panel, attribution, vehicle, camera, fob, confirmation, errors | Own value | Fine |  | Keeps its own layout |
| `/legal/agb, /legal/imprint, /legal/privacy, /legal/terms, /legal/trust-center` | page | Own value | Fine |  | Keeps its own layout |
| `/licenses` | page | Own value | Fine |  | Keeps its own layout |
| `/mfa` | page | Own value | Fine |  | Keeps its own layout |
| `/onboarding/profile, /onboarding/wellness, /onboarding/notifications, /onboarding/vacation-policy, /onboarding/complete` | page | Own value | Jumps | 1024px skeleton shrinks to a 672px card; the card also changes width between wizard steps (768 / 896 / 672) | Keeps its own layout |
| `/onboarding/organization, /onboarding/work-templates` | page | Own value | Jumps | 1024px skeleton to 896px card, and wider than the neighbouring 672px steps; the 768px stepper lines up with neither | Keeps its own layout |
| `/onboarding/welcome` | page | Own value | Jumps | 1024px skeleton to 768px; the next step (672 or 896px) changes width again | Keeps its own layout |
