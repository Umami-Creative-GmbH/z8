---
status: accepted
date: 2026-11-29
---

# Equipment labels link a permanent, locale-free item route

An equipment label stays on a laptop for years, so its QR code is a URL Z8 can never take back. It encodes `https://<app origin>/equipment/items/<item uuid>`: the item's internal ID, not its equipment identifier, and no locale prefix. The internal ID never changes and reveals nothing when the code is read raw. The equipment identifier is printed next to the code for people. The usual locale redirect opens the page in the reader's language.

The route is permanent. If equipment pages move, the old path redirects instead of breaking. Changing the app origin needs a redirect from the old one. The page sits behind login and equipment officer scope: anyone without authority over the item, and everyone while equipment tracking is off, sees not found. The exception is the item's current holder, who is sent to that assignment in My equipment. There is deliberately no public page, so a found laptop never reveals its holder.

## Considered Options

- **Equipment identifier in the URL**: readable, but leaks naming patterns and breaks every printed label if an identifier is ever corrected.
- **Public token page**: would help finders return equipment, but exposes holder or organization details to anyone who scans it.

See the [equipment design](../../../../../../../docs/refs/equipment-return-tracking.md#equipment-photos-and-labels-q30q42).
