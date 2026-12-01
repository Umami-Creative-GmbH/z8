---
status: accepted
date: 2026-12-01
---

# Equipment accessories are owed on the assignment, not tracked as items

A console comes with controllers and a phone with a charger, but organizations do not want to register each controller as its own equipment item. An equipment accessory is therefore a name and a whole-number quantity that belongs with an individually identified item. The item (and its type, as a default) lists which accessories it normally comes with. At handout, staff confirm what was actually handed over, and that count is fixed on the equipment assignment so later changes to the item's list never rewrite what the employee received.

An accessory that was handed over follows its item's return requirement and return deadline, with no per-accessory terms. When the item comes back without an accessory, the item is received and can be issued again, but the missing quantity stays an outstanding return on the original assignment: it shows in My equipment, staff lists, reminders, offboarding and personal data exports until it is received later or an owner or admin closes it as lost or return waived with a reason. Accessories exist only for individually identified items, not for quantity assignments.

## Considered Options

- **Register each accessory as its own item**: full traceability and serials, but turns every charger into inventory administration the organization explicitly does not want. Still available when a particular part must be traced.
- **Record a missing accessory only as a note on the receipt**: simplest, but nothing stays owed, so reminders, offboarding and the return PDF could not show that the charger is still with the former employee.
- **Keep the item in custody until every accessory is back**: would block reissuing a returned laptop over a missing cable, and confuses physical custody of the item with the accessory obligation.

See the [equipment tracking reference](../../../../../../../docs/refs/equipment-return-tracking.md) and [ADR 0008](./0008-equipment-return-obligations-outlive-employment.md).
