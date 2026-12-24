# Deployment

This directory contains deployment configurations for the Z8 platform.

## Directory Structure

```
deploy/
├── compose/                    # Development infrastructure
│   └── docker-compose.yml      # PostgreSQL, PgBouncer, Valkey, Vault, BullBoard
├── k8s/                        # Kubernetes manifests
│   ├── namespace.yaml
│   ├── configmap.yaml
│   ├── secret.yaml             # Reference template; excluded from Kustomize
│   ├── webapp.yaml             # Next.js webapp deployment
│   ├── worker.yaml             # BullMQ worker deployment
│   ├── migration.yaml          # Database migration job
│   ├── db-seed.yaml            # Database seeding job
│   ├── ingress.yaml            # NGINX ingress
│   └── kustomization.yaml      # Kustomize configuration
├── .env.template               # Environment variables template
└── .vault-data/                # Vault persistent data (gitignored)
```

## Container Images

Production and support images now build from explicit Dockerfiles under `docker/`.

| Dockerfile | Image Name | Purpose |
|--------|------------|---------|
| `docker/Dockerfile.webapp` | z8-webapp | Next.js production server |
| `docker/Dockerfile.worker` | z8-worker | BullMQ job processor + cron |
| `docker/Dockerfile.migration` | z8-migration | One-shot Drizzle migration |
| `docker/Dockerfile.db-seed` | z8-db-seed | One-shot database seeder |
| `docker/Dockerfile.docs` | z8-docs | Next.js documentation site |
| `docker/Dockerfile.marketing` | z8-marketing | Marketing site |

The webapp uses Next.js standalone output with the repository root as its tracing
root. Its runtime contains the traced server dependency tree, `public` and
`.next/static`; it does not carry a second production install, application source,
or migration tooling. Cache Components remains enabled. Worker, migration and seed
jobs continue to use their separate images.

The image build runs `docker/scripts/verify-standalone.mjs` against the assembled
runtime. It rejects dependencies resolved outside that artifact, checks the public
PDF fonts and static assets, and encodes an image with Sharp for the target
architecture. Pino's runtime-selected transports have explicit tracing anchors.
This offline check does not replace authenticated route, upload, email/PDF/Excel,
custom-domain, telemetry, cancellation or health smoke tests on a configured image.
Qualify those journeys on both native architectures before rollout and compare
image size, transfer/startup time and RSS before claiming packaging savings.

## GitHub Actions: GHCR Publishing

The workflow at `.github/workflows/publish-images.yml` builds and publishes the main production images to GHCR:

- `ghcr.io/umami-creative-gmbh/z8-webapp`
- `ghcr.io/umami-creative-gmbh/z8-worker`
- `ghcr.io/umami-creative-gmbh/z8-migration`

Workflow details:

- Builds only `linux/amd64` images while ARM64 publishing is paused
- Builds `webapp`, `worker`, and `migration` directly from `docker/Dockerfile.webapp`, `docker/Dockerfile.worker`, and `docker/Dockerfile.migration`
- Publishes manifests for `z8-webapp`, `z8-worker`, and `z8-migration` from those target-specific digests
- Passes the `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` repository secret to the webapp build as the `next_server_actions_encryption_key` build secret. Next.js salts server action IDs with it at build time. Keep the value stable across releases: if it changes or is missing, action IDs change every deploy, and tabs opened before the deploy fail their next server action call. Generate it with `openssl rand -base64 32`.

After each successful core publish, including manual rebuilds, GitHub queues a
separate storage sweep. Its summary links to the triggering publish attempt.
See [CI storage maintenance runs](https://github.com/Umami-Creative-GmbH/z8/actions/workflows/ci-maintenance.yml)
and the [recovery instructions](../docs/refs/ci-resource-policy.md#1-remove-closed-pr-caches).

### Build cache experiment

Docker layer caching is always retained. Persisting BuildKit's Bun/Next cache
mounts is opt-in. For a push to `main`, set the `NEXT_BUILD_CACHE_ENABLED`
repository variable to `true`. For a manual run on any ref, select
`persist_build_cache`. Automatic tag builds skip mount persistence. The workflow restores
architecture/dependency-specific GHA cache entries, imports them into the same
Buildx builder, and exports them after a successful webapp image build. Exports
larger than 512 MiB are not saved. This bounds uploaded archive inputs, not temporary
runner disk use: the mount export is materialized before its size is checked.
No new cache mount storage is written by default.

The trusted `docker/scripts/cache-mounts.mjs` helper copies only the two explicit
mounts; Server Actions secrets and the source tree are not export inputs. Each
transfer bypasses layer reuse so it actually reads/writes the live mounts. Cache
misses keep the ordinary cold-build path. Record cold/warm build time, RSS, export
size and cache hit behavior; keep active storage inside the repository's
[CI resource policy](../docs/refs/ci-resource-policy.md). Stop the experiment if
transfer/storage costs exceed its benefit. Turbopack's filesystem build cache
remains disabled until that comparison justifies changing it.

For local/root builds, use `bun run build` or `bun run build:webapp`. The build wrapper
retains Turbo caching normally and forces execution when PostHog sourcemap upload
credentials are configured, so an output-cache hit cannot skip the upload/delete
side effect. Deployment identity, Server Actions keys and the isolated navigation
test-build flag participate in the Turbo hash; the upload credential passes
through without being part of the artifact identity. Direct `turbo build` bypasses
this upload-side-effect guard and is not the supported upload command.

### Runtime Images

All six images build on Debian `oven/bun:1.5.0-slim` and carry no Node.js, `tsx` or `curl`, not even as a transitive package: every build runs `docker/scripts/verify-runtime-image.mjs` on its final stage and fails if it finds one. The base image's `node` -> `bun` fallback is removed. Every image runs Debian `tini` as PID 1 (`ENTRYPOINT ["/usr/bin/tini", "--"]`), runs as UID/GID `1000` with root-owned, world-readable application files, and sets `HOME=/tmp`, `TMPDIR=/tmp`, `TZ=UTC` and `PGOPTIONS="-c timezone=UTC"`. They run on a read-only root filesystem with a writable `/tmp` (`docker run --read-only --tmpfs /tmp --user 1000:1000`, or `readOnlyRootFilesystem: true` with a `/tmp` `emptyDir`). Orchestrators inherit each image's `ENTRYPOINT` and `CMD`; do not override them.

- `webapp` builds Next.js on Bun, starts the emitted `apps/webapp/server.js` with `bun server.js`, exposes port `3000`, and checks `/api/health` with Bun's `fetch`. The build verifies the standalone artifact on Bun with native `sharp`, `pg` and the Pino OTLP transport. Its working directory remains `/app/apps/webapp` so public PDF fonts and relative runtime assets resolve consistently. Next.js logs `EROFS` when it cannot flush its prerender cache to `.next/cache` on a read-only root; requests are unaffected.
- `worker` stays interpreted: `bun --preload ./src/worker-preload.mjs src/worker.ts` (the preload lets modules marked `server-only` load outside Next.js). Its healthcheck and the Kubernetes liveness probe run the checked-in `bun --no-env-file scripts/worker-healthcheck.ts`, which pings Redis with the `REDIS_*` settings (including optional `REDIS_USERNAME`) within 5 seconds. The image carries no `sharp` or libvips.
- `migration` runs `bun ./scripts/migrate-with-lock.js`, which applies the SQL migrations with its own boundary-aware engine. It installs only `drizzle-orm` and `pg`; `drizzle-kit` (which depends on `tsx`) stays a developer tool.
- `db-seed` runs `bun src/db/seed/do-seed.ts` for one-shot bootstrap data when needed. It needs only the `POSTGRES_*` settings (plus optional `POSTGRES_SSL_*` and `PGOPTIONS`) and opens its own single connection; it never loads the application environment.
- `docs` and `marketing` start the installed Next CLI with `bun --bun node_modules/next/dist/bin/next start`, without invoking a package resolver on startup, and check health with Bun's `fetch`.

### Triggers

- Push to `main` (publishes rolling images)
- Push semver tag `v*.*.*` (publishes release images)
- Manual run via `workflow_dispatch`

The docs image is published separately by `.github/workflows/publish-docs-image.yml`:

- `ghcr.io/umami-creative-gmbh/z8-docs`

That workflow follows the same `linux/amd64` publishing pattern and publishes `latest` from `main` plus `sha-<shortsha>` and semver tags.

The marketing image is published separately by `.github/workflows/publish-marketing-image.yml`:

- `ghcr.io/umami-creative-gmbh/z8-marketing`

That workflow follows the same `linux/amd64` publishing pattern and publishes `latest` from `main` plus `sha-<shortsha>` and semver tags.

### Published Tags

- On `main`: `latest`, `sha-<shortsha>`
- On `vX.Y.Z`: `vX.Y.Z`, `vX.Y`, `vX`, `sha-<shortsha>`

`latest` is only published from `main`.

### Example Release Tag

```bash
git tag v1.2.3
git push origin v1.2.3
```

## Quick Start

### Development (Local Infrastructure Only)

```bash
# From repository root
bun run docker:up        # Start PostgreSQL, PgBouncer, Valkey, BullBoard
bun run docker:down      # Stop all services
bun run docker:logs      # View logs

# Run webapp locally
bun run dev:webapp
```

### Production (Full Stack with Docker)

```bash
# 1. Create environment file
cp deploy/.env.template deploy/compose/.env

# 2. Edit deploy/compose/.env with your secrets
#    POSTGRES_PASSWORD, BETTER_AUTH_SECRET, and SCIM_CREDENTIAL_HASH_SECRET are required

# 3. Build all images
docker compose -f deploy/compose/docker-compose.yml build

# 4. Start infrastructure
docker compose -f deploy/compose/docker-compose.yml up -d db pgbouncer valkey rustfs

# 5. Run migrations
docker compose -f deploy/compose/docker-compose.yml up migration

# 5a. Once, right after the migration that adds 0234: attach missing canonical work records
#     (see "After Migration 0234" below)
docker compose -f deploy/compose/docker-compose.yml run --rm worker \
  bun --preload ./src/worker-preload.mjs scripts/attach-missing-work-records.ts

# 6. Start webapp and worker
docker compose -f deploy/compose/docker-compose.yml up -d webapp worker

# 7. (Optional) Seed database
docker compose -f deploy/compose/docker-compose.yml --profile seed up db-seed
```

### Build Individual Images

```bash
# Build from repository root
docker build -f docker/Dockerfile.webapp -t z8-webapp:latest .
# Optional: keep server action IDs stable across your own releases
docker build -f docker/Dockerfile.webapp \
  --secret id=next_server_actions_encryption_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
  -t z8-webapp:latest .
docker build -f docker/Dockerfile.worker -t z8-worker:latest .
docker build -f docker/Dockerfile.migration -t z8-migration:latest .
docker build -f docker/Dockerfile.db-seed -t z8-db-seed:latest .
docker build -f docker/Dockerfile.docs -t z8-docs:latest .
docker build -f docker/Dockerfile.marketing -t z8-marketing:latest .

# Or build the main app images at once (`webapp`, `worker`, `migration`, `db-seed`)
bun run docker:build:all
```

## Kubernetes Deployment

### Prerequisites

- Kubernetes cluster (1.24+)
- kubectl configured
- Container registry access
- PostgreSQL and Valkey services (can be deployed separately or use managed services)

### Deploy with Kustomize

Generate the Better Auth and SCIM credential hashing secrets independently. Both values must
contain at least 32 characters and must not be reused.

`deploy/k8s/secret.yaml` is a key reference template only and is intentionally excluded from
`kustomization.yaml`. Provision `z8-secrets` separately before applying Kustomize. This prevents
placeholder values from replacing live authentication secrets during `kubectl apply -k`.

```bash
# 1. Update image references in kustomization.yaml
cd deploy/k8s
vim kustomization.yaml  # Change your-registry.com to your actual registry

# 2. Create the namespace before provisioning its secret
kubectl apply -f namespace.yaml

# 3. Provision secrets separately (DO NOT commit real secrets!)
kubectl create secret generic z8-secrets \
  --namespace=z8 \
  --from-literal=postgres-user=z8 \
  --from-literal=postgres-password=<your-password> \
  --from-literal=auth-secret="$(openssl rand -base64 32)" \
  --from-literal=scim-credential-hash-secret="$(openssl rand -base64 32)"

# 4. Update configmap with your domain
vim configmap.yaml

# 5. Deploy application resources (this does not modify z8-secrets)
kubectl apply -k .

# 6. Check status
kubectl get pods -n z8
kubectl logs -n z8 -l app.kubernetes.io/component=webapp
```

### Manual Migration

```bash
# Run migration job manually
kubectl apply -f migration.yaml
kubectl wait --for=condition=complete job/z8-migration -n z8 --timeout=300s
```

Every successful run ends with one summary line on stdout. Failures still print the error to
stderr and exit 1. `backfill:` counts the Phase 1 backfill after 0321. `pre-clean:` counts the
passes that rewrite rows before 0322, 0323 and 0324.

```text
[migration] boundary engine: up to date, 0 migrations applied
[migration] boundary engine: applied 2 migrations (0331_x, 0332_y) in 1 stage (post_0327); indexes: none; backfill: none; pre-clean: none; stopped at gate: none
[migration] boundary engine: applied 1 migration (0322_x) in 1 stage (phase2_0322); indexes: none; backfill: 0 rows in 0 chunks; pre-clean: 42 rows in 2 chunks; stopped at gate: none
[migration] boundary engine: applied 0 migrations; indexes: none; backfill: 0 rows in 0 chunks; pre-clean: none; stopped at gate: drain_gate_1 (DB_ALLOW_CONTRACT_CONSTRAINTS is not 'true')
[migration] custom command (DRIZZLE_MIGRATE_COMMAND) completed; boundary engine skipped
```

### After Migration 0234: Attach Missing Canonical Work Records (once)

Migration 0234 (spec #1212) adds a `NOT VALID` check that every completed work period has a
canonical work record. Rows written before it may still lack one. **Run right after migrate**,
once, from the worker image of the same release (it carries the operational scripts and the `server-only` preload),
with the worker's environment (database variables plus `BETTER_AUTH_SECRET` and
`SCIM_CREDENTIAL_HASH_SECRET`):

```bash
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/attach-missing-work-records.ts
```

Locally: `bun run --cwd apps/webapp work-records:attach-missing [--organization-id <org-id>] [--json]`.

- Every organization is processed, one work period at a time in its own work transaction.
- Work touching a closed month is skipped and stays a half pair until the month reopens
  (reopening attaches it).
- Attaching changes no work: no period submission is sent back and no balance is marked.
- The report lists per organization: attached, closed-month skips and refused periods with their
  reason (for example `duration_missing` or `end_without_clock_out`). Refused periods do not block
  payroll; repair them through work diagnostics.
- It is safe to rerun. Until it has run, the payroll export and the payroll workspace attach the
  missing records of their organization on first use.

### After Creating the Kiosk Seat Prices: Reconcile Kiosk Seats (once)

Kiosk-only employees (spec #886) are billed as cheaper kiosk seats on a second Stripe price, but
only once both kiosk price IDs are configured. Until then every seat is a full seat. To turn kiosk
seats on:

1. Create the monthly and yearly kiosk seat prices in Stripe (a manual step).
2. Set `STRIPE_PRICE_KIOSK_MONTHLY_ID` and `STRIPE_PRICE_KIOSK_YEARLY_ID` on the webapp **and**
   the worker, and restart both. If only one of them has the IDs, the two keep switching
   subscriptions between kiosk and full seats, and every switch creates prorations. Never unset
   the IDs after this.
3. Run the reconcile once, from the worker image of the same release, with the worker's
   environment:

```bash
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/reconcile-kiosk-seats.ts
```

With compose: `docker compose -f deploy/compose/docker-compose.yml run --rm worker bun --preload ./src/worker-preload.mjs scripts/reconcile-kiosk-seats.ts`.
Locally: `bun run --cwd apps/webapp billing:reconcile-kiosk-seats [--organization-id <org-id>] [--json]`.

- It runs billing seat sync for every organization with a Stripe subscription that has not
  ended (`canceled` and `incomplete_expired` are left out), one at a time. Kiosk-only
  employees move from full seats to kiosk seats. The kiosk seat item is added, the full seat
  quantity drops, and Stripe prorates the credit. The seat audit gets a `kiosk_seat_reconciled`
  row with the new split, so seat history prices kiosk seats from then on.
- It refuses, and makes no Stripe call, unless `BILLING_ENABLED=true` and both kiosk price IDs
  are set.
- The report lists per organization `updated` or `unchanged` with its full and kiosk seats, or
  `FAILED` with the reason. One organization's failure does not stop the others; the run then
  exits non-zero.
- It is safe to rerun: an organization that is already billed at its split is left alone. Without
  it, the hourly seat reconciliation moves the subscriptions within the hour, but nobody gets a
  report.

### After Deploying #923: Minimise Audit Records of Purged Personnel File Documents (once)

Since #923 a confirmed purge removes the purged document's title, file name, ZIP entry names,
title-change values and free-text reasons from every audit record about it. Purges before this
release left them in place. **Run once after the release**, from the worker image of the same
release, with the worker's environment:

```bash
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/minimise-purged-document-audits.ts
```

Locally: `bun run --cwd apps/webapp personnel-files:minimise-purged-audits [--organization-id <org-id>] [--json]`.

- Only a purge record (`personnel_file.document_purged`) counts as evidence. Documents deleted by
  hand keep their audit records as before.
- Audit rows, ids and timestamps stay, so the 365-day audit-log cleanup is unchanged. Records that
  cleanup already removed are not reconstructed.
- Batches commit one at a time. It is safe to rerun: a second run changes nothing and finishes
  what an interrupted run left.
- The report lists per organization what was minimised and every record it could not process
  (unreadable JSON, a purge record naming no employee, or a purge record whose document still
  exists). If any are listed, the run exits non-zero. Review them and run again.

### After Deploying #1440: Backfill Employees Deactivated Before It (once)

Since #1440, Deactivate has the consequences of a departure. Employees deactivated before that
release never had them. **Run once after the release**, from the worker image of the same release
with the worker's environment, in two steps: a dry run first (the default), then the real run.

```bash
# 1. Dry run: reports per organization what it would change; changes nothing
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/backfill-former-employees.ts --json > backfill-dry-run.json

# 2. After reviewing the dry run: apply it
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/backfill-former-employees.ts --apply --json > backfill-applied.json
```

Locally: `bun run --cwd apps/webapp employees:backfill-deactivations [--apply] [--organization-id <org-id>] [--json]`.

- It handles employees who are inactive, were not offboarded by a departure, and have no
  deactivation record. Employees deactivated since #1440 already have one and are skipped.
- When they left is taken from the employee if already recorded, else from the latest surviving
  `employee.deactivated` audit entry or SCIM leave event, unless a later reactivation, SCIM join or
  employment start undid it. Audit entries live 365 days. Without evidence, the date stays
  "not recorded" and the consequences apply from the moment of the run.
- The consequences are those of #1440. Manager links end, team memberships and project links end,
  approval duties are handed over by the worker, later shifts open, later absences are cancelled,
  and grants, driving authorizations, kiosk badges and share links end. Each change is audited with
  the reason `employee_deactivation_backfill`, under the admin whose audit entry deactivated the
  employee, else under the organization's longest-standing current owner.
- A report who would be left with no current manager keeps the link. These reports are listed in
  the run's report, and each affected organization's current owners and admins get one
  notification that lists them.
- Each employee is applied in its own transaction. An interrupted run keeps its progress, and a
  second run changes nothing.
- An employee that cannot be backfilled is listed with the reason, and the run exits non-zero. One
  example is an absence in a closed month. Nothing was changed for that employee. Fix the cause
  and run again.

### After Deploying #1671: Join Members Without an Employee (once)

Since #1671, every path joins in the membership's transaction, and the reads that created a missing
employee are gone. Members left without an employee by earlier releases need one. **Run once after
the release**, from the worker image of the same release with the worker's environment: a dry run
first (the default), then the real run.

```bash
# 1. Dry run: lists per organization the members it would join; changes nothing
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/backfill-member-employees.ts --json > joining-backfill-dry-run.json

# 2. After reviewing the dry run: apply it
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/backfill-member-employees.ts --apply --json > joining-backfill-applied.json
```

Locally: `bun run --cwd apps/webapp employees:backfill-joining [--apply] [--organization-id <org-id>] [--json]`.

- It joins every approved member who has no employee row, as joining does: an owner or admin
  membership becomes an admin employee, any other an employee. It never touches an existing
  employee, so nobody deactivated is switched back on.
- No invitation draft is applied and no seat signal is sent; the hourly seat reconciliation counts
  the new employees.
- Each member is joined in its own transaction. An interrupted run keeps its progress, and a second
  run joins nobody. A member that cannot be joined is listed with the reason and the run exits
  non-zero.
- Since #1688 the organization switch route no longer joins a member without an employee: such a
  member switches with `hasEmployeeRecord: false`. Run the backfill before deploying #1688 if any
  approved member still has no employee row.

### After Deploying #1674: Repair Surcharges the Approval Inbox Skipped (once)

From 2026-07-24 until #1674, deciding a manual time submission or a policy clock-out at its
terminal stage from the approval inbox skipped the decision's surcharge maintenance (#1690).
Approved periods kept no surcharge calculation or one computed before the decision. Rejected
periods kept the surcharge calculation they held. **Run once after the release that contains
#1674**, from the worker image of the same release with the worker's environment: a dry run first
(the default), then the real run.

```bash
# 1. Dry run: reports per organization what it would change; changes nothing
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/repair-inbox-decision-surcharges.ts --json > surcharge-repair-dry-run.json

# 2. After reviewing the dry run: apply it
docker run --rm \
  --read-only --tmpfs /tmp --user 1000:1000 \
  --env-file "$PRODUCTION_WORKER_ENV_FILE" \
  --network "$PRODUCTION_WORKER_NETWORK" \
  "$WORKER_IMAGE" \
  bun --preload ./src/worker-preload.mjs scripts/repair-inbox-decision-surcharges.ts --apply --json > surcharge-repair-applied.json
```

Locally: `bun run --cwd apps/webapp surcharges:repair-inbox-decisions [--apply] [--organization-id <org-id>] [--json]`.

- It covers only organizations with surcharges enabled.
- Stored data does not record which entry point decided. The repair therefore revisits every
  terminal manual time submission and policy clock-out decision since 2026-07-24 00:00 UTC, by
  the decision on the period's canonical work record. The period must still be in the decided
  state. The decision's kind and captured surcharge snapshot come from its approval workflow or
  legacy approval request.
- For an approval it computes the rows that the decision's maintenance writes from the captured
  snapshot and the period's clock entries. For a policy clock-out split by its owed break, the
  second half is included. For a rejection it expects no rows. Only periods whose rows differ are
  reconciled, through `SurchargeService.reconcileWorkPeriods`, each in its own transaction.
  Periods decided from other entry points already match and are left alone. A second run changes
  nothing.
- It skips and lists periods whose times changed after the decision, approvals without a captured
  snapshot (historical requests, whose maintenance computes nothing) and historical policy
  clock-out rejections. A period that cannot be repaired is listed with the reason, and the run
  exits non-zero. Fix the cause and run again.

## Services

| Service | Port | Description |
|---------|------|-------------|
| webapp | 3000 | Next.js production server |
| PostgreSQL | 5433 | Primary database (direct access) |
| PgBouncer | 5432 | Connection pooler (app connects here) |
| Redis-compatible cache | 6379 | Cache/sessions |
| Bull Board | 3100 | Job queue dashboard |
| Vault | 8200 | Secrets management (optional) |

## Worker and Cron Jobs

The worker container handles both one-off jobs and scheduled cron tasks using BullMQ repeatable jobs:

| Cron Job | Schedule | Description |
|----------|----------|-------------|
| `cron:vacation` | Daily midnight | Vacation automation (carryover, expiry, accrual) |
| `cron:export` | Every 5 minutes | Process pending data exports |
| `cron:organization-cleanup` | Daily 1 AM | Delete soft-deleted organizations |
| `cron:position-stamp-purge` | Daily 1 AM | Delete position stamps past their purge date (clock events stay) |
| `cron:report-share-link-sweep` | Every 15 minutes | Expire report share links and revoke those whose creator lost access (snapshots deleted) |
| `cron:personal-data-export-sweep` | Every 15 minutes | Delete personal data exports 7 days after completion, give up stuck builds, delete stored files of deleted exports |
| `cron:break-enforcement` | Every minute | Check break compliance |
| `cron:project-deadlines` | Hourly | Project deadline notifications |
| `cron:telemetry` | Daily at 00:00 UTC | Telemetry collection |
| `cron:fair-use-check` | Hourly, counts once per UTC day | Tell platform administrators when the [fair use limit](#fair-use-limit) is exceeded |

### Daily Usage Report

`cron:telemetry` sends one signed report per day to
`https://insights.time.offdot.eu/api/telemetry`. The first report registers the
installation; there is no manual step. A report contains:

- a random installation ID and the public key that belongs to its signature
- the domain: the host name of the main address, taken from `BETTER_AUTH_URL`, else
  `NEXT_PUBLIC_APP_URL`. An `APP_URL` that you pass to the worker yourself takes
  precedence. The domain is `null` for an IP address or when no address is set.
  Organization names, customer subdomains, and custom domains are never sent
- totals for the whole installation: active users and new sessions in the last 24
  hours, organizations, and active employees
- the license type from `LICENSE_TYPE`

Names, email addresses, and time data are never sent. The domain can reveal who
operates the installation. See the [Fair Usage Policy](../FairUsagePolicy.md) for
its purpose and retention.

To turn the report off, set this on the worker:

```bash
TELEMETRY_ENABLED=false
```

Then nothing is sent and no key is generated. Turn it off on copies of a
production database, too: the ID and key are stored in the `system_config` table,
so a copy reports as the original installation.

The worker logs a refused report once and sends the next one a day later. The
private key never leaves the installation.

### Fair Use Limit

Up to 25 active users are free of charge. `cron:fair-use-check` counts the active
users once per UTC day and stores only the total in the database. The usage report
sends the same number for the day. The check itself sends nothing to us, so it also
runs with `TELEMETRY_ENABLED=false`.

After more than 7 consecutive days above the limit, platform administrators see a
notice in the platform administration. They get one email when it starts and one
when the grace period of 30 days starts 7 days later, through the system mail
settings. Without mail settings they only see the notice. The worker also logs a warning
once per day. Nothing is blocked. The
notice ends with the first daily count of 25 or fewer.

With an enterprise license, set `LICENSE_TYPE=enterprise` on the webapp and the
worker. Then there is no notice.

Monitor jobs via Bull Board at http://localhost:3100 (admin/admin by default).

To disable cron jobs on a worker instance:
```bash
ENABLE_CRON_JOBS=false
```

## Health Checks

### Webapp

- **Endpoint**: `GET /api/health`
- **200**: All services healthy
- **503**: Database unavailable

```bash
curl http://localhost:3000/api/health
```

### Worker

- **Method**: Redis ping test, `bun --no-env-file scripts/worker-healthcheck.ts` (image `HEALTHCHECK` and Kubernetes `livenessProbe`)
- **Checks**: Can connect to job queue backend with the `REDIS_*` settings, bounded under 5 seconds

## Environment Variables

See `deploy/.env.template` for the full list. Key variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `POSTGRES_HOST` | Yes | Database host |
| `POSTGRES_PORT` | Yes | Database port, usually `5432` |
| `POSTGRES_DB` | Yes | Database name |
| `POSTGRES_USER` | Yes | Database user |
| `POSTGRES_PASSWORD` | Yes | Database password |
| `POSTGRES_SSL_MODE` | No | TLS mode: `disable`, `prefer`, `require`, `verify-ca`, or `verify-full` |
| `POSTGRES_SSL_ROOT_CERT_PATH` | No | Path to a mounted CA certificate file for managed Postgres TLS |
| `POSTGRES_SSL_CA_CERT` | No | Inline CA certificate content when mounting a file is not practical |
| `BETTER_AUTH_SECRET` | Yes | Session encryption key |
| `SCIM_CREDENTIAL_HASH_SECRET` | Yes | Independent SCIM credential hashing secret (minimum 32 characters; do not reuse Better Auth secrets) |
| `NEXT_PUBLIC_APP_URL` | Yes | Public URL of the application (webapp and worker) |
| `BETTER_AUTH_URL` | Yes | Base URL for Better Auth, usually the same as `NEXT_PUBLIC_APP_URL` (webapp and worker) |
| `REDIS_HOST` | No | Redis-compatible cache host (default: localhost) |
| `REDIS_PORT` | No | Redis-compatible cache port (default: 6379) |
| `REDIS_USERNAME` | No | Redis-compatible cache ACL user |
| `REDIS_PASSWORD` | No | Redis-compatible cache password |
| `REDIS_TLS` | No | Enable TLS for managed Redis providers (`true` or `false`, default: `false`) |
| `REDIS_CA_CERT` | No | Inline PEM CA certificate for managed Redis TLS |
| `WORKER_CONCURRENCY` | No | Worker parallel jobs (default: 5) |
| `ENABLE_CRON_JOBS` | No | Enable repeatable cron (default: true) |
| `TELEMETRY_ENABLED` | No | Send the [daily usage report](#daily-usage-report) (`true` or `false`, default: `true`); `false` disables it before identity/key generation or network access |
| `LICENSE_TYPE` | No | Your license for this installation (`community` or `enterprise`, default: `community`). Set `enterprise` on the webapp and the worker if you have an enterprise license. It turns off the [fair use notice](#fair-use-limit). It is only your own statement and unlocks nothing |

`BETTER_AUTH_SECRET` and `SCIM_CREDENTIAL_HASH_SECRET` are both required by the webapp and worker. Configure them as independent values of at least 32 characters; never derive or fall back from one to the other.

For managed PostgreSQL providers that document `sslmode=verify-full sslrootcert=/path/to/provider-ca.pem`, keep the individual Z8 variables and configure:

```env
POSTGRES_SSL_MODE=verify-full
POSTGRES_SSL_ROOT_CERT_PATH=/etc/postgres-certs/provider-ca.pem
```

If a mounted certificate file is not available, set `POSTGRES_SSL_CA_CERT` to the PEM certificate content instead.

## Vault Setup (Optional)

For per-organization email configuration:

```bash
# 1. Start Vault
docker compose -f deploy/compose/docker-compose.yml --profile vault up -d vault

# 2. Initialize
docker compose exec vault vault operator init -key-shares=1 -key-threshold=1

# 3. Save Unseal Key and Root Token securely

# 4. Unseal
docker compose exec vault vault operator unseal <UNSEAL_KEY>

# 5. Add token to environment
echo "VAULT_TOKEN=<root_token>" >> deploy/compose/.env
```

## Scaling

### Docker Compose

```bash
# Scale webapp to 3 replicas
docker compose -f deploy/compose/docker-compose.yml up -d --scale webapp=3
```

### Kubernetes

The HPA (Horizontal Pod Autoscaler) is configured for both webapp and worker:

- **Webapp**: 3-10 replicas, scales on CPU (70%) and memory (80%)
- **Worker**: 2-10 replicas, scales on CPU (75%)

Manual scaling:
```bash
kubectl scale deployment z8-webapp -n z8 --replicas=5
```

## Monitoring

Recommended observability stack:

1. **Metrics**: Prometheus + Grafana
2. **Logging**: Loki or Elasticsearch
3. **Tracing**: OpenTelemetry collector (set `OTEL_EXPORTER_OTLP_ENDPOINT`)

## Security

- All containers run as non-root UID/GID 1000 under `tini`, on a read-only root filesystem with a writable `/tmp`
- Network policies recommended in production
- Use Kubernetes Secrets or external secret management
- Never commit real secrets to version control

## Troubleshooting

### Migration fails

```bash
# Check migration logs
docker compose -f deploy/compose/docker-compose.yml logs migration

# The migration image carries only migrate-with-lock and its SQL (no drizzle-kit).
# To run drizzle-kit migrate without the advisory lock, use a checkout of the same release
# with the database environment set (stop other migration runs first):
cd apps/webapp && bunx drizzle-kit migrate --config ./drizzle.config.ts
```

### Webapp won't start

```bash
# Check health endpoint
curl -v http://localhost:3000/api/health

# Check database connectivity
docker compose -f deploy/compose/docker-compose.yml exec webapp bun -e "
  const { Client } = require('pg');
  const c = new Client({host: 'pgbouncer', database: 'z8', user: 'z8', password: process.env.POSTGRES_PASSWORD});
  c.connect().then(() => console.log('Connected')).catch(e => console.error(e));
"
```

### Worker not processing jobs

```bash
# Check worker logs
docker compose -f deploy/compose/docker-compose.yml logs -f worker

# Check Bull Board for job status
open http://localhost:3100

# Verify Redis connection
docker compose -f deploy/compose/docker-compose.yml exec worker bun --no-env-file scripts/worker-healthcheck.ts && echo 'Redis reachable'
```
