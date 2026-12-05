---
status: accepted
date: 2026-12-05
---

# Audit export visibility is declared policy, not a row fact

The personal data export has to decide, for every `audit_log` row, whom the row is about and whether the employee export may show it. We decided that `audit_log` gets no subject or visibility columns. Each audit action declares how the employee export treats it: whether its full entry is shown, withheld or checked when the export runs, and whether its name may appear in the actor's actions on others. Each entity type declares what its `entity_id` names. The export collector evaluates these declarations when the export runs and keeps resolving the subject through its ordered chain: the audited record's owner, then an `entity_id` that names an employee, then `employee_id` unless the action stores the actor there, then a `metadata.employeeId` naming someone else.

## Considered Options

- **Stamp the subject and visibility on each row when it is written.** The export would become a simple filter, but it would be wrong in three ways. Withholding depends only on the fixed list in [ADR 0003](./0003-only-an-admin-export-is-the-complete-personal-data-export.md), so changing that list must reach rows already written. Three checks depend on state at the time of the export: HR-only documents, custom-field visibility, and a kiosk fob ended by a colleague's registration. And statutory-context rows (#2122) must never name the employee, so they cannot carry a subject column. Old rows would also need a backfill, which a gated production migration would have to carry.
- **Let each context register its own export adapter for its audit rows.** This gives the best locality for feature authors, but it spreads the withheld-data decision across about twenty contexts and gives a privacy reviewer no single place to read.

## Consequences

- An action with no declaration is withheld from the employee export's entries and stays in the admin export. That is a technical default, not a new kind of withheld data.
- A pinned disclosure inventory, derived from the declarations, lists what the employee export shows. A privacy reviewer reads that one file.
- The actions that already store the actor in `employee_id` are a closed set that may shrink but never grow. New actions never store the actor there, so historical rows classify the same as new ones without a backfill.
- A statutory-context entity forbids an `employee_id` when its audit row is written. Its owner is found only through the record itself, so erasing the record ends the attribution.
- A colleague's severe disability period is vetoed by entity type from the actor's actions on others, before any action rule, in both export kinds.
