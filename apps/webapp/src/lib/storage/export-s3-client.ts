import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CopyObjectCommand,
	CreateMultipartUploadCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListBucketsCommand,
	ListObjectVersionsCommand,
	PutObjectCommand,
	type S3Client,
	UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { eq } from "drizzle-orm";
import { db, exportStorageConfig } from "@/db";
import { env } from "@/env";
import { createLogger } from "@/lib/logger";
import { getOrgSecret } from "@/lib/vault";
import { isMissingObjectError } from "./missing-object";
import { type MultipartUploadPort, uploadStreamInParts } from "./multipart-upload";
import { withS3Client } from "./with-s3-client";

const logger = createLogger("ExportS3Client");

/**
 * S3 storage configuration interface
 */
export interface S3StorageConfig {
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	endpoint?: string | null;
	forcePathStyle?: boolean;
}

/** The lifetime `getPresignedUrl` signs with when no other is passed. */
export function getDefaultPresignedUrlTtlSeconds(): number {
	const parsed = Number.parseInt(env.S3_PRIVATE_PRESIGNED_URL_TTL_SECONDS, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 900;
}

function getPrivateStorageConfig(): S3StorageConfig | null {
	if (
		!env.S3_PRIVATE_BUCKET ||
		!env.S3_PRIVATE_ACCESS_KEY_ID ||
		!env.S3_PRIVATE_SECRET_ACCESS_KEY
	) {
		return null;
	}

	return {
		bucket: env.S3_PRIVATE_BUCKET,
		accessKeyId: env.S3_PRIVATE_ACCESS_KEY_ID,
		secretAccessKey: env.S3_PRIVATE_SECRET_ACCESS_KEY,
		region: env.S3_PRIVATE_REGION,
		endpoint: env.S3_PRIVATE_ENDPOINT,
		forcePathStyle: env.S3_PRIVATE_FORCE_PATH_STYLE === "true",
	};
}

/**
 * Get S3 storage configuration for an organization
 * Non-secret fields from database, secrets from Vault
 */
export async function getStorageConfig(organizationId: string): Promise<S3StorageConfig | null> {
	// Get non-secret config from database
	const config = await db.query.exportStorageConfig.findFirst({
		where: eq(exportStorageConfig.organizationId, organizationId),
	});

	if (!config) {
		return getPrivateStorageConfig();
	}

	// Fetch secrets from Vault
	const [accessKeyId, secretAccessKey] = await Promise.all([
		getOrgSecret(organizationId, "storage/access_key_id"),
		getOrgSecret(organizationId, "storage/secret_access_key"),
	]);

	if (!accessKeyId || !secretAccessKey) {
		logger.warn({ organizationId }, "S3 credentials not found in Vault");
		return null;
	}

	return {
		bucket: config.bucket,
		accessKeyId,
		secretAccessKey,
		region: config.region,
		endpoint: config.endpoint,
		forcePathStyle: !!config.endpoint,
	};
}

/**
 * Check if Export S3 storage is configured for an organization
 */
export async function isExportS3Configured(organizationId?: string): Promise<boolean> {
	if (!organizationId) {
		return false;
	}

	const config = await getStorageConfig(organizationId);
	return !!(config?.bucket && config?.accessKeyId && config?.secretAccessKey);
}

/**
 * Synchronous check for S3 configuration (for UI)
 * Note: This checks if any config exists, actual validation happens async
 */
export function isExportS3ConfiguredSync(): boolean {
	return !!getPrivateStorageConfig();
}

/**
 * Test S3 connection with given credentials
 * Returns true if connection is successful, throws error otherwise
 */
export async function testS3Connection(
	config: S3StorageConfig,
): Promise<{ success: boolean; message: string }> {
	try {
		// Try to list buckets to verify credentials
		const response = await withS3Client(config, (client) =>
			client.send(new ListBucketsCommand({})),
		);

		// Check if the specified bucket exists
		const bucketExists = response.Buckets?.some((b) => b.Name === config.bucket);

		if (!bucketExists) {
			return {
				success: false,
				message: `Bucket "${config.bucket}" not found. Available buckets: ${response.Buckets?.map((b) => b.Name).join(", ") || "none"}`,
			};
		}

		return {
			success: true,
			message: "Connection successful. Bucket verified.",
		};
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : "Unknown error";
		logger.error({ error: errorMessage }, "S3 connection test failed");

		// Provide user-friendly error messages
		if (errorMessage.includes("InvalidAccessKeyId")) {
			return { success: false, message: "Invalid Access Key ID" };
		}
		if (errorMessage.includes("SignatureDoesNotMatch")) {
			return { success: false, message: "Invalid Secret Access Key" };
		}
		if (errorMessage.includes("ENOTFOUND") || errorMessage.includes("getaddrinfo")) {
			return {
				success: false,
				message: "Cannot reach endpoint. Check your endpoint URL.",
			};
		}

		return { success: false, message: `Connection failed: ${errorMessage}` };
	}
}

/**
 * Upload export data to S3
 */
export async function uploadExport(
	organizationId: string,
	key: string,
	data: Buffer | Uint8Array | string,
	contentType = "application/zip",
): Promise<void> {
	await uploadPrivateObject(organizationId, key, data, contentType);
}

export async function uploadPrivateObject(
	organizationId: string,
	key: string,
	data: Buffer | Uint8Array | string,
	contentType: string,
	metadata?: Record<string, string>,
	expectedBucket?: string,
): Promise<{ bucket: string; versionId: string | null }> {
	const config = await getStorageConfig(organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}

	logger.info(
		{
			organizationId,
			key,
			contentType,
			size: typeof data === "string" ? data.length : data.byteLength,
		},
		"Uploading export to S3",
	);

	if (expectedBucket && config.bucket !== expectedBucket)
		throw new Error("Private storage bucket changed before upload");
	const command = new PutObjectCommand({
		Bucket: config.bucket,
		Key: key,
		Body: data,
		ContentType: contentType,
		Metadata: metadata,
	});

	const response = await withS3Client(config, (client) => client.send(command));

	logger.info({ organizationId, key }, "Export uploaded successfully");

	// Versioned buckets report the immutable version of the stored object.
	return { bucket: config.bucket, versionId: response?.VersionId ?? null };
}

/**
 * Stores a stream of unknown length privately without buffering it whole
 * (#1169): a multipart upload of fixed-size parts, or one put for a stream
 * smaller than a part. A failing stream aborts the upload and rethrows.
 */
export async function uploadPrivateObjectStream(
	organizationId: string,
	key: string,
	body: ReadableStream<Uint8Array>,
	contentType: string,
): Promise<{ bucket: string; versionId: string | null }> {
	const config = await getStorageConfig(organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}
	const target = { Bucket: config.bucket, Key: key };
	const { versionId } = await withS3Client(config, (client) =>
		uploadStreamInParts(multipartUploadPort(client, target, contentType), body),
	);
	logger.info({ organizationId, key }, "Streamed private object stored");
	return { bucket: config.bucket, versionId };
}

function multipartUploadPort(
	client: S3Client,
	target: { Bucket: string; Key: string },
	contentType: string,
): MultipartUploadPort {
	return {
		async putObject(data) {
			const response = await client.send(
				new PutObjectCommand({
					...target,
					Body: data,
					ContentType: contentType,
				}),
			);
			return { versionId: response.VersionId ?? null };
		},
		async create() {
			const response = await client.send(
				new CreateMultipartUploadCommand({
					...target,
					ContentType: contentType,
				}),
			);
			if (!response.UploadId) throw new Error("Storage returned no multipart upload id");
			return response.UploadId;
		},
		async uploadPart(uploadId, partNumber, data) {
			const response = await client.send(
				new UploadPartCommand({
					...target,
					UploadId: uploadId,
					PartNumber: partNumber,
					Body: data,
				}),
			);
			if (!response.ETag) throw new Error("Storage returned no part ETag");
			return response.ETag;
		},
		async complete(uploadId, parts) {
			const response = await client.send(
				new CompleteMultipartUploadCommand({
					...target,
					UploadId: uploadId,
					MultipartUpload: {
						Parts: parts.map((part) => ({
							PartNumber: part.partNumber,
							ETag: part.etag,
						})),
					},
				}),
			);
			return { versionId: response.VersionId ?? null };
		},
		async abort(uploadId) {
			await client.send(new AbortMultipartUploadCommand({ ...target, UploadId: uploadId }));
		},
	};
}

/**
 * Copies one recorded private object/version to a new key in the same bucket,
 * server side; the copy keeps the source's bytes, content type and metadata.
 * A recorded bucket that no longer matches the organization's storage
 * configuration is refused.
 */
export async function copyPrivateObject(input: {
	organizationId: string;
	sourceKey: string;
	sourceBucket: string | null;
	sourceVersionId: string | null;
	targetKey: string;
}): Promise<{ bucket: string; versionId: string | null }> {
	const config = await getStorageConfig(input.organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}
	if (input.sourceBucket && input.sourceBucket !== config.bucket) {
		throw new Error("Recorded private object bucket is unavailable");
	}
	const source = `${config.bucket}/${encodeURIComponent(input.sourceKey).replaceAll("%2F", "/")}`;
	const command = new CopyObjectCommand({
		Bucket: config.bucket,
		Key: input.targetKey,
		CopySource: input.sourceVersionId
			? `${source}?versionId=${encodeURIComponent(input.sourceVersionId)}`
			: source,
		MetadataDirective: "COPY",
	});
	const response = await withS3Client(config, (client) => client.send(command));
	return { bucket: config.bucket, versionId: response?.VersionId ?? null };
}

/**
 * Delete one private object. A recorded bucket that no longer matches the
 * organization's storage configuration is refused rather than deleting from
 * the wrong bucket; a recorded version deletes exactly that version.
 */
export async function deletePrivateObject(input: {
	organizationId: string;
	key: string;
	bucket: string | null;
	versionId: string | null;
}): Promise<void> {
	const config = await getStorageConfig(input.organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}
	if (input.bucket && input.bucket !== config.bucket) {
		throw new Error("Private storage bucket changed; object cleanup needs review");
	}

	const command = new DeleteObjectCommand({
		Bucket: config.bucket,
		Key: input.key,
		...(input.versionId ? { VersionId: input.versionId } : {}),
	});
	await withS3Client(config, (client) => client.send(command));
}

/**
 * Whether the recorded private object/version still exists. A missing object
 * is false; any other storage failure is thrown, never read as deleted.
 */
export async function privateObjectExists(input: {
	organizationId: string;
	key: string;
	bucket: string | null;
	versionId: string | null;
}): Promise<boolean> {
	const config = await getStorageConfig(input.organizationId);
	if (!config) throw new Error("S3 storage is not configured for this organization");
	if (input.bucket && input.bucket !== config.bucket)
		throw new Error("Recorded receipt bucket is unavailable");
	const command = new HeadObjectCommand({
		Bucket: config.bucket,
		Key: input.key,
		...(input.versionId ? { VersionId: input.versionId } : {}),
	});
	try {
		await withS3Client(config, (client) => client.send(command));
		return true;
	} catch (error) {
		if (isMissingObjectError(error)) return false;
		throw error;
	}
}

/**
 * Delete every stored version (and delete marker) of one private object, for
 * objects written without a recorded version. A recorded bucket that no
 * longer matches the organization's storage configuration is refused.
 */
export async function deletePrivateObjectVersions(input: {
	organizationId: string;
	key: string;
	bucket: string | null;
}): Promise<void> {
	const config = await getStorageConfig(input.organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}
	if (input.bucket && input.bucket !== config.bucket) {
		throw new Error("Private storage bucket changed; object cleanup needs review");
	}

	await withS3Client(config, (client) =>
		deleteEveryObjectVersion(client, config.bucket, input.key),
	);
}

async function deleteEveryObjectVersion(
	client: S3Client,
	bucket: string,
	key: string,
): Promise<void> {
	let marker: { KeyMarker: string; VersionIdMarker?: string } | undefined;
	do {
		const page = await client.send(
			new ListObjectVersionsCommand({
				Bucket: bucket,
				Prefix: key,
				...marker,
			}),
		);
		// The prefix also matches longer keys; only this exact object goes.
		const versionIds = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].flatMap(
			(version) => (version.Key === key && version.VersionId ? [version.VersionId] : []),
		);
		// Each version is deleted on its own, so the deletes of one page are independent.
		await Promise.all(
			versionIds.map((versionId) =>
				client.send(
					new DeleteObjectCommand({
						Bucket: bucket,
						Key: key,
						VersionId: versionId,
					}),
				),
			),
		);
		marker =
			page.IsTruncated && page.NextKeyMarker
				? {
						KeyMarker: page.NextKeyMarker,
						VersionIdMarker: page.NextVersionIdMarker,
					}
				: undefined;
	} while (marker);
}

/**
 * Delete an export from S3
 */
export async function deleteExport(organizationId: string, key: string): Promise<void> {
	const config = await getStorageConfig(organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}

	logger.info({ organizationId, key }, "Deleting export from S3");

	const command = new DeleteObjectCommand({
		Bucket: config.bucket,
		Key: key,
	});

	await withS3Client(config, (client) => client.send(command));

	logger.info({ organizationId, key }, "Export deleted successfully");
}

/**
 * Check if an export exists in S3
 */
export async function exportExists(organizationId: string, key: string): Promise<boolean> {
	const config = await getStorageConfig(organizationId);
	if (!config) {
		return false;
	}

	try {
		const command = new HeadObjectCommand({
			Bucket: config.bucket,
			Key: key,
		});
		await withS3Client(config, (client) => client.send(command));
		return true;
	} catch {
		return false;
	}
}

/**
 * Get the size of an export in S3
 */
export async function getExportSize(organizationId: string, key: string): Promise<number | null> {
	const config = await getStorageConfig(organizationId);
	if (!config) {
		return null;
	}

	try {
		const command = new HeadObjectCommand({
			Bucket: config.bucket,
			Key: key,
		});
		const response = await withS3Client(config, (client) => client.send(command));
		return response.ContentLength ?? null;
	} catch {
		return null;
	}
}

/**
 * Generate a presigned URL for downloading an export
 */
export async function getPresignedUrl(
	organizationId: string,
	key: string,
	expiresIn = getDefaultPresignedUrlTtlSeconds(),
): Promise<string> {
	const config = await getStorageConfig(organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}

	logger.info({ organizationId, key, expiresIn }, "Generating presigned URL");

	const command = new GetObjectCommand({
		Bucket: config.bucket,
		Key: key,
	});

	// Signing is local, so the client is done once the URL exists.
	return withS3Client(config, (client) => getSignedUrl(client, command, { expiresIn }));
}

/**
 * A short-lived download URL for one recorded private object/version, saved
 * under `fileName`. A recorded bucket that no longer matches the
 * organization's storage configuration is refused.
 */
export async function getPrivateObjectPresignedUrl(input: {
	organizationId: string;
	key: string;
	bucket: string | null;
	versionId: string | null;
	fileName: string;
	expiresInSeconds: number;
}): Promise<string> {
	const config = await getStorageConfig(input.organizationId);
	if (!config) {
		throw new Error("S3 storage is not configured for this organization");
	}
	if (input.bucket && input.bucket !== config.bucket) {
		throw new Error("Recorded private object bucket is unavailable");
	}
	const command = new GetObjectCommand({
		Bucket: config.bucket,
		Key: input.key,
		...(input.versionId ? { VersionId: input.versionId } : {}),
		ResponseContentDisposition: `attachment; filename="${input.fileName.replace(/["\\]/g, "")}"`,
	});
	return withS3Client(config, (client) =>
		getSignedUrl(client, command, { expiresIn: input.expiresInSeconds }),
	);
}

/**
 * Generate the S3 key for an export file
 */
export function generateExportKey(
	organizationId: string,
	exportId: string,
	timestamp?: Date,
): string {
	const ts = timestamp || new Date();
	const dateStr = ts.toISOString().split("T")[0]; // YYYY-MM-DD
	return `exports/${organizationId}/${dateStr}/${exportId}.zip`;
}

/** Fetches the recorded private object/version; a moved bucket requires recovery instead of substituting another object. */
export async function readPrivateObject(input: {
	organizationId: string;
	key: string;
	bucket: string | null;
	versionId: string | null;
}): Promise<Uint8Array> {
	const config = await getStorageConfig(input.organizationId);
	if (!config) throw new Error("S3 storage is not configured for this organization");
	if (input.bucket && input.bucket !== config.bucket)
		throw new Error("Recorded receipt bucket is unavailable");
	const command = new GetObjectCommand({
		Bucket: input.bucket ?? config.bucket,
		Key: input.key,
		...(input.versionId ? { VersionId: input.versionId } : {}),
	});
	// The body streams over the client's socket, so it is read before the client goes.
	const bytes = await withS3Client(config, async (client) => {
		const response = await client.send(command);
		return response.Body?.transformToByteArray();
	});
	if (!bytes) throw new Error("Receipt content is unavailable");
	return bytes;
}
