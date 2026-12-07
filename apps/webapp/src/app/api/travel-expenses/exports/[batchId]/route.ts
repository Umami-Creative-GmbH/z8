import { createHash } from "node:crypto";
import { connection, type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import { recordStandalone } from "@/lib/audit-trail";
import { createLogger } from "@/lib/logger";
import { readPrivateObject } from "@/lib/storage/export-s3-client";
import { loadCompletedTravelExpenseExportFile } from "@/lib/travel-expenses/export-store";
import { loadFinanceActor } from "@/lib/travel-expenses/finance-access";

const logger = createLogger("TravelExpenseExportDownload");
const privateHeaders = {
	"Cache-Control": "private, no-store",
	"X-Content-Type-Options": "nosniff",
};

function notFound() {
	return NextResponse.json({ error: "Export not found" }, { status: 404, headers: privateHeaders });
}

/**
 * Streams the stored ZIP of a completed travel expense export batch (#613) to
 * a user who exports and sees it in the batch's organization (#747), after
 * verifying the recorded size and SHA-256. Downloading again returns the same
 * file and records nothing but an audit entry: it is never a reimbursement.
 */
export async function GET(
	_request: NextRequest,
	{ params }: { params: Promise<{ batchId: string }> },
) {
	await connection();
	try {
		const { batchId } = await params;
		if (!z.uuid().safeParse(batchId).success) return notFound();
		const actor = await loadFinanceActor();
		if (!actor) {
			return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: privateHeaders });
		}
		// Export and finance read: the ZIP holds receipts. An expense officer
		// downloads only the batches they see (#747).
		const exportScope = actor.scopes.export;
		if (!actor.canExport || !actor.canRead || !exportScope) return notFound();
		const file = await loadCompletedTravelExpenseExportFile(db, {
			organizationId: actor.organizationId,
			batchId,
			viewer: { employeeId: actor.employeeId, scope: exportScope },
		});
		if (!file) return notFound();
		const bytes = await readPrivateObject({
			organizationId: actor.organizationId,
			key: file.key,
			bucket: file.bucket,
			versionId: file.versionId,
		});
		if (
			bytes.byteLength !== file.sizeBytes ||
			createHash("sha256").update(bytes).digest("hex") !== file.checksumSha256
		) {
			throw new Error("Stored export does not match its recorded identity");
		}
		await recordStandalone(
			db,
			{
				action: AuditAction.TRAVEL_EXPENSE_EXPORT_DOWNLOADED,
				organizationId: actor.organizationId,
				actorUserId: actor.userId,
				targetType: "travel_expense_export",
				targetId: batchId,
				metadata: { checksumSha256: file.checksumSha256 },
			},
			{ onFailure: "report" },
		);
		const encodedName = encodeURIComponent(file.fileName);
		return new Response(new Uint8Array(bytes), {
			headers: {
				...privateHeaders,
				"Content-Type": "application/zip",
				"Content-Length": String(bytes.byteLength),
				"Content-Disposition": `attachment; filename*=UTF-8''${encodedName}`,
				ETag: `"${file.checksumSha256}"`,
			},
		});
	} catch (error) {
		logger.error({ error }, "Failed to download a travel expense export");
		return NextResponse.json(
			{ error: "Export unavailable. Please retry." },
			{ status: 503, headers: privateHeaders },
		);
	}
}
