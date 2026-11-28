import type { ApprovalTriageContext, ApprovalTriageEvidence, ApprovalTriageRequestKind } from "../triage-assessment";
/**
 * Unified Approval Center - Domain Types
 *
 * Core domain types for the approval system. These define the contract
 * for approval type handlers and the unified approval item format.
 */

import type { SQL } from "drizzle-orm";
import type { Effect } from "effect";
import type { ComponentType } from "react";
import type { Clock } from "@/lib/datetime/temporal-core";
import type { AnyAppError } from "@/lib/effect/errors";
import type { DatabaseService } from "@/lib/effect/services/database.service";
import type { DecisionRight } from "../decision-right";
import type { ApprovalInboxLocalizedText } from "../inbox/types";

// ============================================
// APPROVAL ITEM (Unified Format)
// ============================================

export type ApprovalRiskLevel = "low" | "medium" | "high";

export type ApprovalRiskReason =
	| "no_conflicts_detected"
	| "small_time_delta"
	| "stale_pending"
	| "payroll_relevant"
	| "policy_exception"
	| "needs_review"
	| (string & {});

export type ApprovalFastLaneGroupKey =
	| "low_risk_absence"
	| "small_time_correction"
	| "stale_pending"
	| "payroll_blocker";

export interface ApprovalTriageMetadata {
	requestKind?: ApprovalTriageRequestKind;
	context?: ApprovalTriageContext;
	evidence?: ApprovalTriageEvidence[];
	riskLevel?: ApprovalRiskLevel;
	riskReasons?: ApprovalRiskReason[];
	fastLaneGroup?: ApprovalFastLaneGroupKey | null;
	isPayrollRelevant?: boolean;
	ageDays?: number;
	timeDeltaMinutes?: number;
}

/**
 * Unified approval item that normalizes different approval types
 * into a consistent format for the inbox UI.
 */
export interface UnifiedApprovalItem {
	/** Unique ID of the approval request */
	id: string;

	/** Type identifier (e.g., "absence_entry", "time_entry", "shift_request") */
	approvalType: ApprovalType;

	/** ID of the underlying entity being approved */
	entityId: string;

	/** Human-readable type name for display */
	typeName: string;

	/** Requester information */
	requester: {
		id: string;
		userId: string;
		name: string;
		email: string;
		image: string | null;
		teamId: string | null;
	};

	/** Approver employee ID */
	approverId: string;

	/** Organization ID for multi-tenancy */
	organizationId: string;

	/** Current status */
	status: ApprovalStatus;

	/**
	 * A travel expense report request retired without a decision (#603): its
	 * legacy status is `rejected`, but it was returned or withdrawn.
	 */
	closedAs?: "returned" | "withdrawn";

	/** When the request was created */
	createdAt: Date;

	/** When it was approved/rejected (if applicable) */
	resolvedAt: Date | null;

	/** Priority level (inferred from metadata) */
	priority: ApprovalPriority;

	/** SLA information */
	sla: {
		deadline: Date | null;
		status: SLAStatus;
		hoursRemaining: number | null;
	};

	/** Display metadata for rendering */
	display: ApprovalDisplayMetadata;

	/** Whether the request can be decided without reconciliation. */
	isActionable?: boolean;

	/**
	 * Approving needs the detail view's explicit acceptances (e.g. an expense
	 * report's missing-receipt exceptions, #604): quick approve paths are off.
	 */
	requiresDetailReview?: boolean;

	/** Explicit warning shown for requests requiring reconciliation. */
	warning?: string | null;

	/** Advisory metadata for fast triage. Authorization never depends on this client-visible data. */
	triage?: ApprovalTriageMetadata;
}

/**
 * Approval types supported by the system.
 * Extensible via union type.
 */
export type ApprovalType =
	| "absence_entry"
	| "absence_change_request"
	| "time_entry"
	| "shift_request"
	| "travel_expense_claim"
	| "travel_expense_report"
	/** Canonical-only (#1059): no legacy handler. */
	| "period_submission"
	/** Adapter-backed (#1977, ADR-0005): no legacy handler, no approval request. */
	| "compliance_exception"
	/** Canonical-only (#2072): decided by the personal details module. */
	| "personal_details_change_request";

export type ApprovalDecisionAction = "approve" | "reject";

export type ApprovalStatus = "pending" | "approved" | "rejected";

export type ApprovalPriority = "urgent" | "high" | "normal" | "low";

export type SLAStatus = "on_time" | "approaching" | "overdue";

/**
 * Display metadata for rendering approval items in the table and detail panel.
 */
export interface ApprovalDisplayMetadata {
	/** Primary title (e.g., "Vacation", "Time Correction") */
	title: string;

	/** Subtitle with key details (e.g., "Jan 15-17, 2026") */
	subtitle: string;

	/** One-line summary for the table */
	summary: string;

	/** Optional badge (category, type indicator) */
	badge?: {
		label: string;
		color: string | null;
	};

	/** Optional icon identifier */
	icon?: string;

	/** Public current-stage display. Internal stage identifiers are never exposed. */
	stage?: { name: string; order: number };

	/**
	 * Localized forms of title, subtitle and summary with typed values (#687),
	 * which the inbox renders in the viewer's language and locale instead of the
	 * English strings above.
	 */
	localized?: {
		title: ApprovalInboxLocalizedText;
		subtitle: ApprovalInboxLocalizedText;
		summary: ApprovalInboxLocalizedText;
		/** The badge's label, when it names a kind rather than data such as a category (#1978). */
		badge?: ApprovalInboxLocalizedText;
	};
}

// ============================================
// APPROVAL TYPE HANDLER (Plugin Interface)
// ============================================

/**
 * Query parameters for fetching approvals.
 */
export interface ApprovalQueryParams {
	/** Employee ID of the approver */
	approverId: string;

	/** Include approvals assigned to any approver. Used by org-wide admin briefings. */
	includeAllApprovers?: boolean;

	/** Organization ID for multi-tenancy */
	organizationId: string;

	/** Filter by status (default: pending) */
	status?: ApprovalStatus;

	/** Filter by approval type */
	types?: ApprovalType[];

	/** Filter by team ID */
	teamId?: string;

	/** Search by requester name/email */
	search?: string;

	/** Authorization predicate generated from fixed approval request field mappings. */
	authorizationPredicate?: SQL<unknown>;

	/** Filter by requester employee IDs before pagination */
	requesterEmployeeIds?: string[];

	/** Manager-routed requester/approver pairs this manager can see through current eligibility. */
	eligibleApprovalScopes?: Array<{
		requesterEmployeeId: string;
		eligibleApproverIds: string[];
	}>;

	/**
	 * Absent approvers this viewer covers for right now (#1016): their pending
	 * approvals of the deputy kinds are listed too.
	 */
	coveredApproverIds?: string[];

	/** Filter by date range (request creation date) */
	dateRange?: {
		from: Date;
		to: Date;
	};

	/** Filter by age in days (minimum age) */
	minAgeDays?: number;

	/** Filter by priority */
	priority?: ApprovalPriority;

	/** Cursor for pagination (createdAt timestamp) */
	cursor?: string;

	/** Items per page */
	limit: number;
}

/**
 * Paginated result for approval queries.
 */
export interface PaginatedApprovalResult {
	items: UnifiedApprovalItem[];
	nextCursor: string | null;
	hasMore: boolean;
	total: number;
}

/**
 * Detail data for the slide-over panel.
 */
export interface ApprovalDetail<TEntity = unknown> {
	/** The unified approval item */
	approval: UnifiedApprovalItem;

	/** Full entity data for type-specific rendering */
	entity: TEntity;

	/** Timeline of events */
	timeline: ApprovalTimelineEvent[];
}

export interface ApprovalTimelineEvent {
	id: string;
	type:
		| "created"
		| "approved"
		| "rejected"
		| "escalated"
		| "reminder"
		/** A travel expense report returned for changes (#603). */
		| "returned"
		/** A travel expense report withdrawn by its employee (#603). */
		| "withdrawn";
	/** A covering deputy decided this for the absent approver named here (#1016). */
	actingFor?: { name: string };
	performedBy: {
		name: string;
		image: string | null;
	} | null;
	timestamp: Date;
	message: string;
}

export interface ApprovalActionOptions {
	/** Internal trusted-server requirement; supporting owners run it inside their transaction. */
	shortcutGuard?: (database: import("../server/types").ApprovalDatabase) => Promise<void>;
	transactional?: boolean;
	approvalRequestId?: string;
	allowAnyApprover?: boolean;
	allowOrganizationWideApprover?: boolean;
	/**
	 * The one decision right the time approval decision claimed (Approvals ADR
	 * 0003). When set, the legacy owner verifies exactly this right and ignores
	 * `allowAnyApprover` and `allowOrganizationWideApprover`.
	 */
	decisionRight?: DecisionRight;
	/** The decision's clock; a covering deputy claim is judged at its now. */
	clock?: Clock;
	/** Opaque reviewed-view handle; a supporting decision owner revalidates it. */
	reviewedBindingId?: string;
	/** Expense reports (#604): missing-receipt exceptions the approver explicitly accepts. */
	acceptedReceiptExceptionItemIds?: readonly string[];
}

/**
 * Handler interface for each approval type.
 * Implement this to add support for a new approval type.
 */
/** Services an approval handler's effects require; runners provide them. */
export type ApprovalHandlerServices = DatabaseService;

export interface ApprovalTypeHandler<TEntity = unknown> {
	/** Type identifier (must match ApprovalType union) */
	readonly type: ApprovalType;

	/** Human-readable name */
	readonly displayName: string;

	/** Icon component for the type */
	readonly icon: ComponentType<{ className?: string }>;

	/** Whether bulk approve is supported for this type */
	readonly supportsBulkApprove: boolean;

	/**
	 * Fetch pending approvals of this type.
	 */
	getApprovals: (
		params: ApprovalQueryParams,
	) => Effect.Effect<UnifiedApprovalItem[], AnyAppError, ApprovalHandlerServices>;

	/**
	 * Get count of pending approvals (for badges).
	 */
	getCount: (
		approverId: string,
		organizationId: string,
		visibility?: Pick<
			ApprovalQueryParams,
			| "eligibleApprovalScopes"
			| "includeAllApprovers"
			| "coveredApproverIds"
			| "requesterEmployeeIds"
		>,
	) => Effect.Effect<number, AnyAppError, ApprovalHandlerServices>;

	/**
	 * Get full details for the slide-over panel.
	 * @param entityId - The ID of the entity
	 * @param organizationId - Organization ID for authorization (optional for internal calls)
	 */
	getDetail: (
		entityId: string,
		organizationId?: string,
		context?: { approvalId?: string },
	) => Effect.Effect<ApprovalDetail<TEntity>, AnyAppError, ApprovalHandlerServices>;

	/**
	 * Approve the entity.
	 */
	approve: (
		entityId: string,
		approverId: string,
		options?: ApprovalActionOptions,
	) => Effect.Effect<void, AnyAppError, ApprovalHandlerServices>;

	/**
	 * Reject the entity with a reason.
	 */
	reject: (
		entityId: string,
		approverId: string,
		reason: string,
		options?: ApprovalActionOptions,
	) => Effect.Effect<void, AnyAppError, ApprovalHandlerServices>;

	/**
	 * Calculate priority from entity metadata.
	 */
	calculatePriority: (entity: TEntity, createdAt: Date) => ApprovalPriority;

	/**
	 * Calculate SLA deadline based on type-specific rules.
	 */
	calculateSLADeadline: (entity: TEntity, createdAt: Date) => Date | null;

	/**
	 * Generate display metadata for the unified item.
	 */
	getDisplayMetadata: (entity: TEntity) => ApprovalDisplayMetadata;
}

// ============================================
// SLA CONFIGURATION
// ============================================

/**
 * SLA rule configuration for an approval type.
 */
export interface SLARule {
	approvalType: ApprovalType;
	priority: ApprovalPriority;
	deadlineHours: number;
	escalationEnabled: boolean;
	escalationThresholdHours?: number;
}

/**
 * Escalation configuration for an organization.
 */
export interface EscalationConfig {
	channels: ("teams" | "email" | "push" | "in_app" | "webhook")[];
	recipientType: "backup_manager" | "admin" | "custom";
	customRecipients?: string[];
}

// ============================================
// BULK OPERATIONS
// ============================================

export interface BulkDecisionSuccess {
	id: string;
	approvalType: ApprovalType;
	status: ApprovalStatus;
}

export interface BulkDecisionFailure {
	id: string;
	code: "forbidden"
		| "stale"
		| "validation_failed"
		| "not_found"
		| "unsupported";
	message: string;
}

export interface BulkDecisionResult {
	succeeded: BulkDecisionSuccess[];
	failed: BulkDecisionFailure[];
}

/**
 * Result of a bulk approve operation.
 */
export interface BulkApproveResult {
	succeeded: string[];
	failed: Array<{
		id: string;
		error: string;
	}>;
}
