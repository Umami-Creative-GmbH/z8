import Redis, { type RedisOptions } from "ioredis";
import { createRedisConnectionOptions } from "@/lib/redis-config";

/**
 * The worker's liveness check: can it reach Redis with the settings the queue uses?
 * Docker's HEALTHCHECK and the Kubernetes liveness probe both run
 * `scripts/worker-healthcheck.ts`, which allow it 5 seconds, so connecting and the
 * ping are each bounded below that.
 */
const HEALTHCHECK_TIMEOUT_MS = 2_000;

type HealthcheckClient = Pick<Redis, "ping" | "disconnect" | "on">;

export function workerHealthcheckOptions(env: NodeJS.ProcessEnv): RedisOptions {
	const { REDIS_HOST, REDIS_PORT, REDIS_USERNAME, REDIS_PASSWORD, REDIS_TLS, REDIS_CA_CERT } = env;
	return {
		...createRedisConnectionOptions({
			REDIS_HOST,
			REDIS_PORT,
			REDIS_USERNAME,
			REDIS_PASSWORD,
			REDIS_TLS,
			REDIS_CA_CERT,
		}),
		lazyConnect: false,
		maxRetriesPerRequest: 0,
		retryStrategy: () => null,
		connectTimeout: HEALTHCHECK_TIMEOUT_MS,
		commandTimeout: HEALTHCHECK_TIMEOUT_MS,
	};
}

/** Whether Redis answers a ping. Never throws, and always closes the connection. */
export async function checkWorkerRedis(
	env: NodeJS.ProcessEnv,
	connect: (options: RedisOptions) => HealthcheckClient = (options) => new Redis(options),
): Promise<boolean> {
	const client = connect(workerHealthcheckOptions(env));
	// A failed connection is reported through the ping; without a listener ioredis also logs it.
	client.on("error", () => {});
	try {
		await client.ping();
		return true;
	} catch {
		return false;
	} finally {
		client.disconnect();
	}
}
