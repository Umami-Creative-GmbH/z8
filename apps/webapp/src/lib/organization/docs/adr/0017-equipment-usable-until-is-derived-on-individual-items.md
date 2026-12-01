---
status: accepted
date: 2026-12-01
---

# Equipment usable-until date is derived on individually identified items, never a readiness status or stock lot

Items with a finite shelf life or usability window, such as printer cartridges or safety gear, carry an optional **usable-until date** (an organization-local calendar date, last usable day inclusive) on the individually identified `equipment_item` record. An optional **default equipment lifespan** on the equipment type only prefills that date at registration and never rewrites existing items.

Whether an item is past its usable-until date is worked out live against today's date in the organization's timezone whenever eligibility is read or checked inside an issuance, handout, or transfer transaction. Stored readiness (`available`, `unavailable`, `retired`) stays strictly for officer-attributable decisions recorded in `equipment_item_readiness_event`: no background job flips `status` to `unavailable`, damage **clearance** never overrides a passed usable-until date, and passing the date while an item is already in custody never alters custody, return obligations, return deadlines, owed accessories, receipt, or recovery. The only way to make a past-date item issuable again is an audited item correction with a mandatory reason (disallowed on archived or retired items). Because the date lives on the nonpersonal item record, personal-history retention cleanup never erases it; handout PDFs snapshot the date as handed over in `handout_line`, while permanent equipment labels omit it so printed tags never go stale.

Dated consumables are registered as individually identified equipment items — made practical by server-generated equipment identifiers and bulk registration — rather than introducing expiry-dated stock lots on quantity types.

## Considered Options

- **Add expiry-dated stock lots on quantity types**: lets organizations track boxes of interchangeable cartridges without per-unit IDs, but turns Z8 equipment tracking into lot-based inventory management, which the domain explicitly excludes.
- **Cron job flipping `equipment_item.status` to `unavailable` at midnight**: reuses the stored readiness column, but creates actor-less readiness changes, leaves a race window around local midnight before the job runs, and lets damage clearance accidentally bypass expiry.
- **Relative lifespan counted from first issue or opening**: models shelf life after opening, but requires tracking an extra physical "opened" event separate from custody and issuance, and conflicts with printed fixed expiry dates.

See the [equipment tracking reference](../../../../../../../docs/refs/equipment-return-tracking.md), [ADR 0008](./0008-equipment-return-obligations-outlive-employment.md), and [ADR 0014](./0014-equipment-labels-link-a-permanent-item-route.md).
