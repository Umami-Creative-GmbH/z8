# Kubernetes

This directory will contain Kubernetes manifests and Helm charts for deploying Z8 to Kubernetes clusters.

## Planned Structure

```
k8s/
├── base/              # Base Kustomize manifests
│   ├── deployment.yaml
│   ├── service.yaml
│   └── kustomization.yaml
├── overlays/          # Environment-specific overlays
│   ├── dev/
│   ├── staging/
│   └── production/
└── helm/              # Helm chart (alternative to Kustomize)
    └── z8/
        ├── Chart.yaml
        ├── values.yaml
        └── templates/
```

## Services to Deploy

- **webapp** - Next.js application
- **postgres** - PostgreSQL (or use managed RDS/Cloud SQL). Managed providers that require TLS should use the individual `POSTGRES_*` variables with `POSTGRES_SSL_MODE=verify-full` and either `POSTGRES_SSL_ROOT_CERT_PATH=/path/to/provider-ca.pem` for a mounted CA file or `POSTGRES_SSL_CA_CERT` for inline PEM content.
- **valkey** - Redis-compatible cache
- **vault** - Secrets management (or use cloud-native secrets)
- **workers** - Background job processors

## Runtime Security Context

The reference workloads run the Bun images as they are built: UID/GID `1000`, the image `ENTRYPOINT` (`tini`) and `CMD`, `readOnlyRootFilesystem: true`, and `HOME=/tmp TMPDIR=/tmp` on a `/tmp` `emptyDir`.

`/tmp` is scratch space for Bun and its libraries; the application keeps no files there. The reference `sizeLimit` bounds a runaway writer: `256Mi` for `webapp` and `worker`, `64Mi` for the one-shot `migration` and `db-seed` jobs. A pod that exceeds its limit is evicted, so raise it if a workload starts writing temporary files. An `emptyDir` counts toward the node's ephemeral storage. Production values, and the `cluster-autoscaler.kubernetes.io/safe-to-evict` annotation that keeps off-hours scale-down working with local volumes, are set in `z8-infra`.
