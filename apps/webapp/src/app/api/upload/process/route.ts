import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { and, eq } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import { headers } from "next/headers";
import { connection, type NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import * as authSchema from "@/db/auth-schema";
import { env } from "@/env";
import { auth } from "@/lib/auth";
import { canAccessOrganization } from "@/lib/organization-mfa/organization-access";
import {
	createAvatarStorageKey,
	createOrganizationLogoStorageKey,
} from "@/lib/storage/avatar-storage";
import { createBrandingImageStorageKey, isBrandingImageType } from "@/lib/storage/branding-image";
import {
	getPublicUrl,
	S3_PUBLIC_BUCKET,
	s3Client,
} from "@/lib/storage/s3-client";
import { sanitizeTusFileKey } from "@/lib/upload/tus-ownership";

const MAX_FILE_SIZE = Number(env.IMAGE_MAX_UPLOAD_SIZE_BYTES);
const ALLOWED_MIME_TYPES = [
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
];

function formatFileSize(bytes: number): string {
	const units = ["bytes", "KB", "MB", "GB"];
	let size = bytes;
	let unitIndex = 0;

	while (size >= 1024 && size % 1024 === 0 && unitIndex < units.length - 1) {
		size /= 1024;
		unitIndex++;
	}

	return unitIndex === 0
		? `${size} ${size === 1 ? "byte" : "bytes"}`
		: `${size}${units[unitIndex]}`;
}

interface ProcessRequest {
	tusFileKey: string;
	uploadType: "avatar" | "org-logo" | "branding-logo" | "branding-background";
	organizationId?: string;
}

export async function POST(request: NextRequest) {
	await connection();
	try {
		// Verify authentication
		const session = await auth.api.getSession({ headers: await headers() });
		if (!session?.user) {
			return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
		}

		const body: ProcessRequest = await request.json();
		const { tusFileKey, uploadType, organizationId } = body;

		if (!tusFileKey) {
			return NextResponse.json(
				{ error: "Missing tusFileKey" },
				{ status: 400 },
			);
		}

		const validUploadTypes = [
			"avatar",
			"org-logo",
			"branding-logo",
			"branding-background",
		];
		if (!uploadType || !validUploadTypes.includes(uploadType)) {
			return NextResponse.json(
				{ error: "Invalid uploadType" },
				{ status: 400 },
			);
		}

		const requiresOrgId = [
			"org-logo",
			"branding-logo",
			"branding-background",
		].includes(uploadType);
		if (requiresOrgId && !organizationId) {
			return NextResponse.json(
				{ error: `Missing organizationId for ${uploadType}` },
				{ status: 400 },
			);
		}

		// For org-logo and branding images, verify user is owner of the organization.
		if (requiresOrgId && organizationId) {
			if (!(await canAccessOrganization(session.session, organizationId)))
				return NextResponse.json(
					{ error: "SSO authentication required", code: "SSO_REQUIRED" },
					{ status: 403 },
				);
			const currentMember = await db.query.member.findFirst({
				where: and(
					eq(authSchema.member.userId, session.user.id),
					eq(authSchema.member.organizationId, organizationId),
				),
			});

			if (currentMember?.role !== "owner") {
				return NextResponse.json(
					{ error: "Only organization owners can update branding images" },
					{ status: 403 },
				);
			}
		}

		const safeTusFileKey = sanitizeTusFileKey(tusFileKey, session.user.id);
		if (!safeTusFileKey) {
			return NextResponse.json({ error: "Invalid file key" }, { status: 400 });
		}

		// Read the uploaded file from S3
		const getResponse = await s3Client.send(
			new GetObjectCommand({ Bucket: S3_PUBLIC_BUCKET, Key: safeTusFileKey }),
		);

		// Check file size from S3 metadata before reading
		const contentLength = getResponse.ContentLength;
		if (contentLength && contentLength > MAX_FILE_SIZE) {
			return NextResponse.json(
				{
					error: `File too large. Maximum size is ${formatFileSize(MAX_FILE_SIZE)}`,
				},
				{ status: 413 },
			);
		}

		const byteArray = await getResponse.Body?.transformToByteArray();
		if (!byteArray) {
			return NextResponse.json(
				{ error: "Failed to read file from S3" },
				{ status: 500 },
			);
		}
		const buffer = Buffer.from(byteArray);

		// Validate file size after reading (double-check)
		if (buffer.length > MAX_FILE_SIZE) {
			return NextResponse.json(
				{
					error: `File too large. Maximum size is ${formatFileSize(MAX_FILE_SIZE)}`,
				},
				{ status: 413 },
			);
		}

		// Validate file type using magic bytes
		const fileType = await fileTypeFromBuffer(buffer);
		if (!fileType || !ALLOWED_MIME_TYPES.includes(fileType.mime)) {
			return NextResponse.json(
				{
					error: `Invalid file type. Allowed: ${ALLOWED_MIME_TYPES.join(", ")}`,
				},
				{ status: 400 },
			);
		}

		// Process with Sharp
		const sharp = (await import("sharp")).default;

		// Different max sizes based on upload type
		const maxSizeMap: Record<string, number> = {
			avatar: 2000,
			"org-logo": 800,
			"branding-logo": 800,
			"branding-background": 2560, // Larger for background images
		};
		const maxSize = maxSizeMap[uploadType] || 800;

		const optimized = await sharp(buffer)
			.resize(maxSize, maxSize, {
				fit: "inside",
				withoutEnlargement: true,
			})
			.webp({ quality: uploadType === "branding-background" ? 90 : 85 })
			.toBuffer();

		// Generate final key/filename
		const finalKey =
			uploadType === "avatar"
				? createAvatarStorageKey(session.user.id)
				: uploadType === "org-logo" && organizationId
					? createOrganizationLogoStorageKey(organizationId)
					: isBrandingImageType(uploadType) && organizationId
						? createBrandingImageStorageKey(uploadType, organizationId)
						: `uploads/${organizationId}-${Date.now()}.webp`;

		// Upload optimized image to S3
		await s3Client.send(
			new PutObjectCommand({
				Bucket: S3_PUBLIC_BUCKET,
				Key: finalKey,
				Body: optimized,
				ContentType: "image/webp",
				Metadata: {
					"uploaded-by": session.user.id,
					"original-key": safeTusFileKey,
					"upload-timestamp": new Date().toISOString(),
				},
			}),
		);

		const publicUrl = getPublicUrl(finalKey);

		// Auto-update database for org-logo
		if (uploadType === "org-logo" && organizationId) {
			await auth.api.updateOrganization({
				headers: await headers(),
				body: {
					organizationId,
					data: {
						logo: publicUrl,
					},
				},
			});
		}

		return NextResponse.json({
			success: true,
			url: publicUrl,
			key: finalKey,
			size: optimized.length,
		});
	} catch (error) {
		console.error("Process upload error:", error);
		return NextResponse.json({ error: "Processing failed" }, { status: 500 });
	}
}
