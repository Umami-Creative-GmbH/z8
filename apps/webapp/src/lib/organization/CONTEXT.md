# Organization

An organization's legal identity and its master data about employees, customers and vehicles, and the custom fields it defines for itself on employees, projects and customers. It also hands an employee their personal data on request. Projects themselves belong to the Projects context.

## Language

### Organization identity

**Organization profile**:
The legal identity and registered address of the single legal entity an organization represents. Its details can be used wherever that organization must be identified, including its AVV.
_Avoid_: billing profile, office location

**Organization display name**:
The name people see for their organization in Z8. It can differ from the legal company name.
_Avoid_: legal company name

**Legal company name**:
The full name of the legal entity an organization represents, used to identify it in documents such as its AVV.
_Avoid_: organization display name, trading name

**Registered address**:
The address of the legal entity an organization represents. It is separate from the locations where its employees work.
_Avoid_: office location, billing address

### Employees

**Personnel number**:
The organization's own identifier for an employee, used by payroll exports and to match payslips. An employee may have none. No two employees of an organization share one, current or former: a former employee keeps theirs and it is never given to anyone else. Numbers that differ only in surrounding spaces or in upper and lower case are the same number; leading zeros count.
Once SCIM supplies this field, the identity provider owns it for that employee in that organization. Local admins can read it but cannot change or clear it. A SCIM clear keeps IdP ownership; an invitation or a reactivation does not take ownership away.
_Avoid_: employee ID, payroll ID

**Former employee**:
An employee who has left the organization, either because their departure took effect or because they were deactivated. They left at the cutoff of their departure or at the moment they were deactivated. Their past work, absences, decisions and documents stay theirs, and views of the past keep showing them, marked as former since that moment. They are no longer on the current roster.
_Avoid_: inactive user, disabled user, deleted user, ex-member

**Deactivation**:
Ending someone's employment at once, without scheduling a departure. It has the same consequences as a departure taking effect at that moment. An admin deactivating the employee, removing them from the organization, and their identity provider deprovisioning them are all deactivations. **Reactivation** undoes a deactivation but brings back nothing that ended. Every way back after a deactivation is a reactivation, including rejoining the organization and the identity provider enabling the person again.
_Avoid_: disabling, suspension, archiving an employee

**Employment ending**:
What ends of everything an employee holds when their employment ends, whatever the cause (a departure taking effect or a deactivation): their equipment responsibility, driving authorizations, officer and verifier grants, open document requests, open personal details change requests, emergency contacts and private phone number, kiosk badges and fobs, report share links and deputy duties. Each area ends its own part, in a fixed order, and records what it ended, which the reactivation checklist lists for granting again. Ending twice ends nothing more.
_Avoid_: access ends, offboarding cleanup, revoking access

**Follow-up deactivation**:
The deactivation that completes a member removal or an identity provider deprovisioning. The removal itself only switches the person off and records the deactivation as pending at that moment; the follow-up then applies it, ending their employment from that moment, shortly afterwards and without anyone confirming it. A person who is back before it runs (re-added, or enabled again by the identity provider) keeps everything, and the pending deactivation is withdrawn.
_Avoid_: removal cleanup, deprovisioning job

**Current roster**:
The organization's employees who are not former employees. Everything that answers "who works here now" shows only the current roster: teams, presence, planning, the people offered for picking, and who gets notified.
_Avoid_: active users, active members, all employees

**Joining**:
A user coming onto an organization's current roster through an approved membership, whatever the way in: an invitation, an invite code, the approval of a pending membership, signing in through the organization's identity provider, or creating the organization. Joining again after a deactivation is a reactivation. A former employee whose departure took effect does not join by regaining a membership; only a rehire brings them back. Joining twice changes nothing more.
_Avoid_: onboarding, provisioning, admission, enrollment

**Birthday**:
An employee's date of birth as one organization records it, if any; an employee of several organizations has a separate one in each. Only the employee and org admins see the full date; the rest of the current roster sees its day and month. It is only ever an employee's: a child's is a **child's date of birth**.
_Avoid_: date of birth, DOB, birth date

### Organization access

**Owner**:
An org admin who may also make the changes reserved to owners, such as the organization's details, member roles and webhooks.
_Avoid_: account owner, super admin

**Org admin**:
A user who may change all of an organization's settings except those reserved to owners. They hold an approved owner or admin membership and are not a former employee of that organization. They need not be an employee there at all.
_Avoid_: admin (on its own), administrator, settings admin

**Scoped manager**:
An employee on the current roster who is not an org admin but may change settings for the people they manage: employees, the teams they lead, and the policies, projects and locations assigned to those people.
_Avoid_: manager tier, team manager

**Workforce admin**:
An employee whose employee role is admin, without being an org admin. They are a scoped manager over the whole organization.
_Avoid_: admin (on its own), org admin

**Org member**:
A user with an approved membership in an organization who is not a former employee of it. An org member may manage their own settings there, such as notification preferences or their own personal data export.
_Avoid_: member (when it could mean a pending membership), user

**Settings access**:
The highest of org member, scoped manager, org admin and owner that a user is in one organization, or none. Each setting asks for one of them, and a higher one also qualifies. A former employee has none, whatever their membership.
_Avoid_: access tier, settings role, permission level

A user's own account, such as their password, picture and name, belongs to no organization, and settings access does not govern it.

### Teams

**Team**:
A group of employees within an organization. Teams are the only grouping of employees; there are no separate departments.
_Avoid_: department, group, unit

**Team membership**:
An employee belonging to a team. An employee can be a member of several teams.
_Avoid_: team assignment

**Primary team**:
The one team membership that counts when a rule needs a single team for an employee, such as a policy assignment. An employee's primary team is always one of their team memberships.
_Avoid_: compatibility team, legacy team, home team

**Team placement**:
An employee's team memberships together with which of them is their primary team.
_Avoid_: team assignment

**Move**:
Changing an employee's primary team to another team, or to none. The membership in the old primary team ends; other memberships stay. Moving to no team makes the next remaining membership the primary team, if any.
_Avoid_: transfer, reassignment

**Team lead**:
The one employee responsible for a team. A team may have none, and the team lead need not be a member of the team.
_Avoid_: primary manager, team manager, team owner

**Reporting line**:
An employee reporting to a manager. An employee can have several managers, one of them marked primary.
_Avoid_: hierarchy edge, supervisor link

### Custom fields

**Custom field**:
A piece of data an organization defines for itself on employees, projects or customers, with a name, a type and whether it is required.
_Avoid_: custom attribute, metadata, extra field, property

**Custom field value**:
What one employee, project or customer holds for a custom field.
_Avoid_: field data, attribute value

**Tracked custom field**:
A custom field whose values each carry the date they are valid from, so the value as of any date can be read back.
_Avoid_: versioned field, historised field, temporal field

**Field visibility**:
The lowest base role (admin, manager or employee) that may see a custom field's values. A custom role sees what its base role sees.
_Avoid_: field permission, field access

**Field edit level**:
The lowest base role that may change a custom field's values. Employees never edit values, not even their own.
_Avoid_: field write permission

**Archived custom field**:
A custom field taken out of use. It no longer appears in forms or new exports, but its values are kept. Select options are archived the same way.
_Avoid_: deleted field, disabled field

**Missing required value**:
A required custom field with no value as of today on an employee, project or customer. Records created by SCIM, imports or demo data can have one; the forms refuse to save a record that still has one.
_Avoid_: incomplete record, invalid record

### Employment

**Employment terms**:
What the organization has agreed with an employee from a given date: employee-owned legal, pay, and statutory fields (`contract_type` fixed/hourly, hourly wage, `employment_profile`, `arbzg_scope`, and § 12 TzBfG on-call terms) plus optional personal divergences from the effective organization or primary-team default contract (work policy, weekly hours, schedule mode and custom working days, work model, presence override, balance mode, and schedule source). Only confirmed terms apply; draft and pending terms are proposals.
_Avoid_: contract record, employment record, employment history row

**Hourly wage**:
What an employee on an hourly contract is paid per hour worked. It is part of their employee-owned confirmed employment terms (never live-inherited from organization or team defaults), so the wage in force on a day is the one in the confirmed terms for that day. Changing it means confirming new terms.
_Avoid_: hourly rate, rate, salary, pay rate

**Contract default**:
A date-effective operational baseline for the whole organization or for a single primary team, backed by a default-eligible contract template version (`schedule_source` in `policy` or `published_shifts`; `on_call` is forbidden in defaults). Employees inherit these operational rules automatically on each calendar day and store only personal divergences.

**Work policy version**:
An immutable, effective-dated snapshot (`work_policy_version`) of a work policy's schedule, working-time regulation (with any § 12 ArbZG collective arrangement, see Statutory Compliance), on-site presence rules, and their enablement flags (`schedule_enabled`, `regulation_enabled`, `presence_enabled`). Every contract reader resolves through the unified read-only contract resolver (`src/lib/contracts/`) so historical absence counts, work balance, presence compliance, payroll, staffing, and exports never drift when policies change.

**Trust-based balance**:
A contract balance mode (`trust_based`) under which working days contribute exact `0` delta to work balance (preserving prior accrued balance across mode switches) while retaining full BAG/ArbZG compliance checks and schedule-based absence day counting.

### Personal details

**Personal details**:
An employee's bank account, health insurance, home address and children as one organization records them; an employee of several organizations has separate ones in each. The bank account, health insurance and home address are each valid from a date, so the ones in force on any day can be read back, and each can be changed or ended from a date, but only those who may decide a personal details change request can end one. Children are recorded as they are now, one by one. Whoever changes any of them, the employee is told.
_Avoid_: master data, Stammdaten, profile, employee info, personal data (that is what a personal data export holds)

**Bank account**:
The account an employee is paid to: its account holder, IBAN and, optionally, BIC. Only accounts in the SEPA area are accepted. An employee has one bank account at a time; external contractors have one too.
_Avoid_: bank details, Bankverbindung, payment details

**Health insurance**:
Whether an employee is insured statutorily or privately, and with which insurer. A statutory insurer is picked from the list of statutory health insurers, or named when it is missing from that list; a private insurer is named. An insurer stays recorded as it was when picked, even after it merges or leaves the list, and one that has left can no longer be picked. External contractors have none; an employee who becomes one keeps their past health insurance, shown again if they become an employee once more.
_Avoid_: Krankenkasse (that is a statutory insurer), insurer (that is only who insures)

**Home address**:
The postal address an employee lives at: street and house number, an optional additional line, postal code, city and country. Addresses outside Germany are accepted. An employee has one home address at a time, and a move changes all of it together from one date. Only the employee and those who may decide a personal details change request see it.
_Avoid_: postal address, private address, residence, Anschrift, Wohnadresse

**Child**:
A child of an employee, recorded so that absences for a sick child and other family-related matters can be handled: a first name and a child's date of birth, and optionally a gender. Each child is recorded on its own, so correcting one never touches another, and stays recorded whatever its age until it is removed, with a reason such as having been recorded by mistake. Only the employee and those who may decide a personal details change request see an employee's children. External contractors have none; an employee who becomes one keeps their recorded children, shown again if they become an employee once more.
_Avoid_: dependant, family member, Kind, children list

**Emergency contact**:
A person to call if something happens to an employee at work: their name, how they relate to the employee and a phone number; an employee may have up to two. It is not part of personal details: the employee changes it directly, without a request, and org admins may too. The employee, their managers, the team leads of their teams and org admins see it; payroll access alone does not. It is deleted when the employee's employment ends, and a reactivation does not bring it back.
_Avoid_: next of kin, ICE contact, Notfallkontakt

**Private phone number**:
A phone number an employee chooses to give their organization for reaching them outside work channels. Like an emergency contact, it is not part of personal details: the employee changes it directly, and the same people see it.
_Avoid_: mobile number, personal phone, contact details

**Child's date of birth**:
The day a child was born, as the employee's organization records it. Unlike an employee's birthday, it is never shown to the current roster.
_Avoid_: birthday (that is an employee's), child birthday

**Personal details change request**:
An employee's request to change their own bank account, health insurance or home address from today or a later date, or to add, correct or remove one of their children. It changes nothing until an org admin, or someone whose payroll access covers the employee, approves it as asked or rejects it with a reason; no one decides their own, and managing the employee gives no right to decide it. Those who may decide requests change their own details only by request too; when no one else may decide it, their request is approved at once. An employee has at most one open request for each of their bank account, health insurance and home address and for each recorded child, but may have several open requests to add a child, and may withdraw any of them while it is open. Changing the details from an earlier date is left to those who may decide requests, who change them directly. External contractors cannot request a health insurance change or any change to children; such a request of an employee who has since become one cannot be approved, only rejected or withdrawn.
_Avoid_: change request (on its own; absences have their own), profile update, self-service edit

### Personal data

**Personal data export**:
A file holding one employee's personal data kept by one organization, in a form they can read and reuse elsewhere. The employee requests it for themselves, or an org admin requests it on their behalf. An employee of several organizations gets a separate one from each.
_Avoid_: GDPR export, DSAR, self-export, data export (that is the organization-wide export)

**Employee export**:
A personal data export the employee requests for themselves. It leaves out withheld data.
_Avoid_: self-service export, own export

**Admin export**:
A personal data export an org admin requests on an employee's behalf, including withheld data. It is the complete answer to a request for access and the only route for a former employee.
_Avoid_: full export, HR export

**Withheld data**:
The fixed list of personal data an employee export leaves out: HR-only documents, custom field values above employee visibility, billable and cost rates, internal notes on travel expenses, and departure tasks and reviews.
_Avoid_: hidden data, private data, restricted data

### Vehicles

**Organization vehicle**:
A vehicle the organization provides for its employees to drive for work, named and identified by its licence plate. An archived vehicle can no longer be picked but stays on the work it was recorded on.
_Avoid_: fleet car, company car, pool car

**Assigned driver**:
An employee, or every member of a team, for whom an organization vehicle is the one usually driven, so it is suggested first. Anyone may still pick any active vehicle.
_Avoid_: vehicle owner, vehicle holder

### Vehicle reservations (confirmed design, #2283)

**Bookable vehicle**:
An active organization vehicle an admin has made available for reservations. An active employee has access through a direct grant or membership in any team granted access to that vehicle, independently of assigned drivers.

**Vehicle reservation**:
An employee's confirmed claim on one bookable vehicle from pickup up to, but excluding, return in the organization's timezone. It grants no driving authorization and says nothing about which vehicle the employee actually drove.
_Avoid_: vehicle assignment, vehicle use

**Vehicle reservation request**:
An employee's request to reserve a vehicle for themselves. It requires approval by default, unless an organization admin has enabled automatic confirmation for available slots.

**Reservation hold**:
A pending request's exclusive claim on both the vehicle and the employee for the requested interval. Approval converts the hold into a reservation, while rejection, withdrawal or reaching pickup without approval releases it.

**Vehicle booking conflict**:
A reservation attempt refused before pickup because the vehicle already has an overlapping hold or reservation. An overlap involving only the employee does not count towards the organization's vehicle booking conflicts.

### Driving licence control (confirmed design)

The following terms describe the confirmed extension; see the
[driving licence management reference](../../../../../docs/refs/driving-licence-management.md)
for its agreed rules and implementation status.

**Driving entitlement**:
The employee's legal entitlement to drive a particular class of vehicle, subject to applicable restrictions and prohibitions.
_Avoid_: driving authorization, assigned driver

**Driving licence**:
The official document presented as evidence of an employee's driving entitlement. Its validity and the validity of individual licence classes are separate.
_Avoid_: driving authorization, driving entitlement

**Driving licence control**:
An optional organization feature that arranges, records and repeats driving licence checks. While it is off, nobody sees it and no reminders go out, but its records, grants and deadlines remain.
_Avoid_: driving licence verification, licence module

**Intended driver**:
An employee the organization requires to hold a checked driving licence because they may drive for work, whether in an organization vehicle, a rented one or their own. It does not depend on which vehicles the organization has. The organization decides this for everyone, for teams or for single employees, and can exclude someone from a broader decision.
_Avoid_: enrolled employee, participant, assigned driver, vehicle user

**Declared classes**:
An intended driver's own statement of the licence classes they hold, with the expiry dates printed on their licence. It grants no driving authorization: it tells planners who can drive what and prepares the verifier's check, which replaces it for every class it inspects. It goes away when the employee is no longer an intended driver or leaves.
_Avoid_: self-certified licence, self-declared authorization

**Driving licence check**:
An authorized verifier's recorded personal inspection of an employee's original driving licence for explicitly identified classes. It establishes what was checked at that time.
_Avoid_: licence upload, licence photo, self-certification

**Driving licence verifier**:
A person the organization has explicitly authorized to perform checks for all employees or selected employees and teams. A verifier never verifies their own licence.
_Avoid_: assigned driver, personnel file officer, manager (as an implied verifier)

**Driving licence check record**:
The evidence of one check, including the employee, verifier, time, outcome, inspected classes, relevant document dates and the employee's declaration. A correction supplements the record.
_Avoid_: licence copy, skill certificate, generic audit log

**Driving licence check interval**:
The common interval an organization sets between routine checks. Each checked class has its own last successful check as the starting point.
_Avoid_: statutory six-month interval, employee-specific default interval

**Driving authorization**:
The organization's permission for an employee to drive within explicitly checked licence classes and applicable restrictions. It is separate from legal driving entitlement and recorded vehicle use.
_Avoid_: driving licence, assigned driver, permission to drive every organization vehicle

**Suspended driving authorization**:
A driving authorization put out of effect because a relevant condition is no longer met or cannot be confirmed. It requires a new check and explicit reinstatement.
_Avoid_: revoked driving entitlement, expired employment, automatic reinstatement

**Driving licence verifier scope**:
The employees a verifier is authorized to check and whose check records they may access. It covers the whole organization or selected employees and teams.
_Avoid_: line-management scope, payroll access, personnel file access

**Driving licence check retention**:
The organization's justified period for keeping a check record once it no longer supports an active driving authorization. A documented hold for a specific legal case postpones deletion.
_Avoid_: permanent archive, statutory three-year retention

### Equipment (confirmed design)

These terms describe the confirmed equipment design; see the
[equipment tracking reference](../../../../../docs/refs/equipment-return-tracking.md)
for the agreed rules and implementation status.

**Equipment tracking**:
An optional organization feature that records equipment issued to employees and its return. While it is off, nobody sees it, no equipment can be recorded and no reminders go out, but its records, outstanding returns and record retention remain.
_Avoid_: asset management, inventory, equipment module

**Equipment assignment**:
A record of equipment issued to one employee, including its condition and whether it must be returned.
_Avoid_: equipment issue (can mean a fault), asset ownership

**Individually identified equipment item**:
A particular physical item distinguished from other items of the same kind, such as a laptop with an equipment identifier.
_Avoid_: equipment type, quantity assignment

**Quantity assignment**:
Equipment issued as a count of interchangeable items, such as three shirts of the same size, which may be returned in parts.
_Avoid_: individually identified equipment item, stock balance

**Equipment officer**:
A person the organization explicitly authorizes to manage employee equipment assignments. Being an employee's manager does not itself make someone an equipment officer.
_Avoid_: manager (as an implied equipment officer), equipment owner

**Return requirement**:
The statement on an equipment assignment of whether the issued equipment must be returned or the employee may keep it.
_Avoid_: return deadline, outstanding return

**Equipment return**:
An authorized receiver's record that a quantity of assigned equipment was physically received, with its condition.
_Avoid_: return waiver, lost equipment, access revocation

**Outstanding return**:
The required quantity on an equipment assignment that has neither been physically returned nor closed as lost or return waived. It can remain outstanding after the employee leaves or is rehired.
_Avoid_: active assignment, overdue return (an outstanding return may not yet be due)

**Return deadline**:
The calendar date in the organization's timezone by which assigned equipment must be returned.
_Avoid_: actual return date, departure cutoff

**Return waiver**:
An owner's or admin's recorded decision, with a reason, to close a required return without receiving the equipment.
_Avoid_: equipment return, loss, deletion

**Lost equipment**:
Assigned equipment whose return obligation an owner or admin has closed as lost, with a reason. It has not been physically returned.
_Avoid_: equipment return, return waiver

**Equipment officer scope**:
The employees whose equipment an officer is authorized to manage, covering the whole organization or selected teams and employees.
_Avoid_: manager's team, personnel file access

**Equipment type**:
An organization's reusable description of a kind of equipment, defining whether items are tracked individually or by quantity and whether return is normally required.
_Avoid_: equipment item, stock category

**Equipment identifier**:
The organization's unique identifier for one individually tracked physical item, entered manually or generated by Z8 and kept reserved even after archival or retirement, separate from its optional manufacturer serial number.
_Avoid_: serial number, assignment identifier

**Equipment identifier sequence**:
A sequential counter per prefix that Z8 uses to generate unique equipment identifiers, using an equipment type's custom prefix or the organization's default prefix.
_Avoid_: serial number generator, asset numbering

**Usable-until date**:
An optional calendar date in the organization's timezone marking the last day an individually identified equipment item may still be issued. Once that day has passed, the item cannot be issued — worked out live rather than recorded as a readiness status, and without introducing stock lots on quantity types.
_Avoid_: expiry status, best-before, lifespan, end of life

**Default equipment lifespan**:
An optional duration on an individually tracked equipment type used only to prefill the usable-until date when registering a new item. Changing or clearing it never alters existing items.
_Avoid_: item expiry rule, warranty period, shelf life policy

**Equipment photo**:
An optional picture that helps people recognize an individually identified equipment item or an equipment type. It shows the equipment itself, never its condition at a handover, and is not part of any employee's equipment history.
_Avoid_: condition photo, handover evidence, attachment

**Equipment accessory**:
A part that belongs with an individually identified equipment item, such as a console's controllers or a phone's charger, counted by name and quantity rather than registered as its own item. What was actually handed over is fixed on the assignment, and an accessory not brought back stays owed until it is received or closed as lost or return waived. An accessory is received or recovered with its item or after it, never while the item is still an outstanding return; it can be closed at any time.
_Avoid_: add-on, bundle, sub-item, separate equipment item

**Equipment handout**:
One physical exchange in which one employee receives one or more pieces of equipment on one date. Each piece still becomes its own equipment assignment, and the handout can be printed as a receipt document for the employee to sign.
_Avoid_: cart, batch, equipment issue (can mean a fault)

**Equipment label**:
A printed tag stuck to an individually identified equipment item, showing its equipment identifier and a QR code that opens the item in Z8 for people authorized to see it. It never names the holder and stays valid for the item's whole life.
_Avoid_: asset tag, barcode, badge (that is a kiosk credential)

**Equipment recovery**:
A record of physically receiving equipment previously closed as lost or return waived, with its received condition. It supplements rather than erases the original decision.
_Avoid_: loss reversal, return waiver, new assignment

**Return settlement**:
How an equipment assignment's issued quantity is accounted for: physically returned, closed as lost or return waived, recovered, or still an outstanding return. Each unit counts once, so a recovery never lowers the outstanding return a second time.
_Avoid_: return balance, stock balance, settlement (alone)

**Equipment correction**:
A reasoned amendment to an equipment record that preserves what was recorded before and identifies the correcting person.
_Avoid_: deletion, overwrite

**Equipment issued to keep**:
Equipment an employee is permitted to retain without a return obligation. Its issuance remains part of the employee's equipment history while that record is retained.
_Avoid_: outstanding return, returned equipment, lost equipment

**Equipment transfer**:
Moving equipment from one employee to another through an authorized receipt and a new issuance, preserving both handovers.
_Avoid_: changing the holder, employee-to-employee handover

**Equipment clearance**:
An officer's recorded decision that a damaged item may be issued again. It is separate from the condition recorded when the item was received and never overrides a passed usable-until date.
_Avoid_: repair record, condition overwrite

**Equipment record retention**:
The organization's finite period for keeping closed assignment records, counted from their latest activity. Outstanding obligations and documented case holds prevent cleanup.
_Avoid_: permanent employee history, item availability

### Going live

**Go-live group**:
The employees an organization is putting into operation with Z8: its current roster, or the part of it in teams the admin chose for a phased go-live, together with employees invited but not yet joined, less any go-live exclusions.
_Avoid_: rollout population, pilot group, rollout (that is an approval kind's lifecycle mode)

**Go-live exclusion**:
An admin's recorded decision, with a reason, to leave one employee out of the go-live group, such as a director who does not track time. It affects nothing outside going live.
_Avoid_: exemption, opt-out, time-tracking exemption

**Go-live check**:
A check that the setup actually works for each member of the go-live group, such as whether they have an effective work policy today or an eligible approver. It is worked out afresh whenever it is looked at, so it is never stale.
_Avoid_: rollout check, health check, configuration check, completeness check

**Go-live readiness**:
The combined result of the go-live checks for the go-live group. It describes the setup, never the correctness of recorded data.
_Avoid_: rollout readiness, payroll readiness (that is one pay period's export readiness), submission readiness

**Go-live rehearsal**:
A trace of what Z8 would do for one employee: which work policy applies, who would approve their requests, and what payroll needs. It changes nothing, notifies nobody and delivers nothing.
_Avoid_: test run, simulation, pilot, dry run

**First-workflow evidence**:
The organization's first real clock-in, decided request or payroll export, noticed rather than staged.
_Avoid_: rehearsal record, test data

## Confirmed design references

- [Vehicle reservation holds](./docs/adr/0019-vehicle-reservation-holds.md) explains why a pending request ties up both the vehicle and the employee and why clock-in still needs a choice.
- [Personal data export contents](../../../../../docs/refs/personal-data-export.md): which empty files are omitted from employee and admin exports, and how retained contents are described.
- [Organization profile and AVV](../../../../../docs/refs/organization-profile.md): profile editing, persistence and authenticated actions are implemented in #1566; AVV settings, country-aware readiness and current-profile PDF downloads are implemented in #1567.
- [AVVs use the current organization profile](./docs/adr/0009-avv-uses-current-organization-profile.md): why downloads use current master data rather than a stored agreement version.
- [Driving licence management](../../../../../docs/refs/driving-licence-management.md): the confirmed product rules and their implementation status.
- [Driving authorization and check evidence have their own lifecycle](./docs/adr/0004-driving-authorization-and-check-evidence-have-their-own-lifecycle.md): why permission and check evidence stay separate from vehicle attribution, skill certificates and generic audit retention.
- [Intended-driver status is a scoped assignment, and losing it ends driving authorization](./docs/adr/0005-intended-driver-is-a-scoped-assignment-and-losing-it-ends-authorization.md): why intended drivers are assigned like a policy, matched by primary team, and why leaving ends authorization.
- [A primary team is always a team membership, and changing it moves the employee](./docs/adr/0010-primary-team-is-always-a-team-membership.md): why every write keeps the primary team among the memberships instead of readers combining both, and why changing the Team field is a move.
- [Going live is checked, never staged](./docs/adr/0007-going-live-is-checked-never-staged.md): why go-live checks are worked out live, the go-live rehearsal writes nothing, there is no test-employee mode, and manual confirmations carry configuration fingerprints.
- [Joining is one module, and SCIM provisioning stays outside it](./docs/adr/0012-joining-is-one-module-and-scim-provisioning-stays-outside-it.md): why every way into an organization joins through one module in the membership's transaction, and why SCIM provisioning stays a second writer of employees.
- [Children are separate records, not a dated part of personal details](./docs/adr/0015-children-are-separate-records-not-a-dated-part.md): why each child is its own record with one open request per child, while the other parts of personal details keep a valid-from history.
- [Equipment usable-until date is derived on individually identified items, never a readiness status or stock lot](./docs/adr/0017-equipment-usable-until-is-derived-on-individual-items.md): why dated consumables use individual items (with generated identifiers and bulk registration) instead of stock lots, and why expiry is worked out live rather than mutating stored readiness status.
