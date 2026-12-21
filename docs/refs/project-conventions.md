# Project Conventions Reference

## Multi-Tenancy

Every feature must be organization-scoped. Always filter data by `organizationId` and enforce organization-level permissions before returning or mutating data.

Do not assume employee IDs, project IDs, categories, or other UUIDs are safe just because they exist. Verify they belong to the active organization and that the actor is authorized to use them.

## Forms

Use `@tanstack/react-form` for forms. When modifying an existing legacy `react-hook-form` form, migrate it to TanStack Form as part of the change.

## Dates

Use Temporal for new or migrated date/time business logic. Keep IANA or fixed-offset zones explicit; do not use the viewer timezone for domain meaning. Native `Date` is permitted only at external and database boundaries, never for calendar math, timezone conversion, policy windows, reports, payroll exports, or compliance calculations. Luxon (`DateTime`) is limited to legacy or unmigrated modules.

For time tracking specifics, read [Timekeeping Reference](timekeeping.md).

## Auth Schema

Never edit `src/db/auth-schema.ts` directly. It is generated.

## Drizzle Migrations

Drizzle decides which migrations to run by comparing the latest row in `drizzle.__drizzle_migrations.created_at` with each entry's `when` value in `apps/webapp/drizzle/meta/_journal.json`.

New migrations must have a `when` greater than every prior migration.

If a migration was committed with an older `when` and production may have already advanced past it, do not only edit the old journal entry. Add a new idempotent recovery migration with a later `when` so production databases that skipped the old migration are fixed safely.

## PostgreSQL Integration Suites

Name every suite that needs a real database `*.integration.test.ts`. Vitest's `integration` project in `apps/webapp/vitest.config.ts` discovers them by that suffix, so no runner or CI list needs editing. `bun run test` runs only the `unit` project.

- `bun run --filter webapp test:integration` starts a label-owned PostgreSQL 16 container and hands it to `scripts/run-postgres-integration-suites.sh`. CI's integration job calls the same script. Extra arguments reach Vitest, so a file path runs one suite.
- The full PostgreSQL job runs only on PRs into `main`, and only while the `POSTGRES_INTEGRATION_TESTS_ENABLED` repository variable is `true` (#1208). PRs into `dev` run the work records suites instead (`.github/workflows/work-records-integration.yml`): every suite under `src/lib/time-tracking/work-records/` plus the completed-work caller suites listed by pattern in `.github/scripts/work-records-suites.mjs`. Locally: `bun run test:integration $(node ../../.github/scripts/work-records-suites.mjs)` from `apps/webapp`.
- `apps/webapp/src/test/integration-database.ts` is the only way a suite reaches the database. The project's setup file (`src/test/integration-setup.ts`) binds `@/db` to it, verifies the disposable database before each suite's first hook, and closes every pool after the last one. Without the database, a suite fails; it never skips.
- In a suite, use `integrationAdminPool()` for raw seeding and assertions and `openIntegrationPool({ max })` when a test needs connections of its own. Do not build a `pg` pool, a gate or a `vi.mock("@/db")` binding by hand. To observe production queries, rebind with `integrationDbModule({ logQuery })`.
- Take the standard fakes (Next request scope, billing, email, queue, vault, delivery kick, notification triggers, work balance, and `temporalPolyfill` for a `Temporal.Now` that follows `vi.setSystemTime`) from `src/test/integration-harness.ts` instead of re-declaring them, e.g. `vi.mock("next/cache", async (importOriginal) => (await import("@/test/integration-harness")).nextCache(importOriginal))`.
- The module throws when a `unit` project file calls it. A misnamed suite therefore fails `bun run test` instead of silently skipping.
- In the `unit` project the real `@/db` pool refuses every connection (`src/db/unit-project-guard.ts`), so a misnamed suite that only reaches PostgreSQL through production code fails too. `src/test/unit-setup.ts` fails the test even when the code under test swallowed the error. Unit tests may still import `@/db` for schema exports or mock it.

## RBAC

Settings server actions, pages, navigation, sidebar, and search authorize by **settings access** (`SettingsAccess | null`), not CASL ([ADR 0002](../adr/0002-settings-actions-authorize-by-settings-access-not-casl.md), [ADR 0003](../adr/0003-settings-pages-and-navigation-use-settings-access-and-capabilities.md)). Declare each server action with `organizationAction` from `lib/organization-action/organization-action.ts` and its `requires` level: `"member"`, `"scopedManager"`, `"orgAdmin"` or `"owner"`. A higher level also qualifies. The organization is the session's active organization, passed to the handler as `organizationId`; an action takes no `organizationId` from the client. The levels are defined in the Organization glossary (`apps/webapp/src/lib/organization/CONTEXT.md`, "Organization access") and resolved in `lib/organization-action/settings-access.ts`, which `getCurrentSettingsAccess`, `requireOrgAdminSettingsAccess`, and `getRenderSettingsAccess` share. The [Effect reference](effect.md#organization-actions) shows a declaration and its test.

Settings navigation, the settings hub, the app sidebar, and command search use the same `SettingsAccess | null` level alongside server-computed `settingsCapabilities` (`getRenderSettingsCapabilities`) for exceptional visibility gates such as payroll officers, approval escalation managers, project managers, driving-licence managers, and active report share links ([ADR 0003](../adr/0003-settings-pages-and-navigation-use-settings-access-and-capabilities.md)).

`settings/__tests__/organization-action-coverage.test.ts` fails on any export of a settings `"use server"` module that `organizationAction` did not produce. Its only exceptions are the account actions in `ACCOUNT_EXEMPTIONS`, each with a reason. The same test fails any settings action unit test that `vi.mock`s `@/lib/auth-helpers`, `@/lib/auth` or the auth service: stub `AuthService` with `organizationActionStubLayer`, and spy on the real `auth.api` method for a Better Auth call. PostgreSQL suites are exempt from that rule because they test the real session resolution. It also fails on any `require*`, `ensure*` or `assert*` function in a settings action file: work out access with a shared loader and refuse with `refuseUnless` ([Effect reference](effect.md#organization-actions)).

Components decide which settings controls to show by the viewer's settings access (`meetsSettingsAccess(settingsAccess, "orgAdmin")`, from `lib/organization-action/settings-access-level.ts`), passed down from the page, never by comparing the membership role with `"owner"` or `"admin"`.

[CASL](https://casl.js.org/) decides object-level checks inside handlers, such as whether this manager may edit this employee, and authorization outside settings. Use the existing ability checks there instead of ad-hoc role checks.

## Icons

Use `@tabler/icons-react` exclusively. All icon components are prefixed with `Icon`, for example `IconCheck` or `IconLoader2`. Do not use `lucide-react`.

## Avatars

Draw a person with `UserAvatar` (`components/user-avatar.tsx`) only. Pass the person's user id or employee id as `seed`; `image` is optional.

Inside the app shell, `UserAvatar` resolves the person through the organization's avatar directory (`lib/avatar/avatar-directory.ts`, mounted by `AvatarDirectoryProvider`), so every view shows the same uploaded picture and the same generated fallback:

- A view whose read carries no picture still shows the uploaded one. Do not add `user.image` to a read only to feed an avatar.
- A passed `image` is drawn at once and skips the lookup. Pass it when the read already has it.
- The generated fallback is seeded by the person's user id, whichever id the view passed.
- After changing a person's picture, call `useAvatarDirectory()?.refreshPerson(userId)`.

The lookup (`resolveAvatarIdentities` in `lib/avatar/actions.ts`) answers any member, for people of the active organization only. Outside the app shell there is no directory, and `UserAvatar` shows the passed picture or the generated avatar of `seed`.
