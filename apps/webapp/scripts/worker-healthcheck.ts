// Worker liveness check for Docker's HEALTHCHECK and the Kubernetes liveness probe:
// `bun scripts/worker-healthcheck.ts` exits 0 when Redis answers a ping, 1 otherwise.
// Reads the canonical REDIS_* settings (REDIS_HOST, REDIS_PORT, optional REDIS_USERNAME,
// REDIS_PASSWORD, REDIS_TLS, REDIS_CA_CERT).
import { checkWorkerRedis } from "@/lib/worker-healthcheck";

process.exit((await checkWorkerRedis(process.env)) ? 0 : 1);
