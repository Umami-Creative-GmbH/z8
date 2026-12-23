# Design Context Reference

## Users

`offdot.time` (by `offdot`) is used by employees, managers, admins, and operations/compliance stakeholders inside organizations that need dependable workforce management.

They use it in day-to-day operational contexts: clocking time, checking schedules, managing absences, reviewing approvals, handling payroll exports, and preparing audit-ready records.

The core job to be done is to help teams record and manage work time accurately, quickly, and with enough structure to support compliance-sensitive workflows.

## Brand Identity & Naming

- **Parent brand:** `offdot` (lowercase in prose, no trailing period).
- **Product brand:** `offdot.time` (lowercase in prose, no spaces, one separating dot).
- **Legal entity:** `offdot. GmbH`.
- **Logo usage:**
  - **Full (`offdot.time`):** First contact, auth/onboarding, marketing, emails, and page titles.
  - **Medium (`.time`):** In-app navigation when `offdot` context is already established.
  - **Short (`.t`):** Narrow/collapsed sidebars, avatars, favicons, and app icons (`aria-label="offdot.time"`).
- **Typography:** `DM Sans` (Bold for headings, Regular for body copy) and `DM Mono` (Regular for short codes, IDs, and tabular readouts).

## Canonical Brand Palette

- **Electric Indigo:** `#7057FF` (primary brand accent, focus rings, active highlights)
- **Ink:** `#131416` (light-mode primary ink, dark-mode primary canvas, app-icon plate)
- **Paper:** `#F7F7F3` (light-mode primary canvas)
- **Graphite:** `#515459` (muted/secondary text on light surfaces)
- **White:** `#FFFFFF` (light-mode elevated cards, dark-mode primary ink)

## Brand Personality

The brand should feel modern, efficient, and clear. Its voice should be direct, calm, and competent rather than playful or overbearing.

The primary emotional goal is confidence: users should feel that the system is reliable, precise, and under control, especially in compliance-heavy or operationally sensitive moments.

## Aesthetic Direction

Future design work should favor product-first restraint over editorial experimentation.

The right reference feel is crisp, technical polish over expressive marketing-heavy aesthetics. Pair warm neutral **Paper** (`#F7F7F3`) and **Ink** (`#131416`) surfaces with **Electric Indigo** (`#7057FF`) as the canonical brand accent.

Preserve support for both light and dark themes. Keep the overall visual language practical, legible, and operationally trustworthy rather than ornamental.

For UI refreshes and refactoring, read the [UI and UX language](ux-language.md): page organization, navigation, visual grammar, interactions and feature-preservation requirements, including sidebar collapse. For dashboard or time-tracking work, also read the [approved screen direction](../design/2026-11-14-dashboard-time-tracking-redesign.md), with its module organization, prototype and production conversion requirements.

## Design Principles

1. Prioritize operational clarity: layouts, copy, and interaction patterns should make time tracking, approvals, and reporting feel immediately understandable.
2. Design for confidence: emphasize reliability, precision, and audit-readiness through stable hierarchy, clear status signaling, and predictable behavior.
3. Keep the interface restrained: prefer calm, structured surfaces and thoughtful spacing over decorative flourishes or trend-driven visuals.
4. Use Electric Indigo as the brand signal: pair `#7057FF` accents with Ink/Paper/White neutrals, reserving semantic colors (success, warning, destructive) for system states and important feedback.
5. Maintain inclusive usability: preserve strong readability, sensible contrast, and reduced-complexity interactions as a default baseline across desktop and mobile surfaces.
