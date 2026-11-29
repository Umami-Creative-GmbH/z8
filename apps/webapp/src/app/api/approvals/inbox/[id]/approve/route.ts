/**
 * Approve API
 *
 * POST /api/approvals/inbox/[id]/approve - Approve a single approval
 */

import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { employee } from "@/db/schema";
import {
	decideComplianceExceptionForActor,
	findComplianceExceptionDecisionTarget,
} from "@/lib/approvals/inbox/compliance-exception-inbox";
import {
	type ApprovalDecisionDiagnosticStage,
	type ApprovalDecisionDiagnosticTarget,
	buildApprovalDecisionFailureLog,
} from "@/lib/approvals/inbox/decision-diagnostics";
import {
	approveApprovalInboxItem,
	canAttemptApprovalInboxDecisionTarget,
	loadApprovalInboxDecisionTarget,
} from "@/lib/approvals/inbox/decision-service";
import { authorizeApprovalInboxDecisionTarget } from "@/lib/approvals/inbox/decision-target-authorization";
import { resolveApprovalInboxAccess } from "@/lib/approvals/inbox/inbox-access";
import { readReceiptExceptionAcceptanceBody } from "@/lib/approvals/inbox/receipt-exception-acceptance-body";
import { isSupportedInboxType } from "@/lib/approvals/inbox/source-adapters";
import { auth } from "@/lib/auth";
import { getAbility } from "@/lib/auth-helpers";
import {
	canManageCompliance,
	ForbiddenError,
	toHttpError,
} from "@/lib/authorization";
import {
	AuthorizationError,
	ConflictError,
	NotFoundError,
	ValidationError,
} from "@/lib/effect/errors";
import { createLogger } from "@/lib/logger";
import { correctionOverlapsSchema } from "@/lib/time-tracking/correction-overlaps";

// Ensure handlers are registered
import "@/lib/approvals/init";

const logger = createLogger("ApproveAPI");

function toApprovalErrorResponse(error: unknown) {
	if (error instanceof ConflictError) {
		const overlaps =
			error.conflictType === "work_interval_occupied"
				? correctionOverlapsSchema.safeParse(error.details?.overlaps)
				: null;
		return NextResponse.json(
			{
				error: error.message,
				...(overlaps?.success ? { overlaps: overlaps.data } : {}),
			},
			{ status: 409 },
		);
	}

	if (error instanceof AuthorizationError) {
		return NextResponse.json({ error: error.message }, { status: 403 });
	}

	if (error instanceof NotFoundError) {
		return NextResponse.json({ error: error.message }, { status: 404 });
	}

	if (error instanceof ValidationError) {
		return NextResponse.json({ error: error.message }, { status: 400 });
	}

	return null;
}

export async function POST(
	httpRequest: NextRequest,
	{ params }: { params: Promise<{ id: string }> },
) {
	let approvalId: string | null = null;
	let decisionStage: ApprovalDecisionDiagnosticStage = "route";
	let decisionTarget: ApprovalDecisionDiagnosticTarget | null = null;
	try {
		const { id } = await params;
		approvalId = id;

		// Authenticate
		decisionStage = "authentication";
		const session = await auth.api.getSession({ headers: await headers() });
		if (!session?.user) {
			return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
		}

		// Get active organization from session
		const activeOrganizationId = session.session?.activeOrganizationId;
		if (!activeOrganizationId) {
			return NextResponse.json(
				{ error: "No active organization" },
				{ status: 400 },
			);
		}

		decisionStage = "authorization";
		const ability = await getAbility();
		if (!ability) {
			const error = new ForbiddenError("approve", "Approval");
			const httpError = toHttpError(error);
			return NextResponse.json(httpError.body, { status: httpError.status });
		}

		// Get current employee for the active organization
		decisionStage = "actor_lookup";
		const currentEmployee = await db.query.employee.findFirst({
			where: and(
				eq(employee.userId, session.user.id),
				eq(employee.organizationId, activeOrganizationId),
				eq(employee.isActive, true),
			),
		});

		if (!currentEmployee) {
			return NextResponse.json(
				{ error: "Employee not found" },
				{ status: 404 },
			);
		}

		const canManageApprovals = ability.cannot("manage", "Approval") === false;
		const access = await resolveApprovalInboxAccess({
			ability,
			employee: currentEmployee,
		});
		if (!access) {
			const error = new ForbiddenError("approve", "Approval");
			const httpError = toHttpError(error);
			return NextResponse.json(httpError.body, { status: httpError.status });
		}

		// A compliance exception is decided by its own adapter (#1977, ADR-0005).
		decisionStage = "target_lookup";
		const complianceException = await findComplianceExceptionDecisionTarget({
			organizationId: currentEmployee.organizationId,
			id,
		});
		if (complianceException) {
			decisionTarget = complianceException;
			decisionStage = "decision";
			const result = await decideComplianceExceptionForActor({
				organizationId: currentEmployee.organizationId,
				exceptionId: id,
				actorEmployeeId: currentEmployee.id,
				canManageCompliance: canManageCompliance(ability),
				action: "approve",
			});
			logger.info(
				{
					approvalId: id,
					entityType: "compliance_exception",
					entityId: id,
					approverId: currentEmployee.id,
				},
				"Compliance exception approved via unified inbox",
			);
			return NextResponse.json({ success: true, result });
		}

		// Managing Compliance alone decides compliance exceptions, never an approval (#1977);
		// deciding personal details alone decides only those requests (#2072).
		if (!access.approver && !access.personalDetails) {
			const error = new ForbiddenError("approve", "Approval");
			const httpError = toHttpError(error);
			return NextResponse.json(httpError.body, { status: httpError.status });
		}

		const request = await loadApprovalInboxDecisionTarget({
			approvalId: id,
			organizationId: currentEmployee.organizationId,
		});
		decisionTarget = request;

		if (!request) {
			return NextResponse.json(
				{ error: "Approval not found" },
				{ status: 404 },
			);
		}

		if (request.organizationId !== currentEmployee.organizationId) {
			return NextResponse.json(
				{ error: "Approval not found" },
				{ status: 404 },
			);
		}

		decisionStage = "target_authorization";
		const visibility = await authorizeApprovalInboxDecisionTarget({
			access,
			canManageApprovals,
			actor: currentEmployee,
			request,
		});
		if (!visibility) {
			return NextResponse.json(
				{ error: "Approval not found" },
				{ status: 404 },
			);
		}

		if (!isSupportedInboxType(request.entityType)) {
			return NextResponse.json(
				{ error: "Unsupported approval type" },
				{ status: 400 },
			);
		}
		if (!canAttemptApprovalInboxDecisionTarget(request)) {
			return NextResponse.json(
				{ error: `Request is already ${request.status}` },
				{ status: 409 },
			);
		}

		// Expense reports: the missing-receipt exceptions the approver accepts (#604).
		const acceptance = await readReceiptExceptionAcceptanceBody(httpRequest);
		if (!acceptance.ok) {
			return NextResponse.json(
				{ error: "Invalid approval request" },
				{ status: 400 },
			);
		}

		decisionStage = "decision";
		const result = await approveApprovalInboxItem({
			approvalId: id,
			actorEmployeeId: currentEmployee.id,
			organizationId: currentEmployee.organizationId,
			...(acceptance.acceptedReceiptExceptionItemIds
				? {
						acceptedReceiptExceptionItemIds:
							acceptance.acceptedReceiptExceptionItemIds,
					}
				: {}),
			...visibility,
		});

		logger.info(
			{
				approvalId: id,
				entityType: request.entityType,
				entityId: request.entityId,
				approverId: currentEmployee.id,
			},
			"Approval approved via unified inbox",
		);

		return NextResponse.json({ success: true, result });
	} catch (error) {
		const errorResponse = toApprovalErrorResponse(error);
		if (errorResponse) {
			return errorResponse;
		}

		logger.error(
			buildApprovalDecisionFailureLog({
				error,
				action: "approve",
				approvalId,
				decisionStage,
				target: decisionTarget,
			}),
			"Failed to approve",
		);
		return NextResponse.json(
			{ success: false, error: "Failed to approve request" },
			{ status: 500 },
		);
	}
}
