import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// Set the Node.js default as well as the validated value; browsers keep their own timezone.
if (typeof window === "undefined") {
	process.env.TZ ||= "UTC";
}

const skipEnvValidation =
	process.env.SKIP_ENV_VALIDATION === "1" ||
	process.env.SKIP_ENV_VALIDATION === "true" ||
	process.env.CI === "true";

const optionalEnv = (value: string | undefined) => (value === "" ? undefined : value);

const MAX_TIMEOUT_MS = 2_147_483_647;
const MIN_TUS_MULTIPART_PART_SIZE_BYTES = 5_242_880;
const MAX_TUS_MULTIPART_PART_SIZE_BYTES = 5_368_709_120;

const positiveDecimalIntegerString = z
	.string()
	.regex(/^\d+$/, "must be a positive decimal integer")
	.refine((value) => Number.isSafeInteger(Number(value)), "must be a safe integer")
	.refine((value) => Number(value) > 0, "must be greater than zero");

const positiveMillisecondString = positiveDecimalIntegerString.refine(
	(value) => Number(value) <= MAX_TIMEOUT_MS,
	`must not exceed ${MAX_TIMEOUT_MS} milliseconds`,
);

const tusMultipartPartSizeString = positiveDecimalIntegerString.refine((value) => {
	const bytes = Number(value);
	return bytes >= MIN_TUS_MULTIPART_PART_SIZE_BYTES && bytes <= MAX_TUS_MULTIPART_PART_SIZE_BYTES;
}, `must be between ${MIN_TUS_MULTIPART_PART_SIZE_BYTES} and ${MAX_TUS_MULTIPART_PART_SIZE_BYTES} bytes`);

const nonNegativeDecimalIntegerList = z
	.string()
	.regex(/^\d+(,\d+)*$/, "must be a comma-separated list of non-negative decimal integers")
	.refine(
		(value) =>
			value
				.split(",")
				.every((entry) => Number.isSafeInteger(Number(entry)) && Number(entry) <= MAX_TIMEOUT_MS),
		`entries must be safe integers no greater than ${MAX_TIMEOUT_MS}`,
	);

const parsedEnv = createEnv({
	server: {
		APP_URL: z.url().optional(),
		BETTER_AUTH_SECRET: z.string().min(32),
		BETTER_AUTH_SECRETS: z.string().optional(),
		BETTER_AUTH_URL: z.url().optional(),
		SCIM_CREDENTIAL_HASH_SECRET: z.string().min(32),
		SSO_TRUSTED_ORIGINS: z.string().optional(),

		// Secret store provider
		SECRET_STORE_PROVIDER: z.enum(["vault", "scaleway"]).default("vault"),

		// DATABASE_URL: z.string().url(), // Not used, using individual vars
		// Postgres connection details
		POSTGRES_HOST: z.string().optional(),
		POSTGRES_PORT: z.string().optional(),
		POSTGRES_DB: z.string().optional(),
		POSTGRES_USER: z.string().optional(),
		POSTGRES_PASSWORD: z.string().optional(),
		POSTGRES_SSL_MODE: z
			.enum(["disable", "prefer", "require", "verify-ca", "verify-full"])
			.default("disable"),
		POSTGRES_SSL_CA_CERT: z.string().optional(),
		POSTGRES_SSL_ROOT_CERT_PATH: z.string().optional(),
		POSTGRES_POOL_MAX: z.string().optional(),
		POSTGRES_POOL_MIN: z.string().optional(),
		POSTGRES_POOL_ACQUISITION_TIMEOUT_MS: positiveMillisecondString.default("10000"),
		PGOPTIONS: z.string().optional(),

		// Redis-compatible cache and queue backend
		REDIS_HOST: z.string().optional(),
		REDIS_PORT: z.string().optional(),
		REDIS_USERNAME: z.string().optional(),
		REDIS_PASSWORD: z.string().optional(),
		REDIS_TLS: z.enum(["true", "false"]).default("false"),
		REDIS_CA_CERT: z.string().optional(),
		REDIS_COMMAND_TIMEOUT_MS: z
			.string()
			.regex(/^\d+$/, "REDIS_COMMAND_TIMEOUT_MS must be a positive integer")
			.refine((value) => Number(value) > 0, "REDIS_COMMAND_TIMEOUT_MS must be greater than zero")
			.default("2000"),
		QUEUE_HEALTH_TIMEOUT_MS: positiveMillisecondString.default("1000"),
		QUEUE_JOB_ATTEMPTS: positiveDecimalIntegerString.default("3"),
		QUEUE_JOB_BACKOFF_DELAY_MS: positiveMillisecondString.default("1000"),
		QUEUE_COMPLETED_JOB_RETENTION_COUNT: positiveDecimalIntegerString.default("100"),
		QUEUE_COMPLETED_JOB_RETENTION_SECONDS: positiveDecimalIntegerString.default("86400"),
		QUEUE_FAILED_JOB_RETENTION_COUNT: positiveDecimalIntegerString.default("500"),
		QUEUE_FAILED_JOB_RETENTION_SECONDS: positiveDecimalIntegerString.default("604800"),
		REDIS_MAX_RECONNECT_ATTEMPTS: positiveDecimalIntegerString.default("8"),
		REDIS_LOG_THROTTLE_MS: positiveMillisecondString.default("30000"),
		REDIS_MAX_RETRIES_PER_REQUEST: positiveDecimalIntegerString.default("1"),
		REDIS_RECONNECT_BASE_DELAY_MS: positiveMillisecondString.default("100"),
		REDIS_RECONNECT_MAX_DELAY_MS: positiveMillisecondString.default("2000"),
		REDIS_HEALTH_TIMEOUT_MS: positiveMillisecondString.default("1000"),
		SMTP_CONNECTION_TIMEOUT_MS: positiveMillisecondString.default("10000"),
		SMTP_GREETING_TIMEOUT_MS: positiveMillisecondString.default("10000"),
		SMTP_SOCKET_TIMEOUT_MS: positiveMillisecondString.default("30000"),
		TURNSTILE_TIMEOUT_MS: positiveMillisecondString.default("5000"),
		WEBHOOK_RETRY_DELAYS_MS: nonNegativeDecimalIntegerList.default(
			"0,1000,5000,30000,120000,600000",
		),
		WEBHOOK_MAX_ATTEMPTS: positiveDecimalIntegerString.default("6"),
		WEBHOOK_TIMEOUT_MS: positiveMillisecondString.default("30000"),
		WEBHOOK_MAX_RESPONSE_BODY_LENGTH: positiveDecimalIntegerString.default("10240"),
		WORK_BALANCE_JOB_BATCH_LIMIT: positiveDecimalIntegerString.default("1000"),
		CLOCKODO_IMPORT_QUERY_CHUNK_SIZE: positiveDecimalIntegerString.default("500"),
		CLOCKODO_IMPORT_CONCURRENCY: positiveDecimalIntegerString.default("4"),
		EXPORT_FETCH_BATCH_SIZE: positiveDecimalIntegerString.default("1000"),
		TUS_MAX_UPLOAD_SIZE_BYTES: positiveDecimalIntegerString.default("10485760"),
		IMAGE_MAX_UPLOAD_SIZE_BYTES: positiveDecimalIntegerString.default("10485760"),
		TRAVEL_EXPENSE_MAX_UPLOAD_SIZE_BYTES: positiveDecimalIntegerString.default("10485760"),
		TUS_MULTIPART_PART_SIZE_BYTES: tusMultipartPartSizeString.default("8388608"),
		JOB_EXECUTION_RETENTION_DAYS: positiveDecimalIntegerString.default("90"),
		DOMAIN_CACHE_TTL_SECONDS: positiveDecimalIntegerString.default("300"),
		SECRET_STORE_STATUS_CACHE_TTL_SECONDS: positiveDecimalIntegerString.default("86400"),

		// Public AWS S3 / Object Storage (REQUIRED)
		// S3-compatible storage is required for public file uploads
		// Use RustFS (included in docker-compose) or external provider (AWS S3, Cloudflare R2, MinIO)
		S3_PUBLIC_BUCKET: z.string().min(1, "S3_PUBLIC_BUCKET is required"),
		S3_PUBLIC_ACCESS_KEY_ID: z.string().min(1, "S3_PUBLIC_ACCESS_KEY_ID is required"),
		S3_PUBLIC_SECRET_ACCESS_KEY: z.string().min(1, "S3_PUBLIC_SECRET_ACCESS_KEY is required"),
		S3_PUBLIC_ENDPOINT: z.url("S3_PUBLIC_ENDPOINT must be a valid URL"),
		S3_PUBLIC_REGION: z.string().default("us-east-1"),
		S3_PUBLIC_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("true"),
		S3_PUBLIC_URL: z.url("S3_PUBLIC_URL must be a valid URL"),

		// Private AWS S3 / Object Storage for exports and audit artifacts
		S3_PRIVATE_BUCKET: z.string().optional(),
		S3_PRIVATE_ACCESS_KEY_ID: z.string().optional(),
		S3_PRIVATE_SECRET_ACCESS_KEY: z.string().optional(),
		S3_PRIVATE_ENDPOINT: z.url("S3_PRIVATE_ENDPOINT must be a valid URL").optional(),
		S3_PRIVATE_REGION: z.string().default("us-east-1"),
		S3_PRIVATE_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("true"),
		S3_PRIVATE_PRESIGNED_URL_TTL_SECONDS: z.string().default("900"),

		// Worker / Jobs
		ENABLE_CRON_JOBS: z.string().optional(),
		RETIRE_LEGACY_ESCALATION_SCHEDULERS: z.enum(["true", "false"]).optional(),
		TELEMETRY_ENABLED: z.enum(["true", "false"]).default("true"),
		// The license the operator declares for this installation; see lib/installation.ts.
		LICENSE_TYPE: z.enum(["community", "enterprise"]).default("community"),
		WORKER_CONCURRENCY: z.string().optional(),
		CRON_SECRET: z.string().min(1).optional(),

		// Vault
		VAULT_ADDR: z.string().optional(),
		VAULT_TOKEN: z.string().optional(),

		// Scaleway Key Manager
		SCALEWAY_ACCESS_KEY: z.string().optional(),
		SCALEWAY_SECRET_KEY: z.string().optional(),
		SCALEWAY_PROJECT_ID: z.string().optional(),
		SCALEWAY_REGION: z.enum(["fr-par", "nl-ams", "pl-waw"]).default("fr-par"),
		SCALEWAY_KEY_MANAGER_API_URL: z.url().default("https://api.scaleway.com"),

		// Tolgee (Server side)
		TOLGEE_PROJECT_ID: z.string().optional(),
		TOLGEE_API_KEY: z.string().optional(),
		TOLGEE_API_URL: z.string().optional(),

		// Email / SMTP (System-level fallback - used if org has no email config)
		// If configured, SMTP becomes fallback after Resend
		// Organization-specific email configs always take precedence over these system defaults
		// Email provider for system-level fallback. Organization configs take precedence.
		EMAIL_PROVIDER: z.enum(["smtp", "resend"]).optional(),
		SMTP_HOST: z.string().optional(),
		SMTP_PORT: z.string().optional(),
		SMTP_USERNAME: z.string().optional(),
		SMTP_PASSWORD: z.string().optional(),
		SMTP_SECURE: z.enum(["true", "false"]).optional(),
		SMTP_REQUIRE_TLS: z.enum(["true", "false"]).optional(),
		SMTP_IP_MODE: z.enum(["auto", "ipv4", "ipv6"]).optional(),
		SMTP_FROM_EMAIL: z.email().optional(),
		SMTP_FROM_NAME: z.string().optional(),

		NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
		TZ: z.string().default("UTC"),
		NEXT_PHASE: z.string().optional(),
		npm_lifecycle_event: z.string().optional(),
		npm_package_version: z.string().optional(),
		CI: z.string().optional(),
		VITEST: z.string().optional(),
		LOG_LEVEL: z.string().optional(),
		OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),

		// Security headers
		SECURITY_HSTS_PRELOAD: z.enum(["true", "false"]).optional(),

		// Dedicated/private deployment controls
		DISABLE_ORGANIZATION_CREATION: z.enum(["true", "false"]).default("false"),

		// Rate limiting
		RATE_LIMIT_DISABLED: z.enum(["true", "false"]).optional(),
		RATE_LIMIT_AUTH: z.string().optional(), // format: "requests/seconds" e.g. "10/60"
		RATE_LIMIT_SIGNUP: z.string().optional(),
		RATE_LIMIT_PASSWORD_RESET: z.string().optional(),
		RATE_LIMIT_API: z.string().optional(),
		RATE_LIMIT_EXPORT: z.string().optional(),

		// Domain configuration (server-side only for runtime flexibility)
		MAIN_DOMAIN: z.string().optional(),
		PLATFORM_DOMAIN: z.string().optional(),

		// Social OAuth - Global/fallback credentials (optional, orgs can configure their own)
		GOOGLE_CLIENT_ID: z.string().optional(),
		GOOGLE_CLIENT_SECRET: z.string().optional(),
		GITHUB_CLIENT_ID: z.string().optional(),
		GITHUB_CLIENT_SECRET: z.string().optional(),
		LINKEDIN_CLIENT_ID: z.string().optional(),
		LINKEDIN_CLIENT_SECRET: z.string().optional(),
		APPLE_CLIENT_ID: z.string().optional(),
		APPLE_CLIENT_SECRET: z.string().optional(),
		PASSKEY_RP_ID: z.string().optional(),

		// Calendar Sync OAuth (separate from social login - different scopes)
		CALENDAR_GOOGLE_CLIENT_ID: z.string().optional(),
		CALENDAR_GOOGLE_CLIENT_SECRET: z.string().optional(),
		CALENDAR_MICROSOFT_CLIENT_ID: z.string().optional(),
		CALENDAR_MICROSOFT_CLIENT_SECRET: z.string().optional(),

		// Cloudflare Turnstile (optional - disables captcha if not set)
		TURNSTILE_SITE_KEY: z.string().optional(),
		TURNSTILE_SECRET_KEY: z.string().optional(),

		// Billing / Stripe (SaaS mode only - disabled for self-hosted)
		BILLING_ENABLED: z.enum(["true", "false"]).optional().default("false"),
		WORK_POLICY_VERSIONING_ENABLED: z.enum(["true", "false"]).optional().default("false"),
		STRIPE_SECRET_KEY: z.string().optional(),
		STRIPE_WEBHOOK_SECRET: z.string().optional(),
		STRIPE_PRICE_MONTHLY_ID: z.string().optional(),
		STRIPE_PRICE_YEARLY_ID: z.string().optional(),
		// Kiosk seats (#886) exist only when both are set. Set them on webapp AND worker together:
		// mismatched config flips subscriptions between split and all-full seats every hour.
		STRIPE_PRICE_KIOSK_MONTHLY_ID: z.string().optional(),
		STRIPE_PRICE_KIOSK_YEARLY_ID: z.string().optional(),

		AUDIT_SERVICE: z.string().optional(),
		AUDIT_ENDPOINT: z.string().optional(),
		AUDIT_API_KEY: z.string().optional(),
		SLACK_CLIENT_ID: z.string().optional(),
		SLACK_CLIENT_SECRET: z.string().optional(),
		SLACK_SIGNING_SECRET: z.string().optional(),
		MICROSOFT_APP_ID: z.string().optional(),
		MICROSOFT_APP_PASSWORD: z.string().optional(),
		MICROSOFT_APP_TYPE: z.enum(["MultiTenant", "SingleTenant"]).optional(),
		VAPID_PUBLIC_KEY: z.string().optional(),
		VAPID_PRIVATE_KEY: z.string().optional(),
		VAPID_SUBJECT: z.string().optional(),
		// Native push for the store app (#843): a Firebase service account with
		// the Cloud Messaging API. Without all three, native push is off.
		FCM_PROJECT_ID: z.string().optional(),
		FCM_CLIENT_EMAIL: z.string().optional(),
		// PEM private key; "\n" escapes are accepted.
		FCM_PRIVATE_KEY: z.string().optional(),
		RESEND_API_KEY: z.string().optional(),
		EMAIL_FROM: z.string().optional(),

		// Store app listings for the "Get the app" banner (#847). Unset = no banner on that platform.
		STORE_APP_IOS_URL: z.url({ protocol: /^https$/ }).optional(),
		STORE_APP_ANDROID_URL: z.url({ protocol: /^https$/ }).optional(),
	},
	client: {
		NEXT_PUBLIC_APP_URL: z.url().optional(),
		NEXT_PUBLIC_BUILD_HASH: z.string().optional(),
		NEXT_PUBLIC_TOLGEE_API_KEY: z.string().optional(),
		NEXT_PUBLIC_TOLGEE_API_URL: z.url().optional(),
		NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: z.string().optional(),
		NEXT_PUBLIC_POSTHOG_HOST: z.url().optional().default("https://eu.i.posthog.com"),
	},
	runtimeEnv: {
		APP_URL: process.env.APP_URL,

		// DATABASE_URL: process.env.DATABASE_URL,
		POSTGRES_HOST: process.env.POSTGRES_HOST,
		POSTGRES_PORT: process.env.POSTGRES_PORT,
		POSTGRES_DB: process.env.POSTGRES_DB,
		POSTGRES_USER: process.env.POSTGRES_USER,
		POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD,
		POSTGRES_SSL_MODE: process.env.POSTGRES_SSL_MODE,
		POSTGRES_SSL_CA_CERT: process.env.POSTGRES_SSL_CA_CERT,
		POSTGRES_SSL_ROOT_CERT_PATH: process.env.POSTGRES_SSL_ROOT_CERT_PATH,
		POSTGRES_POOL_MAX: process.env.POSTGRES_POOL_MAX,
		POSTGRES_POOL_MIN: process.env.POSTGRES_POOL_MIN,
		POSTGRES_POOL_ACQUISITION_TIMEOUT_MS:
			optionalEnv(process.env.POSTGRES_POOL_ACQUISITION_TIMEOUT_MS) ?? "10000",
		PGOPTIONS: process.env.PGOPTIONS,

		BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
		BETTER_AUTH_SECRETS: process.env.BETTER_AUTH_SECRETS,
		BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
		SCIM_CREDENTIAL_HASH_SECRET: process.env.SCIM_CREDENTIAL_HASH_SECRET,
		SSO_TRUSTED_ORIGINS: process.env.SSO_TRUSTED_ORIGINS,
		SECRET_STORE_PROVIDER: process.env.SECRET_STORE_PROVIDER ?? "vault",
		REDIS_HOST: process.env.REDIS_HOST,
		REDIS_PORT: process.env.REDIS_PORT,
		REDIS_USERNAME: process.env.REDIS_USERNAME,
		REDIS_PASSWORD: process.env.REDIS_PASSWORD,
		REDIS_TLS: process.env.REDIS_TLS ?? "false",
		REDIS_CA_CERT: process.env.REDIS_CA_CERT,
		REDIS_COMMAND_TIMEOUT_MS: process.env.REDIS_COMMAND_TIMEOUT_MS,
		QUEUE_HEALTH_TIMEOUT_MS: optionalEnv(process.env.QUEUE_HEALTH_TIMEOUT_MS) ?? "1000",
		QUEUE_JOB_ATTEMPTS: optionalEnv(process.env.QUEUE_JOB_ATTEMPTS) ?? "3",
		QUEUE_JOB_BACKOFF_DELAY_MS: optionalEnv(process.env.QUEUE_JOB_BACKOFF_DELAY_MS) ?? "1000",
		QUEUE_COMPLETED_JOB_RETENTION_COUNT:
			optionalEnv(process.env.QUEUE_COMPLETED_JOB_RETENTION_COUNT) ?? "100",
		QUEUE_COMPLETED_JOB_RETENTION_SECONDS:
			optionalEnv(process.env.QUEUE_COMPLETED_JOB_RETENTION_SECONDS) ?? "86400",
		QUEUE_FAILED_JOB_RETENTION_COUNT:
			optionalEnv(process.env.QUEUE_FAILED_JOB_RETENTION_COUNT) ?? "500",
		QUEUE_FAILED_JOB_RETENTION_SECONDS:
			optionalEnv(process.env.QUEUE_FAILED_JOB_RETENTION_SECONDS) ?? "604800",
		REDIS_MAX_RECONNECT_ATTEMPTS: optionalEnv(process.env.REDIS_MAX_RECONNECT_ATTEMPTS) ?? "8",
		REDIS_LOG_THROTTLE_MS: optionalEnv(process.env.REDIS_LOG_THROTTLE_MS) ?? "30000",
		REDIS_MAX_RETRIES_PER_REQUEST: optionalEnv(process.env.REDIS_MAX_RETRIES_PER_REQUEST) ?? "1",
		REDIS_RECONNECT_BASE_DELAY_MS: optionalEnv(process.env.REDIS_RECONNECT_BASE_DELAY_MS) ?? "100",
		REDIS_RECONNECT_MAX_DELAY_MS: optionalEnv(process.env.REDIS_RECONNECT_MAX_DELAY_MS) ?? "2000",
		REDIS_HEALTH_TIMEOUT_MS: optionalEnv(process.env.REDIS_HEALTH_TIMEOUT_MS) ?? "1000",
		SMTP_CONNECTION_TIMEOUT_MS: optionalEnv(process.env.SMTP_CONNECTION_TIMEOUT_MS) ?? "10000",
		SMTP_GREETING_TIMEOUT_MS: optionalEnv(process.env.SMTP_GREETING_TIMEOUT_MS) ?? "10000",
		SMTP_SOCKET_TIMEOUT_MS: optionalEnv(process.env.SMTP_SOCKET_TIMEOUT_MS) ?? "30000",
		TURNSTILE_TIMEOUT_MS: optionalEnv(process.env.TURNSTILE_TIMEOUT_MS) ?? "5000",
		WEBHOOK_RETRY_DELAYS_MS:
			optionalEnv(process.env.WEBHOOK_RETRY_DELAYS_MS) ?? "0,1000,5000,30000,120000,600000",
		WEBHOOK_MAX_ATTEMPTS: optionalEnv(process.env.WEBHOOK_MAX_ATTEMPTS) ?? "6",
		WEBHOOK_TIMEOUT_MS: optionalEnv(process.env.WEBHOOK_TIMEOUT_MS) ?? "30000",
		WEBHOOK_MAX_RESPONSE_BODY_LENGTH:
			optionalEnv(process.env.WEBHOOK_MAX_RESPONSE_BODY_LENGTH) ?? "10240",
		WORK_BALANCE_JOB_BATCH_LIMIT: optionalEnv(process.env.WORK_BALANCE_JOB_BATCH_LIMIT) ?? "1000",
		CLOCKODO_IMPORT_QUERY_CHUNK_SIZE:
			optionalEnv(process.env.CLOCKODO_IMPORT_QUERY_CHUNK_SIZE) ?? "500",
		CLOCKODO_IMPORT_CONCURRENCY: optionalEnv(process.env.CLOCKODO_IMPORT_CONCURRENCY) ?? "4",
		EXPORT_FETCH_BATCH_SIZE: optionalEnv(process.env.EXPORT_FETCH_BATCH_SIZE) ?? "1000",
		TUS_MAX_UPLOAD_SIZE_BYTES: optionalEnv(process.env.TUS_MAX_UPLOAD_SIZE_BYTES) ?? "10485760",
		IMAGE_MAX_UPLOAD_SIZE_BYTES: optionalEnv(process.env.IMAGE_MAX_UPLOAD_SIZE_BYTES) ?? "10485760",
		TRAVEL_EXPENSE_MAX_UPLOAD_SIZE_BYTES:
			optionalEnv(process.env.TRAVEL_EXPENSE_MAX_UPLOAD_SIZE_BYTES) ?? "10485760",
		TUS_MULTIPART_PART_SIZE_BYTES:
			optionalEnv(process.env.TUS_MULTIPART_PART_SIZE_BYTES) ?? "8388608",
		JOB_EXECUTION_RETENTION_DAYS: optionalEnv(process.env.JOB_EXECUTION_RETENTION_DAYS) ?? "90",
		DOMAIN_CACHE_TTL_SECONDS: optionalEnv(process.env.DOMAIN_CACHE_TTL_SECONDS) ?? "300",
		SECRET_STORE_STATUS_CACHE_TTL_SECONDS:
			optionalEnv(process.env.SECRET_STORE_STATUS_CACHE_TTL_SECONDS) ?? "86400",

		S3_PUBLIC_BUCKET: process.env.S3_PUBLIC_BUCKET,
		S3_PUBLIC_ACCESS_KEY_ID: process.env.S3_PUBLIC_ACCESS_KEY_ID,
		S3_PUBLIC_SECRET_ACCESS_KEY: process.env.S3_PUBLIC_SECRET_ACCESS_KEY,
		S3_PUBLIC_ENDPOINT: process.env.S3_PUBLIC_ENDPOINT,
		S3_PUBLIC_REGION: process.env.S3_PUBLIC_REGION,
		S3_PUBLIC_FORCE_PATH_STYLE: process.env.S3_PUBLIC_FORCE_PATH_STYLE,
		S3_PUBLIC_URL: process.env.S3_PUBLIC_URL,
		S3_PRIVATE_BUCKET: process.env.S3_PRIVATE_BUCKET,
		S3_PRIVATE_ACCESS_KEY_ID: process.env.S3_PRIVATE_ACCESS_KEY_ID,
		S3_PRIVATE_SECRET_ACCESS_KEY: process.env.S3_PRIVATE_SECRET_ACCESS_KEY,
		S3_PRIVATE_ENDPOINT: process.env.S3_PRIVATE_ENDPOINT,
		S3_PRIVATE_REGION: process.env.S3_PRIVATE_REGION,
		S3_PRIVATE_FORCE_PATH_STYLE: process.env.S3_PRIVATE_FORCE_PATH_STYLE,
		S3_PRIVATE_PRESIGNED_URL_TTL_SECONDS: process.env.S3_PRIVATE_PRESIGNED_URL_TTL_SECONDS,

		ENABLE_CRON_JOBS: process.env.ENABLE_CRON_JOBS,
		RETIRE_LEGACY_ESCALATION_SCHEDULERS: process.env.RETIRE_LEGACY_ESCALATION_SCHEDULERS,
		TELEMETRY_ENABLED: process.env.TELEMETRY_ENABLED,
		LICENSE_TYPE: process.env.LICENSE_TYPE,
		WORKER_CONCURRENCY: process.env.WORKER_CONCURRENCY,
		CRON_SECRET: process.env.CRON_SECRET,
		VAULT_ADDR: process.env.VAULT_ADDR,
		VAULT_TOKEN: process.env.VAULT_TOKEN,
		SCALEWAY_ACCESS_KEY: process.env.SCALEWAY_ACCESS_KEY,
		SCALEWAY_SECRET_KEY: process.env.SCALEWAY_SECRET_KEY,
		SCALEWAY_PROJECT_ID: process.env.SCALEWAY_PROJECT_ID,
		SCALEWAY_REGION: process.env.SCALEWAY_REGION ?? "fr-par",
		SCALEWAY_KEY_MANAGER_API_URL:
			process.env.SCALEWAY_KEY_MANAGER_API_URL ?? "https://api.scaleway.com",
		TOLGEE_PROJECT_ID: process.env.TOLGEE_PROJECT_ID,
		TOLGEE_API_KEY: process.env.TOLGEE_API_KEY,
		TOLGEE_API_URL: process.env.TOLGEE_API_URL,
		EMAIL_PROVIDER: optionalEnv(process.env.EMAIL_PROVIDER),
		SMTP_HOST: process.env.SMTP_HOST,
		SMTP_PORT: process.env.SMTP_PORT,
		SMTP_USERNAME: process.env.SMTP_USERNAME,
		SMTP_PASSWORD: process.env.SMTP_PASSWORD,
		SMTP_SECURE: optionalEnv(process.env.SMTP_SECURE),
		SMTP_REQUIRE_TLS: optionalEnv(process.env.SMTP_REQUIRE_TLS),
		SMTP_IP_MODE: optionalEnv(process.env.SMTP_IP_MODE),
		SMTP_FROM_EMAIL: optionalEnv(process.env.SMTP_FROM_EMAIL),
		SMTP_FROM_NAME: process.env.SMTP_FROM_NAME,
		NODE_ENV: process.env.NODE_ENV,
		TZ: optionalEnv(process.env.TZ) ?? "UTC",
		NEXT_PHASE: process.env.NEXT_PHASE,
		npm_lifecycle_event: process.env.npm_lifecycle_event,
		npm_package_version: process.env.npm_package_version,
		CI: process.env.CI,
		VITEST: process.env.VITEST,
		LOG_LEVEL: process.env.LOG_LEVEL,
		OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
		SECURITY_HSTS_PRELOAD: process.env.SECURITY_HSTS_PRELOAD,
		DISABLE_ORGANIZATION_CREATION: process.env.DISABLE_ORGANIZATION_CREATION,
		RATE_LIMIT_DISABLED: process.env.RATE_LIMIT_DISABLED,
		RATE_LIMIT_AUTH: process.env.RATE_LIMIT_AUTH,
		RATE_LIMIT_SIGNUP: process.env.RATE_LIMIT_SIGNUP,
		RATE_LIMIT_PASSWORD_RESET: process.env.RATE_LIMIT_PASSWORD_RESET,
		RATE_LIMIT_API: process.env.RATE_LIMIT_API,
		RATE_LIMIT_EXPORT: process.env.RATE_LIMIT_EXPORT,
		NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
		NEXT_PUBLIC_BUILD_HASH: process.env.NEXT_PUBLIC_BUILD_HASH,
		MAIN_DOMAIN: process.env.MAIN_DOMAIN,
		PLATFORM_DOMAIN: process.env.PLATFORM_DOMAIN,
		NEXT_PUBLIC_TOLGEE_API_KEY: process.env.NEXT_PUBLIC_TOLGEE_API_KEY,
		NEXT_PUBLIC_TOLGEE_API_URL: process.env.NEXT_PUBLIC_TOLGEE_API_URL,
		NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN,
		NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
		GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
		GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
		GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
		GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
		LINKEDIN_CLIENT_ID: process.env.LINKEDIN_CLIENT_ID,
		LINKEDIN_CLIENT_SECRET: process.env.LINKEDIN_CLIENT_SECRET,
		APPLE_CLIENT_ID: process.env.APPLE_CLIENT_ID,
		APPLE_CLIENT_SECRET: process.env.APPLE_CLIENT_SECRET,
		PASSKEY_RP_ID: process.env.PASSKEY_RP_ID,
		CALENDAR_GOOGLE_CLIENT_ID: process.env.CALENDAR_GOOGLE_CLIENT_ID,
		CALENDAR_GOOGLE_CLIENT_SECRET: process.env.CALENDAR_GOOGLE_CLIENT_SECRET,
		CALENDAR_MICROSOFT_CLIENT_ID: process.env.CALENDAR_MICROSOFT_CLIENT_ID,
		CALENDAR_MICROSOFT_CLIENT_SECRET: process.env.CALENDAR_MICROSOFT_CLIENT_SECRET,
		TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
		TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
		BILLING_ENABLED: process.env.BILLING_ENABLED,
		WORK_POLICY_VERSIONING_ENABLED: process.env.WORK_POLICY_VERSIONING_ENABLED,
		STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
		STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
		STRIPE_PRICE_MONTHLY_ID: process.env.STRIPE_PRICE_MONTHLY_ID,
		STRIPE_PRICE_YEARLY_ID: process.env.STRIPE_PRICE_YEARLY_ID,
		STRIPE_PRICE_KIOSK_MONTHLY_ID: process.env.STRIPE_PRICE_KIOSK_MONTHLY_ID,
		STRIPE_PRICE_KIOSK_YEARLY_ID: process.env.STRIPE_PRICE_KIOSK_YEARLY_ID,
		AUDIT_SERVICE: process.env.AUDIT_SERVICE,
		AUDIT_ENDPOINT: process.env.AUDIT_ENDPOINT,
		AUDIT_API_KEY: process.env.AUDIT_API_KEY,
		SLACK_CLIENT_ID: process.env.SLACK_CLIENT_ID,
		SLACK_CLIENT_SECRET: process.env.SLACK_CLIENT_SECRET,
		SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
		MICROSOFT_APP_ID: process.env.MICROSOFT_APP_ID,
		MICROSOFT_APP_PASSWORD: process.env.MICROSOFT_APP_PASSWORD,
		MICROSOFT_APP_TYPE: process.env.MICROSOFT_APP_TYPE,
		VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
		VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
		VAPID_SUBJECT: process.env.VAPID_SUBJECT,
		FCM_PROJECT_ID: process.env.FCM_PROJECT_ID,
		FCM_CLIENT_EMAIL: process.env.FCM_CLIENT_EMAIL,
		FCM_PRIVATE_KEY: process.env.FCM_PRIVATE_KEY,
		RESEND_API_KEY: process.env.RESEND_API_KEY,
		EMAIL_FROM: process.env.EMAIL_FROM,
		STORE_APP_IOS_URL: process.env.STORE_APP_IOS_URL,
		STORE_APP_ANDROID_URL: process.env.STORE_APP_ANDROID_URL,
	},
	createFinalSchema: (shape) =>
		z.object(shape).superRefine((env, ctx) => {
			const matchesRotatedAuthSecret = env.BETTER_AUTH_SECRETS?.split(",").some((entry) => {
				const [versionRaw, ...valueParts] = entry.trim().split(":");
				const version = Number(versionRaw);
				const value = valueParts.join(":").trim();

				return (
					Number.isInteger(version) &&
					version > 0 &&
					value.length >= 32 &&
					value === env.SCIM_CREDENTIAL_HASH_SECRET
				);
			});

			if (
				env.SCIM_CREDENTIAL_HASH_SECRET &&
				(env.SCIM_CREDENTIAL_HASH_SECRET === env.BETTER_AUTH_SECRET || matchesRotatedAuthSecret)
			) {
				ctx.addIssue({
					code: "custom",
					path: ["SCIM_CREDENTIAL_HASH_SECRET"],
					message: "must be independent from all Better Auth secrets",
				});
			}

			if (env.SECRET_STORE_PROVIDER === "scaleway") {
				const missingScalewayEnvVars = [
					"SCALEWAY_ACCESS_KEY",
					"SCALEWAY_SECRET_KEY",
					"SCALEWAY_PROJECT_ID",
				] as const;

				for (const key of missingScalewayEnvVars) {
					if (!env[key]) {
						ctx.addIssue({
							code: "custom",
							path: [key],
							message: `${key} is required when SECRET_STORE_PROVIDER=scaleway`,
						});
					}
				}
			}

			if (
				env.WEBHOOK_MAX_ATTEMPTS &&
				env.WEBHOOK_RETRY_DELAYS_MS &&
				Number(env.WEBHOOK_MAX_ATTEMPTS) > env.WEBHOOK_RETRY_DELAYS_MS.split(",").length
			) {
				ctx.addIssue({
					code: "custom",
					path: ["WEBHOOK_MAX_ATTEMPTS"],
					message: "WEBHOOK_MAX_ATTEMPTS cannot exceed the number of webhook retry delays",
				});
			}
		}),
	skipValidation: skipEnvValidation,
	emptyStringAsUndefined: true,
	onValidationError: (issues) => {
		console.error("❌ Invalid environment variables:");
		for (const issue of issues) {
			console.error(`   - ${issue.path?.join(".") ?? "unknown"}: ${issue.message}`);
		}
		process.exit(1);
	},
});

export const env = parsedEnv;
