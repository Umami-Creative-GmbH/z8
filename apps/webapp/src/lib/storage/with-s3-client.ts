import { S3Client } from "@aws-sdk/client-s3";

/** The credentials and endpoint of one storage target, as one tenant's configuration resolves them. */
export interface S3ClientConfig {
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	endpoint?: string | null;
	forcePathStyle?: boolean;
}

/**
 * Runs `fn` with a client built from `config` alone, then destroys it so its sockets
 * close. Every call gets its own client: a tenant's credentials come from its own
 * configuration each time, so no client, and no credential, outlives the call or
 * reaches another tenant.
 */
export async function withS3Client<T>(
	config: S3ClientConfig,
	fn: (client: S3Client) => Promise<T>,
): Promise<T> {
	const client = new S3Client({
		endpoint: config.endpoint || undefined,
		region: config.region,
		credentials: {
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
		},
		forcePathStyle: config.forcePathStyle ?? !!config.endpoint,
	});
	try {
		return await fn(client);
	} finally {
		client.destroy();
	}
}
