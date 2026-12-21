---
status: accepted
date: 2026-12-14
---

# A pending vehicle reservation request holds both the vehicle and the employee

For shared vehicle reservations (#2283), employees need to know whether a vehicle is available before they plan around it. Allowing competing requests until approval would let two reviewers approve incompatible plans. Organization therefore holds both the vehicle and the employee for the requested interval as soon as a request enters review. A person cannot hold a second vehicle for the same time.

Approvals decides the request through an independent reviewer. Approval converts the hold to a confirmed reservation without a gap. Rejection, withdrawal or reaching pickup without approval frees both slots. Expiry takes effect at pickup even if cleanup has yet to run. An organization can instead choose automatic confirmation for new requests, subject to the same availability rules.

Only a current confirmed reservation can prompt a choice at online clock-in. Existing assigned-driver defaults can be saved untouched, so applying that behavior to a reservation could record a vehicle the employee never drove. The employee can choose the reserved vehicle, choose another or skip the vehicle entirely. A reservation neither changes [driving authorization](./0004-driving-authorization-and-check-evidence-have-their-own-lifecycle.md) nor establishes [vehicle use](../../../time-tracking/docs/adr/0009-vehicle-use-is-amendable-work-attribution-not-evidence.md).
