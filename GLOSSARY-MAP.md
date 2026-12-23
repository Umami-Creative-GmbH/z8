# Context Map

## Contexts

- [Delivery](./.github/GLOSSARY.md): verifies proposed offdot.time changes, provides desktop installers for review, and prepares releases for publication

- [Absences](./apps/webapp/src/lib/absences/CONTEXT.md): counts the working days employees take off, draws vacation from their allowance, and records who covers for them while they are away
- [Approvals](./apps/webapp/src/lib/approvals/CONTEXT.md): decides approval requests and delivers their cards while each approval kind moves from legacy requests to canonical workflows
- [Billable Time](./apps/webapp/src/lib/billable-time/CONTEXT.md): prices customer-chargeable work, reports its revenue and margin, and hands it to accounting tools as invoice drafts
- [Payroll Exports](./apps/webapp/src/lib/payroll-export/GLOSSARY.md): prepares payroll data for a target and compares a period with what was previously exported
- [Organization](./apps/webapp/src/lib/organization/CONTEXT.md): holds an organization's master data about its employees, customers and vehicles, and the custom fields it defines on employees, projects and customers
- [Time Tracking](./apps/webapp/src/lib/time-tracking/CONTEXT.md): starts, ends and records employees' working time, and coordinates every writer of it
- [Travel Expenses](./apps/webapp/src/lib/travel-expenses/CONTEXT.md): collects employees' expense reports for trips and single expenses, and reimburses them
- [Projects](./apps/webapp/src/lib/projects/CONTEXT.md): keeps the organization's projects, the tasks inside them and the project templates new projects start from
- [Public API](./apps/webapp/src/lib/public-api/CONTEXT.md): lets an organization's own systems read its data with an API key, limited to the key's scopes
- [Personnel File](./apps/webapp/src/lib/personnel-file/CONTEXT.md): keeps each employee's documents and controls which of them the employee sees
- [Scheduling](./apps/webapp/src/lib/scheduling/CONTEXT.md): plans shifts ahead of time and helps planners staff open shifts
- [Statutory Compliance](./apps/webapp/src/lib/statutory/CONTEXT.md): monitors German statutory employment limits against recorded work and planned shifts, and keeps reasoned acknowledgements of the findings
- [Scheduled Exports](./apps/webapp/src/lib/scheduled-exports/CONTEXT.md): runs payroll exports, data exports and audit reports on a schedule and delivers each file only to approved recipients
- [Notifications](./apps/webapp/src/lib/notifications/CONTEXT.md): tells people that something happened, in the app and over every outbound channel, in their recipient language

## Relationships

- **Time Tracking → Approvals**: time corrections, work-period submissions and period submissions are approval kinds; Approvals decides them and Time Tracking applies the outcome to work records
- **Clock compliance is Time Tracking's**: the ArbZG checks made while clocking and the compliance exceptions employees request before working past a limit (`apps/webapp/src/lib/compliance/`) belong to Time Tracking; Approvals decides the exceptions in the Approval inbox, and Statutory Compliance's monitors stay advisory and never block clocking
- **Admission ≠ lifecycle mode**: a Time Tracking organization's admission (`legacy`/`append`) and an Approvals kind's lifecycle mode are independent rollouts
- **Approvals → Time Tracking**: approval decisions, corrections and cancellations that change work records run inside a Time Tracking **work transaction**, taking their approval write gate at the rank the acquisition protocol reserves for it
- **Travel Expenses → Approvals**: a submitted expense report is an approval kind; Approvals decides it and Travel Expenses reimburses what was approved
- **Time Tracking → Billable Time**: whether completed work is billable is part of its attribution, recorded and amended by Time Tracking like its project; Billable Time prices and reports it
- **"Billing" ≠ Billable Time**: Time Tracking's billing entitlement is the organization's offdot.time subscription; Billable Time is about the organization charging its own customers
- **Projects → Billable Time**: a project's customer and billable default decide whether its work can be billable work; Billable Time sets rates on projects but Projects owns the project
- **Organization → Billable Time**: customers belong to Organization; Billable Time adds their rates, tax treatment and contact link
- **Time Tracking → Projects**: work is booked to a project, and optionally to one of its tasks; project eligibility is part of Time Tracking's organization configuration
- **Travel Expenses → Projects**: an expense's project attribution names the project it is charged to
- **Organization → Projects**: an organization defines project custom fields in Organization; a project holds custom field values for them, and Projects owns the project itself
- **Employee lifecycle → Time Tracking**: a departure closes live work inside a Time Tracking **work transaction**
- **Employee lifecycle → Personnel File**: a departure revokes the personnel file officer grant the employee holds and starts the **retention** clock of their documents; a rehire stops it
- **Organization → Personnel File**: a payslip batch matches files to employees by their personnel number, which Organization owns
- **Absences → Personnel File**: a sick-leave absence can have sick notes, which are employee documents in the personnel file; the absence knows only that they exist, and personnel file access decides who sees them
- **Public API → Time Tracking**: the Public API reads work records and never writes them in v1
- **Organization → Approvals**: a personal details change request is an approval kind decided by org admins and the people whose payroll access covers the employee, never by managing them; Organization applies what was approved to the personal details
- **Absences → Approvals**: an absence request is an approval kind; Approvals decides it, and while an approver is away the deputy named on their absence may decide their approvals as a **deputy decision**
- **Work policy → Absences**: the schedule of an employee's work policy decides which of their days are working days; Absences reads it to count absence days and never changes it
- **Personal data export ≠ data export**: an Organization personal data export holds one employee's data in one organization; a data export, scheduled or not, holds the whole organization's data for its admins
- **Personnel File → Organization**: a personal data export includes the employee's shared documents; HR-only documents are withheld data, included only in an admin export
- **Scheduled Exports → Payroll Exports**: a scheduled payroll export to a payroll connector fails when its delivery has failed records, and one to a withdrawn connector is paused
- **Download link ≠ report share link**: a Scheduled Exports download link hands one run's file to an approved external recipient; a Projects report share link shows a frozen report snapshot to whoever holds the URL
- **Organization → Time Tracking**: an employee records the organization vehicle or their own vehicle they drove during a work period; Organization owns the vehicles
- **Vehicle reservations (confirmed design, #2283)** — Organization holds a vehicle and employee while Approvals reviews the request. Time Tracking can offer a confirmed reservation at clock-in. The employee chooses what to record.
- **Time Tracking → Travel Expenses**: distance driven in an own vehicle can pre-fill a mileage item; only the mileage item is reimbursed, after its own submission and approval
- **Every context → Notifications**: a context decides who must hear about one of its events and supplies the text as translation keys with English defaults; Notifications picks the recipient language and delivers over each channel
- **Scheduled Exports → Notifications**: an approved external recipient has no offdot.time user, so their emails use the organization's default language
- **Personnel File → Scheduling**: a skill certificate names the employee skill it proves; Scheduling knows only that one is on file, and personnel file access decides who opens it; accepting a document request that renews a skill certificate links its replacement to the same employee skill
- **Organization → Approvals, Payroll Exports**: a go-live check reads each go-live group member's effective work policy, asks Approvals for an approval route preview of who would decide their requests, and reuses payroll readiness's setup checks; going live never writes work records, requests or deliveries
- **Scheduling → Time Tracking**: a shift is planned work and a work period is recorded work; a staffing suggestion reads a candidate's work periods to judge compliance and never writes them
- **Statutory Compliance → Scheduling**: statutory monitors add wage-free findings to schedule compliance and staffing suggestions; a restricted audience never sees EUR amounts or wages
